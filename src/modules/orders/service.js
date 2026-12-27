import { createHash } from 'node:crypto';
import { AppError } from '../../errors.js';
import { withTransaction } from '../../db.js';
import { cancelPendingOffer } from '../dispatch/offers.js';
import { assertTransition } from './state-machine.js';

export const toPaise = (rupees) => Math.round(rupees * 100);

// Database row -> the JSON we show to clients.
export const presentOrder = (row) => ({
  id: row.id,
  status: row.status,
  total: row.total_paise / 100,
  paid: row.paid_at !== null,
  customer_id: row.customer_id,
  restaurant_id: row.restaurant_id,
  rider_id: row.rider_id,
  items: row.items,
  dropoff: { lat: row.drop_lat, lng: row.drop_lng },
  created_at: row.created_at,
  updated_at: row.updated_at,
});

export async function createOrder(db, customerId, idempotencyKey, input) {
  const { rows: [restaurant] } = await db.query(
    'SELECT lat, lng FROM restaurants WHERE id = $1', [input.restaurant_id]);
  if (!restaurant) throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'Restaurant not found');

  const items = input.items.map(({ name, quantity, price }) => ({ name, quantity, price }));
  // The server adds up the total. A total sent by the client is ignored.
  const totalPaise = items.reduce((sum, i) => sum + toPaise(i.price) * i.quantity, 0);
  if (totalPaise <= 0) throw new AppError(400, 'VALIDATION_ERROR', 'Order total must be above zero');
  const drop = { lat: input.dropoff?.lat ?? restaurant.lat, lng: input.dropoff?.lng ?? restaurant.lng };

  // A fingerprint of the request, to notice a key reused for a different order.
  const requestHash = createHash('sha256')
    .update(JSON.stringify([input.restaurant_id, items, drop])).digest('hex');

  return withTransaction(db, async (tx) => {
    // If two identical requests arrive together, the UNIQUE rule lets one insert
    // win. The other waits for it, inserts nothing, and reads the winner's order.
    const inserted = await tx.query(
      `INSERT INTO orders (customer_id, restaurant_id, items, total_paise, drop_lat, drop_lng,
                           idempotency_key, request_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (customer_id, idempotency_key) DO NOTHING RETURNING *`,
      [customerId, input.restaurant_id, JSON.stringify(items), totalPaise, drop.lat, drop.lng,
        idempotencyKey, requestHash],
    );
    if (inserted.rows.length) {
      const order = inserted.rows[0];
      await recordEvent(tx, order.id, 'PLACED', customerId);
      return { order, created: true };
    }
    const { rows: [existing] } = await tx.query(
      'SELECT * FROM orders WHERE customer_id = $1 AND idempotency_key = $2',
      [customerId, idempotencyKey]);
    if (existing.request_hash !== requestHash) {
      throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'This key was already used for a different order');
    }
    return { order: existing, created: false };
  });
}

export async function getOrder(db, orderId, user) {
  const { rows: [order] } = await db.query(
    `SELECT o.*, r.lat AS pickup_lat, r.lng AS pickup_lng
     FROM orders o JOIN restaurants r ON r.id = o.restaurant_id WHERE o.id = $1`, [orderId]);
  assertCanSee(order, user);
  return order;
}

export async function changeStatus(db, orderId, next, user) {
  return withTransaction(db, async (tx) => {
    // FOR UPDATE locks this one row. A second request for the same order waits
    // here, then sees the new status, so both can never act on the old one.
    const { rows: [order] } = await tx.query(
      'SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
    assertCanSee(order, user);
    assertTransition(order, next, user.role);

    const { rows: [updated] } = await tx.query(
      'UPDATE orders SET status = $2, updated_at = now() WHERE id = $1 RETURNING *', [orderId, next]);
    await recordEvent(tx, orderId, next, user.sub);

    if (next === 'CANCELLED') await cancelPendingOffer(tx, orderId);
    // The order is finished, so the rider has room for another one.
    if (order.rider_id && (next === 'DELIVERED' || next === 'CANCELLED')) {
      await tx.query('UPDATE riders SET slots_used = slots_used - 1 WHERE id = $1', [order.rider_id]);
    }
    return updated;
  });
}

function assertCanSee(order, user) {
  if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
  const involved = [order.customer_id, order.restaurant_id, order.rider_id].includes(user.sub);
  if (user.role !== 'admin' && !involved) {
    throw new AppError(403, 'FORBIDDEN', 'This is not your order');
  }
}

export const recordEvent = (tx, orderId, status, actorId) => tx.query(
  'INSERT INTO order_events (order_id, status, actor_id) VALUES ($1, $2, $3)', [orderId, status, actorId]);
