import { Queue, Worker } from 'bullmq';
import { offerToNextRider } from './offers.js';

const RETRY_MS = 2_000;
const GIVE_UP_MS = 10 * 60_000;

// The queue says WHEN to look at an order. Postgres decides WHAT happens. So a job
// that runs twice, late, or not at all can never cause a double assignment.
export function createDispatcher({ db, redis, locations, config, log = console }) {
  const { offerTtlSeconds, dispatchRadiusKm, redisUrl, prefix } = config;
  const queue = new Queue('dispatch', { connection: redis, prefix });
  queue.on('error', (err) => log.error(`dispatch queue: ${err.message}`));
  let worker;
  let sweeper;

  const add = (data, delay = 0) => queue.add('dispatch', data, {
    delay, attempts: 5, backoff: { type: 'exponential', delay: 500 },
    removeOnComplete: true, removeOnFail: 100,
  });

  async function run({ orderId, offerId, pickup, readyAt }) {
    if (!pickup) {
      const { rows: [row] } = await db.query(
        `SELECT r.lat, r.lng, o.updated_at FROM orders o
         JOIN restaurants r ON r.id = o.restaurant_id WHERE o.id = $1`, [orderId]);
      if (!row) return;
      pickup = { lat: row.lat, lng: row.lng };
      readyAt = row.updated_at.getTime();
    }
    const retry = () => {
      if (Date.now() - readyAt < GIVE_UP_MS) return add({ orderId, pickup, readyAt }, RETRY_MS);
      log.error(`dispatch gave up on order ${orderId}: no rider for 10 minutes`);
    };

    const candidates = await locations.nearest(pickup, dispatchRadiusKm);
    // Nobody nearby: try later without waking Postgres.
    // (With an offerId we must continue, to close that offer.)
    if (!candidates.length && !offerId) return retry();

    const { state, offer } = await offerToNextRider(db, orderId, candidates, offerTtlSeconds);
    if (state === 'no_rider') return retry();
    if (state === 'offered' || state === 'waiting') {
      // Another offer is live and has its own timer, so this one is finished.
      if (state === 'waiting' && offerId && offer.id !== offerId) return;
      // Come back just after the offer expires, to move on to the next rider.
      await add({ orderId, pickup, readyAt, offerId: offer.id }, offer.ms_left + 50);
    }
  }

  // Finds orders whose job was lost (crash, or Redis restarted and lost its memory).
  async function recover() {
    const { rows } = await db.query(
      `SELECT id FROM orders o WHERE status = 'READY' AND rider_id IS NULL
         AND (updated_at > now() - interval '10 minutes'
              OR EXISTS (SELECT 1 FROM offers WHERE order_id = o.id AND status = 'PENDING'))`);
    for (const { id } of rows) await add({ orderId: id });
    if (rows.length) log.info(`dispatch recovered ${rows.length} orders`);
  }
  const safeRecover = () => recover().catch((err) => log.error(`dispatch recovery: ${err.message}`));

  return {
    // Never throws: the order is already saved as READY, and recover() will find it.
    async enqueue(orderId) {
      try {
        await add({ orderId });
      } catch (err) {
        log.error(`could not queue order ${orderId}: ${err.message}`);
      }
    },

    async start() {
      worker = new Worker('dispatch', (job) => run(job.data), {
        connection: { url: redisUrl, maxRetriesPerRequest: null }, prefix, concurrency: 8,
      });
      worker.on('error', (err) => log.error(`dispatch worker: ${err.message}`));
      worker.on('failed', (job, err) => log.error(`dispatch job ${job?.data.orderId}: ${err.message}`));
      await worker.waitUntilReady();
      sweeper = setInterval(() => locations.removeStale().catch(() => {}), 15_000);
      await safeRecover();
      redis.on('ready', safeRecover); // fires on every reconnect
    },

    async stop() {
      redis.off('ready', safeRecover);
      clearInterval(sweeper);
      await worker?.close();
      await queue.close();
    },
  };
}
