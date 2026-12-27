import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { setupOrderWorld, startTestApp } from './helpers.js';

let near;
let t, w;
// A fresh app per test, so riders from one test are not candidates in another.
beforeEach(async (ctx) => {
  t = await startTestApp({ offerTtlSeconds: ctx.name.includes('[short offers]') ? 1 : 30 });
  // Each test gets its own spot on the map. The database is shared, and a starting
  // dispatcher rescues unassigned orders left nearby by earlier tests.
  near = { lat: Math.random() * 100 - 50, lng: Math.random() * 300 - 150 };
  w = await setupOrderWorld(t, near);
  await t.dispatcher.start();
});
afterEach(() => t.stop());

// Riders at increasing distance from the restaurant, all online.
async function onlineRiders(n, capacity = 2) {
  const { body } = await t.call('POST', '/api/eval/actors', { body: { riders: n, near, rider_capacity: capacity } });
  await Promise.all(body.riders.map((r, i) => t.locations.save(r.id, { lat: near.lat + 0.0005 * (i + 1), lng: near.lng })));
  return body.riders;
}
async function readyOrder() {
  const order = await w.placePaid();
  await w.move(order.id, 'ACCEPTED', w.restaurant);
  assert.equal((await w.move(order.id, 'READY', w.restaurant)).status, 200);
  return order;
}
const offersOf = async (rider) =>
  (await t.call('GET', `/api/riders/${rider.id}/offers`, { token: rider.token })).body.offers;
const answer = (rider, offer, verb = 'accept') =>
  t.call('POST', `/api/riders/${rider.id}/offers/${offer.offer_id}/${verb}`, { token: rider.token });
async function until(check, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(25)) {
    const value = await check();
    if (value) return value;
  }
  assert.fail('timed out waiting');
}
const waitForOffer = (rider) => until(async () => (await offersOf(rider))[0]);
const slots = async (rider) =>
  (await t.db.query('SELECT slots_used FROM riders WHERE id = $1', [rider.id])).rows[0].slots_used;

test('the nearest rider gets the offer and can accept it, twice safely', async () => {
  const [nearest, other] = await onlineRiders(2);
  const order = await readyOrder();
  const offer = await waitForOffer(nearest);
  assert.deepEqual(Object.keys(offer), ['offer_id', 'order_id']);
  assert.equal(offer.order_id, order.id);
  assert.deepEqual(await offersOf(other), []);
  assert.equal((await answer(other, offer)).status, 404);
  assert.equal((await answer(nearest, offer)).status, 200);
  assert.equal((await answer(nearest, offer)).status, 200);
  assert.equal(await slots(nearest), 1);
  assert.equal((await w.move(order.id, 'PICKED_UP', nearest)).status, 200);
  assert.equal((await w.move(order.id, 'DELIVERED', nearest)).status, 200);
  assert.equal(await slots(nearest), 0);
});

test('[short offers] a late accept is refused and the next rider gets the order', async () => {
  const [first, second] = await onlineRiders(2);
  const order = await readyOrder();
  const late = await waitForOffer(first);
  const offer = await waitForOffer(second);
  assert.equal(offer.order_id, order.id);
  const refused = await answer(first, late);
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error.code, 'OFFER_NOT_AVAILABLE');
  assert.equal((await answer(second, offer)).status, 200);
  assert.deepEqual([await slots(first), await slots(second)], [0, 1]);
});

test('declining moves the order on immediately', async () => {
  const [first, second] = await onlineRiders(2);
  await readyOrder();
  assert.equal((await answer(first, await waitForOffer(first), 'decline')).status, 200);
  assert.ok(await waitForOffer(second));
  assert.equal(await slots(first), 0);
});

test('an order waits for a rider to come online', async () => {
  await readyOrder();
  await sleep(300);
  const [rider] = await onlineRiders(1);
  assert.ok(await waitForOffer(rider));
});

test('cancelling withdraws the offer and frees the rider', async () => {
  const [rider] = await onlineRiders(1);
  const order = await readyOrder();
  const offer = await waitForOffer(rider);
  await w.move(order.id, 'CANCELLED', w.restaurant);
  assert.equal((await answer(rider, offer)).status, 409);
  assert.equal(await slots(rider), 0);
});

test('RACE: 20 parallel dispatches of one order make one offer', async () => {
  const riders = await onlineRiders(10);
  const order = await readyOrder();
  await Promise.all(Array.from({ length: 20 }, () => t.dispatcher.enqueue(order.id)));
  await until(async () => (await Promise.all(riders.map(offersOf))).flat().length);
  await sleep(500);
  const { rowCount } = await t.db.query('SELECT 1 FROM offers WHERE order_id = $1', [order.id]);
  assert.equal(rowCount, 1);
});

test('RACE: accept against cancel never leaves a half-finished state', async () => {
  const [rider] = await onlineRiders(1);
  for (let i = 0; i < 10; i++) {
    const order = await readyOrder();
    const offer = await waitForOffer(rider);
    await Promise.all([answer(rider, offer), w.move(order.id, 'CANCELLED', w.restaurant)]);
    // Whoever won, the order ends cancelled and the slot must come back exactly once.
    assert.equal(await slots(rider), 0);
  }
});

test('RACE: 60 orders, 20 riders: one rider each, capacity never exceeded', async () => {
  const riders = await onlineRiders(20);
  const orders = await Promise.all(Array.from({ length: 60 }, readyOrder));
  let maxSeen = 0;
  const work = async (rider) => {
    for (const offer of await offersOf(rider)) {
      // Three taps at once on the same button.
      const taps = await Promise.all([1, 2, 3].map(() => answer(rider, offer)));
      if (taps[0].status !== 200) continue;
      const { rows } = await t.db.query(
        "SELECT count(*)::int AS n FROM orders WHERE rider_id = $1 AND status IN ('READY', 'PICKED_UP')", [rider.id]);
      maxSeen = Math.max(maxSeen, rows[0].n);
      await w.move(offer.order_id, 'PICKED_UP', rider);
      await w.move(offer.order_id, 'DELIVERED', rider);
    }
  };
  const ids = orders.map((o) => o.id);
  await until(async () => {
    await Promise.all(riders.map(work));
    const { rows } = await t.db.query(
      "SELECT count(*)::int AS n FROM orders WHERE id = ANY($1) AND status = 'DELIVERED'", [ids]);
    return rows[0].n === 60;
  }, 40_000);
  const { rows } = await t.db.query(
    `SELECT order_id FROM offers WHERE order_id = ANY($1) AND status = 'ACCEPTED'
     GROUP BY order_id HAVING count(*) > 1`, [ids]);
  assert.equal(rows.length, 0);
  assert.ok(maxSeen >= 1 && maxSeen <= 2, `max load ${maxSeen}`);
  assert.deepEqual(await Promise.all(riders.map(slots)), riders.map(() => 0));
});

test('BATCHING: a second order going the same way joins the same rider', async () => {
  const [first, closer] = await onlineRiders(2);
  await t.locations.save(closer.id, { lat: near.lat + 0.05, lng: near.lng }); // outside 5 km for now
  const order = await readyOrder();
  assert.equal((await answer(first, await waitForOffer(first))).body.batched, false);
  await t.locations.save(closer.id, near); // now nearer to the restaurant than the first rider
  await readyOrder();
  const second = await waitForOffer(first);
  assert.notEqual(second.order_id, order.id);
  assert.equal((await answer(first, second)).body.batched, true);
  assert.deepEqual(await offersOf(closer), []);
});
