import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { setupOrderWorld, startTestApp } from './helpers.js';
import { signPayload } from '../src/modules/payments/signature.js';

let t, w;
before(async () => { t = await startTestApp(); w = await setupOrderWorld(t); });
after(() => t.stop());

const isPaid = async (id) => (await t.call('GET', `/api/orders/${id}`, { token: w.customer.token })).body.paid;
const now = () => Math.floor(Date.now() / 1000);

test('an order cannot be accepted until the webhook arrives', async () => {
  const { body: order } = await w.place();
  const early = await w.move(order.id, 'ACCEPTED', w.restaurant);
  assert.equal(early.status, 409);
  assert.equal(early.body.error.code, 'PAYMENT_REQUIRED');
  assert.equal((await w.webhook(w.paidEvent(order))).status, 200);
  assert.equal((await w.move(order.id, 'ACCEPTED', w.restaurant)).status, 200);
});

test('forged, tampered, stale and unsigned webhooks are rejected', async () => {
  const { body: order } = await w.place();
  const event = w.paidEvent(order);
  const goodSignature = signPayload('whsec_test', JSON.stringify(event));
  const attempts = {
    'wrong secret': [event, { secret: 'guess' }],
    'changed body': [{ ...event, id: 'evt_changed' }, { signature: goodSignature }],
    'old timestamp': [event, { timestamp: now() - 301 }],
    'future timestamp': [event, { timestamp: now() + 400 }],
    garbage: [event, { signature: 'hello' }],
    empty: [event, { signature: '' }],
  };
  for (const [name, args] of Object.entries(attempts)) {
    assert.equal((await w.webhook(...args)).status, 401, name);
  }
  assert.equal(await isPaid(order.id), false);
});

test('the same event sent 10 times at once counts once', async () => {
  const { body: order } = await w.place();
  const event = w.paidEvent(order);
  const results = await Promise.all(Array.from({ length: 10 }, () => w.webhook(event)));
  assert.ok(results.every((r) => r.status === 200));
  assert.equal(results.filter((r) => !r.body.duplicate).length, 1);
  assert.equal(await isPaid(order.id), true);
});

test('wrong amount is refused, and the correct event still works afterwards', async () => {
  const { body: order } = await w.place();
  const event = w.paidEvent(order);
  const wrong = await w.webhook({ ...event, data: { ...event.data, amount: 1 } });
  assert.equal(wrong.status, 422);
  assert.equal(await isPaid(order.id), false);
  assert.equal((await w.webhook(event)).body.duplicate, false);
});

test('signed but malformed events get 400, unknown types are ignored', async () => {
  assert.equal((await w.webhook({ id: 'x', type: 'payment.succeeded', data: {} })).status, 400);
  assert.equal((await w.webhook({ id: 'x', type: 'payment.failed', data: {} })).body.ignored, true);
});
