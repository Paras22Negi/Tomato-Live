import { AppError } from '../../errors.js';
import { withTransaction } from '../../db.js';
import { recordEvent } from '../orders/service.js';

// LOCKING RULE for everything below: lock the order first, then the rider.
// Whoever holds the order's lock is the only one deciding that order's fate.

const lockOrder = async (tx, orderId) => (await tx.query(
  'SELECT id, status, rider_id, restaurant_id, drop_lat, drop_lng FROM orders WHERE id = $1 FOR UPDATE', [orderId])).rows[0];

const findPending = async (tx, orderId) => (await tx.query(
  `SELECT id, rider_id, expires_at,
          (EXTRACT(EPOCH FROM expires_at - clock_timestamp()) * 1000)::int AS ms_left
   FROM offers WHERE order_id = $1 AND status = 'PENDING'`, [orderId])).rows[0];

// Ends a pending offer without a winner and gives the rider their slot back.
async function closeOffer(tx, offer, status) {
  await tx.query('UPDATE offers SET status = $2 WHERE id = $1', [offer.id, status]);
  await tx.query('UPDATE riders SET slots_used = slots_used - 1 WHERE id = $1', [offer.rider_id]);
}

export async function cancelPendingOffer(tx, orderId) {
  const pending = await findPending(tx, orderId);
  if (pending) await closeOffer(tx, pending, 'CANCELLED');
}

// One dispatch step for one order. Safe to run any number of times, in parallel.
// Returns { state: 'done' | 'waiting' | 'offered' | 'no_rider', offer? }
export function offerToNextRider(db, orderId, candidateIds, ttlSeconds) {
  return withTransaction(db, async (tx) => {
    const order = await lockOrder(tx, orderId);
    if (!order || order.status !== 'READY' || order.rider_id) return { state: 'done' };

    const pending = await findPending(tx, orderId);
    if (pending && pending.ms_left > 0) return { state: 'waiting', offer: pending };
    if (pending) await closeOffer(tx, pending, 'EXPIRED');

    // Candidates arrive nearest first. Riders already asked about this order go to
    // the back of the line. BATCHING: a rider still waiting at this restaurant for an
    // order going within about 1 km of this one comes first, so one trip serves both.
    // SKIP LOCKED: if another dispatch is using a rider right
    // now, take the next one instead of waiting.
    const { rows: [rider] } = await tx.query(
      `SELECT r.id, batch.found AS batched
       FROM unnest($1::uuid[]) WITH ORDINALITY AS c(id, distance_rank)
       JOIN riders r ON r.id = c.id
       CROSS JOIN LATERAL (SELECT EXISTS (
         SELECT 1 FROM orders b
         WHERE b.rider_id = r.id AND b.status = 'READY' AND b.restaurant_id = $3
           AND abs(b.drop_lat - $4) < 0.009
           AND abs(b.drop_lng - $5) * cos(radians($4)) < 0.009) AS found) batch
       WHERE r.slots_used < r.capacity
       ORDER BY (SELECT count(*) FROM offers o WHERE o.order_id = $2 AND o.rider_id = r.id),
                batch.found DESC, c.distance_rank
       LIMIT 1
       FOR UPDATE OF r SKIP LOCKED`,
      [candidateIds, orderId, order.restaurant_id, order.drop_lat, order.drop_lng]);
    if (!rider) return { state: 'no_rider' };

    await tx.query('UPDATE riders SET slots_used = slots_used + 1 WHERE id = $1', [rider.id]);
    const { rows: [offer] } = await tx.query(
      `INSERT INTO offers (order_id, rider_id, expires_at, batched)
       VALUES ($1, $2, clock_timestamp() + make_interval(secs => $3), $4)
       RETURNING id, rider_id, expires_at`, [orderId, rider.id, ttlSeconds, rider.batched]);
    return { state: 'offered', offer: { ...offer, ms_left: ttlSeconds * 1000 } };
  });
}

// Loads an offer for a rider's answer, holding the order's lock.
async function lockOfferForAnswer(tx, riderId, offerId) {
  const { rows: [found] } = await tx.query(
    'SELECT order_id FROM offers WHERE id = $1 AND rider_id = $2', [offerId, riderId]);
  if (!found) throw new AppError(404, 'OFFER_NOT_FOUND', 'Offer not found');
  const order = await lockOrder(tx, found.order_id);
  // Read the offer again now that we hold the lock: it may have just changed.
  // clock_timestamp() is the real time; now() would be when we STARTED waiting.
  const { rows: [offer] } = await tx.query(
    `SELECT id, order_id, rider_id, status, batched, expires_at > clock_timestamp() AS in_time
     FROM offers WHERE id = $1`, [offerId]);
  return { order, offer };
}

const assertStillOpen = (offer) => {
  if (offer.status !== 'PENDING' || !offer.in_time) {
    throw new AppError(409, 'OFFER_NOT_AVAILABLE', 'This offer has expired or was withdrawn');
  }
};

export function acceptOffer(db, riderId, offerId) {
  return withTransaction(db, async (tx) => {
    const { order, offer } = await lockOfferForAnswer(tx, riderId, offerId);
    // Same rider pressing accept twice: repeat the good news.
    if (offer.status !== 'ACCEPTED') {
      assertStillOpen(offer);
      await tx.query("UPDATE offers SET status = 'ACCEPTED' WHERE id = $1", [offerId]);
      // The slot reserved by the offer simply becomes the order's slot.
      await tx.query('UPDATE orders SET rider_id = $2 WHERE id = $1', [order.id, riderId]);
      await recordEvent(tx, order.id, 'RIDER_ASSIGNED', riderId);
    }
    return {
      offer_id: offerId, order_id: order.id, rider_id: riderId, status: 'ACCEPTED', batched: offer.batched,
    };
  });
}

export function declineOffer(db, riderId, offerId) {
  return withTransaction(db, async (tx) => {
    const { order, offer } = await lockOfferForAnswer(tx, riderId, offerId);
    assertStillOpen(offer);
    await closeOffer(tx, offer, 'DECLINED');
    return { offer_id: offerId, order_id: order.id, rider_id: riderId, status: 'DECLINED' };
  });
}

export async function listOffers(db, riderId) {
  const { rows } = await db.query(
    `SELECT id AS offer_id, order_id FROM offers
     WHERE rider_id = $1 AND status = 'PENDING' AND expires_at > clock_timestamp()
     ORDER BY created_at`, [riderId]);
  return rows;
}
