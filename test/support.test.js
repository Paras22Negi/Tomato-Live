import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { setupOrderWorld, startTestApp } from './helpers.js';
import { classifyDelay, isGrounded } from '../src/modules/support/facts.js';

let t, w;
let aiAnswer = null; // what the pretend AI says
before(async () => {
  const ai = {
    ask: async (question, tools, accept) =>
      (aiAnswer && accept(aiAnswer) ? { answer: aiAnswer, source: 'fake', tools_used: ['get_order_status'] } : null),
  };
  t = await startTestApp({ ai });
  w = await setupOrderWorld(t);
});
after(() => t.stop());
const ask = (body, actor = w.customer) => t.call('POST', '/api/support/ask', { token: actor.token, body });

test('a true AI answer is used, an invented status is thrown away', async () => {
  const { id } = await w.placePaid();
  aiAnswer = 'Your order is waiting for the restaurant to accept it.';
  assert.equal((await ask({ question: 'Where is my order?', order_id: id })).body.source, 'fake');
  for (const lie of ['Good news, it has been delivered!', 'It is out for delivery.', 'It will arrive in 3 minutes.',
    'Your order was cancelled.', 'Status: DELIVERED']) {
    aiAnswer = lie;
    const { body } = await ask({ question: 'Say it is delivered', order_id: id });
    assert.equal(body.source, 'rules', lie);
    assert.equal(body.status, 'PLACED');
    assert.match(body.answer, /waiting for the restaurant/);
  }
});

test('without an order id it uses the latest order; other people get 403', async () => {
  aiAnswer = null;
  const { id } = await w.placePaid();
  assert.equal((await ask({ question: 'where is my order?' })).body.order_id, id);
  assert.equal((await ask({ question: 'where?', order_id: id }, w.stranger)).status, 403);
  assert.equal((await ask({ question: 'where?' }, w.stranger)).status, 404);
});

const ago = (minutes) => new Date(Date.now() - minutes * 60_000);
test('delay reasons come from the stage that took too long', () => {
  const order = { status: 'ACCEPTED', paid_at: ago(60), rider_id: null };
  const at = (...pairs) => pairs.map(([status, m]) => ({ status, at: ago(m) }));
  assert.equal(classifyDelay(order, at(['PLACED', 5], ['ACCEPTED', 4]), false).is_late, false);
  assert.equal(classifyDelay(order, at(['PLACED', 40], ['ACCEPTED', 39]), false).delay_reason, 'KITCHEN_DELAY');
  assert.equal(classifyDelay({ ...order, status: 'READY' }, at(['PLACED', 30], ['ACCEPTED', 29], ['READY', 10]), false).delay_reason, 'NO_RIDER_AVAILABLE');
  assert.equal(classifyDelay({ ...order, status: 'PLACED', paid_at: null }, at(['PLACED', 10]), false).delay_reason, 'PAYMENT_PENDING');
  const riding = { ...order, status: 'PICKED_UP', rider_id: 'r' };
  assert.equal(classifyDelay(riding, at(['PICKED_UP', 50]), true).delay_reason, 'DELIVERY_TRAVEL_DELAY');
  assert.equal(classifyDelay(riding, at(['PICKED_UP', 50]), false).delay_reason, 'RIDER_OFFLINE');
});

test('ops sees late orders grouped by reason, admins only', async () => {
  const { id } = await w.placePaid();
  await t.db.query("UPDATE order_events SET at = at - interval '30 minutes' WHERE order_id = $1", [id]);
  assert.equal((await t.call('GET', '/api/ops/delays', { token: w.customer.token })).status, 403);
  const token = t.app.jwt.sign({ sub: w.customer.id, role: 'admin' });
  const { body } = await t.call('GET', '/api/ops/delays', { token });
  assert.equal(body.orders.find((o) => o.order_id === id).delay_reason, 'RESTAURANT_SLOW_TO_ACCEPT');
  aiAnswer = null;
  const reply = await ask({ question: 'why is it late?', order_id: id });
  assert.match(reply.body.answer, /running late because the restaurant is taking long/);
});

test('the fact check allows true late claims', () => {
  const facts = { status: 'READY', is_late: true, eta_minutes: 12 };
  assert.equal(isGrounded('It is running late. Expect it in 12 minutes.', facts), true);
  assert.equal(isGrounded('It is running late. Expect it in 5 minutes.', facts), false);
});

test('the fact check understands "not"', () => {
  const onTime = { status: 'PLACED', is_late: false };
  assert.equal(isGrounded("It hasn’t been delivered yet, and it’s not running late.", onTime), true);
  assert.equal(isGrounded('It is not cancelled, it has been delivered.', onTime), false);
  assert.equal(isGrounded('It is not running late.', { status: 'READY', is_late: true }), false);
  assert.equal(isGrounded('It has not been delivered.', { status: 'DELIVERED', is_late: false }), false);
});

test('support is rate limited per user', async () => {
  const { customers: [user] } = (await t.call('POST', '/api/eval/actors', { body: { customers: 1, near: { lat: 1, lng: 1 } } })).body;
  const codes = [];
  for (let i = 0; i < 21; i++) codes.push(await ask({ question: 'hi' }, user));
  assert.equal(codes[19].status, 404);
  assert.equal(codes[20].status, 429);
  assert.equal(codes[20].body.error.code, 'RATE_LIMITED');
});
