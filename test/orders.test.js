import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setupOrderWorld, startTestApp } from './helpers.js';

let t, w;
before(async () => { t = await startTestApp(); w = await setupOrderWorld(t); });
after(() => t.stop());

const assignRider = async (orderId) => {
  await t.db.query('UPDATE orders SET rider_id = $2 WHERE id = $1', [orderId, w.rider.id]);
  await t.db.query('UPDATE riders SET active_orders = 1 WHERE id = $1', [w.rider.id]);
};
const riderLoad = async () =>
  (await t.db.query('SELECT active_orders FROM riders WHERE id = $1', [w.rider.id])).rows[0].active_orders;

test('order has id, status and a server-computed total', async () => {
  const { status, body } = await w.place(randomUUID(), { ...w.orderBody, total: 1 });
  assert.equal(status, 201);
  assert.equal(body.status, 'PLACED');
  assert.equal(body.total, 199.9);
});

test('20 simultaneous retries create exactly one order', async () => {
  const key = randomUUID();
  const results = await Promise.all(Array.from({ length: 20 }, () => w.place(key)));
  assert.equal(new Set(results.map((r) => r.body.id)).size, 1);
  assert.equal(results.filter((r) => r.status === 201).length, 1);
  const { rowCount } = await t.db.query('SELECT 1 FROM orders WHERE idempotency_key = $1', [key]);
  assert.equal(rowCount, 1);
});

test('a key cannot be reused for a different order, and is required', async () => {
  const key = randomUUID();
  await w.place(key);
  const different = await w.place(key, { ...w.orderBody, items: [{ name: 'Idli', price: 40 }] });
  assert.equal(different.status, 422);
  const missing = await t.call('POST', '/api/orders', { token: w.customer.token, body: w.orderBody });
  assert.equal(missing.status, 400);
});

test('full journey, freeing the rider at the end', async () => {
  const { id } = await w.placePaid();
  assert.equal((await w.move(id, 'ACCEPTED', w.restaurant)).body.status, 'ACCEPTED');
  assert.equal((await w.move(id, 'READY', w.restaurant)).body.status, 'READY');
  await assignRider(id);
  assert.equal((await w.move(id, 'PICKED_UP', w.rider)).body.status, 'PICKED_UP');
  assert.equal((await w.move(id, 'CANCELLED', w.restaurant)).status, 409);
  assert.equal((await w.move(id, 'DELIVERED', w.rider)).body.status, 'DELIVERED');
  assert.equal(await riderLoad(), 0);
  const { rows } = await t.db.query('SELECT status FROM order_events WHERE order_id = $1 ORDER BY id', [id]);
  assert.deepEqual(rows.map((r) => r.status), ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED']);
});

test('illegal jumps are refused and change nothing', async () => {
  const { id } = await w.placePaid();
  for (const status of ['READY', 'PICKED_UP', 'DELIVERED', 'PLACED']) {
    const res = await w.move(id, status, w.restaurant);
    assert.equal(res.status, 409, status);
    assert.equal(res.body.error.code, 'ILLEGAL_TRANSITION');
  }
  const { body } = await t.call('GET', `/api/orders/${id}`, { token: w.customer.token });
  assert.equal(body.status, 'PLACED');
});

test('cancellation rules', async () => {
  const early = await w.placePaid();
  assert.equal((await w.move(early.id, 'CANCELLED', w.customer)).body.status, 'CANCELLED');
  assert.equal((await w.move(early.id, 'ACCEPTED', w.restaurant)).status, 409);
  const cooking = await w.placePaid();
  await w.move(cooking.id, 'ACCEPTED', w.restaurant);
  assert.equal((await w.move(cooking.id, 'CANCELLED', w.customer)).status, 403);
  assert.equal((await w.move(cooking.id, 'CANCELLED', w.restaurant)).status, 200);
});

test('three simultaneous accepts: only one wins', async () => {
  for (let i = 0; i < 10; i++) {
    const { id } = await w.placePaid();
    const results = await Promise.all([1, 2, 3].map(() => w.move(id, 'ACCEPTED', w.restaurant)));
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409, 409]);
  }
});

test('strangers cannot see or change an order', async () => {
  const { id } = await w.placePaid();
  assert.equal((await t.call('GET', `/api/orders/${id}`, { token: w.stranger.token })).status, 403);
  assert.equal((await w.move(id, 'CANCELLED', w.stranger)).status, 403);
  assert.equal((await t.call('GET', `/api/orders/${id}`)).status, 401);
  assert.equal((await t.call('GET', `/api/orders/${randomUUID()}`, { token: w.customer.token })).status, 404);
});
