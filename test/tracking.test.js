import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { setupOrderWorld, startTestApp } from './helpers.js';
import { distanceMeters, etaSeconds } from '../src/modules/tracking/eta.js';

let t, w, baseUrl;
const near = { lat: 28.6139, lng: 77.209 };
before(async () => {
  t = await startTestApp();
  w = await setupOrderWorld(t, near);
  baseUrl = await t.app.listen({ port: 0, host: '127.0.0.1' });
});
after(() => t.stop());

// Reads Server-Sent Events from a real connection.
async function openStream(orderId, token) {
  const abort = new AbortController();
  const res = await fetch(`${baseUrl}/api/orders/${orderId}/track`, {
    headers: { authorization: `Bearer ${token}` }, signal: abort.signal,
  });
  if (res.status !== 200) return { status: res.status };
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  const next = async () => {
    for (;;) {
      const end = buffer.indexOf('\n\n');
      if (end >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const data = block.match(/^data: (.*)$/m);
        if (data) return { event: block.match(/^event: (.*)$/m)[1], ...JSON.parse(data[1]) };
        continue;
      }
      const { done, value } = await reader.read();
      if (done) return null;
      buffer += value;
    }
  };
  return { status: 200, type: res.headers.get('content-type'), next, close: () => abort.abort() };
}

test('a customer sees status, rider movement and a falling ETA, then the stream ends', async () => {
  const order = (await w.place(undefined, { ...w.orderBody, dropoff: { lat: near.lat + 0.03, lng: near.lng } })).body;
  await w.webhook(w.paidEvent(order));
  const stream = await openStream(order.id, w.customer.token);
  assert.equal(stream.type, 'text/event-stream');
  assert.equal((await stream.next()).status, 'PLACED');
  await w.move(order.id, 'ACCEPTED', w.restaurant);
  assert.equal((await stream.next()).status, 'ACCEPTED');
  await t.db.query('UPDATE orders SET rider_id = $2 WHERE id = $1', [order.id, w.rider.id]);
  await t.db.query('UPDATE riders SET slots_used = 1 WHERE id = $1', [w.rider.id]);
  await w.move(order.id, 'READY', w.restaurant);
  assert.equal((await stream.next()).status, 'READY');
  await w.move(order.id, 'PICKED_UP', w.rider);
  assert.equal((await stream.next()).status, 'PICKED_UP');

  const etas = [];
  for (const step of [0, 0.01, 0.02]) {
    await t.call('POST', `/api/riders/${w.rider.id}/location`,
      { token: w.rider.token, body: { lat: near.lat + step, lng: near.lng } });
    const event = await stream.next();
    assert.equal(event.event, 'location');
    assert.equal(event.rider.lat, near.lat + step);
    etas.push(event.eta_seconds);
  }
  assert.ok(etas[0] > etas[1] && etas[1] > etas[2], `ETA should fall: ${etas}`);
  await w.move(order.id, 'DELIVERED', w.rider);
  const last = await stream.next();
  assert.deepEqual([last.status, last.eta_seconds], ['DELIVERED', 0]);
  assert.equal(await stream.next(), null);
});

test('strangers cannot track an order', async () => {
  const { body: order } = await w.place();
  assert.equal((await openStream(order.id, w.stranger.token)).status, 403);
  assert.equal((await openStream(order.id, 'nope')).status, 401);
});

test('distance and ETA are realistic', () => {
  const delhi = { lat: 28.6139, lng: 77.209 };
  const agra = { lat: 27.1767, lng: 78.0081 };
  const km = distanceMeters(delhi, agra) / 1000;
  assert.ok(km > 170 && km < 190, `${km} km`);
  const order = { status: 'PICKED_UP', pickup_lat: 28.6, pickup_lng: 77.2, drop_lat: 28.63, drop_lng: 77.2, updated_at: new Date() };
  const minutes = etaSeconds(order, { lat: 28.6, lng: 77.2 }) / 60; // about 3.3 km
  assert.ok(minutes > 10 && minutes < 16, `${minutes} minutes`);
  assert.equal(etaSeconds({ ...order, status: 'CANCELLED' }, null), null);
});
