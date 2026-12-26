import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp } from './helpers.js';

let t, riders, customer;
const near = { lat: 28.6139, lng: 77.209 };
before(async () => {
  t = await startTestApp();
  const { body } = await t.call('POST', '/api/eval/actors', { body: { riders: 3, customers: 1, near } });
  riders = body.riders;
  [customer] = body.customers;
});
after(() => t.stop());
const ping = (rider, body, token = rider.token) =>
  t.call('POST', `/api/riders/${rider.id}/location`, { token, body });

test('a ping puts the rider online at that position', async () => {
  assert.equal((await t.call('GET', `/api/riders/${riders[0].id}`, { token: riders[0].token })).body.online, false);
  assert.equal((await ping(riders[0], near)).status, 200);
  const { body } = await t.call('GET', `/api/riders/${riders[0].id}`, { token: riders[0].token });
  assert.equal(body.online, true);
  assert.ok(Math.abs(body.location.lat - near.lat) < 0.0001);
});

test('only that rider may send it, with a valid position', async () => {
  assert.equal((await ping(riders[0], near, riders[1].token)).status, 403);
  assert.equal((await ping(riders[0], near, customer.token)).status, 403);
  assert.equal((await ping(riders[0], { lat: 200, lng: 0 })).status, 400);
});

test('nearest first, inside the radius, and silent riders disappear after 60s', async () => {
  const [a, b, c] = riders;
  const now = Date.now();
  await t.locations.save(a.id, { lat: near.lat + 0.02, lng: near.lng }, now); // about 2.2 km
  await t.locations.save(b.id, { lat: near.lat + 0.01, lng: near.lng }, now - 30_000); // about 1.1 km
  await t.locations.save(c.id, { lat: near.lat + 0.1, lng: near.lng }, now); // about 11 km
  assert.deepEqual(await t.locations.nearest(near, 5, now), [b.id, a.id]);
  assert.deepEqual(await t.locations.nearest(near, 5, now + 30_000), [a.id]); // b silent for 60s
  assert.equal((await t.locations.get(b.id, now + 30_000)).online, false);
  assert.equal(await t.locations.removeStale(now + 30_000), 1);
});
