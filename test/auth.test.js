import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { startTestApp } from './helpers.js';
import { requireRole } from '../src/modules/auth/guards.js';

let t;
before(async () => {
  t = await startTestApp();
  t.app.get('/test/riders-only', { onRequest: requireRole('rider') }, async () => ({ ok: true }));
});
after(() => t.stop());

const account = (extra = {}) => ({
  role: 'customer', name: 'Asha', email: `${randomUUID()}@example.com`, password: 'password123', ...extra,
});
const near = { lat: 28.6139, lng: 77.209 };

test('register, log in, and use the token', async () => {
  const body = account();
  const created = await t.call('POST', '/api/auth/register', { body });
  assert.equal(created.status, 201);
  const login = await t.call('POST', '/api/auth/login', { body: { email: body.email.toUpperCase(), password: body.password } });
  assert.equal(login.status, 200);
  const me = await t.call('GET', '/api/auth/me', { token: login.body.token });
  assert.deepEqual(me.body, { id: created.body.user.id, role: 'customer' });
});

test('wrong password and unknown email look identical', async () => {
  const body = account();
  await t.call('POST', '/api/auth/register', { body });
  const wrong = await t.call('POST', '/api/auth/login', { body: { email: body.email, password: 'nope' } });
  const unknown = await t.call('POST', '/api/auth/login', { body: { email: 'ghost@example.com', password: 'nope' } });
  assert.equal(wrong.status, 401);
  assert.equal(unknown.status, 401);
  assert.equal(wrong.body.error.code, unknown.body.error.code);
});

test('duplicate email is refused, even when both arrive together', async () => {
  const body = account();
  const results = await Promise.all([1, 2].map(() => t.call('POST', '/api/auth/register', { body })));
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
});

test('bad input is refused with field details', async () => {
  const admin = await t.call('POST', '/api/auth/register', { body: account({ role: 'admin' }) });
  assert.equal(admin.status, 400);
  assert.equal(admin.body.error.code, 'VALIDATION_ERROR');
  assert.equal(admin.body.error.details[0].field, 'body/role');
  const noLocation = await t.call('POST', '/api/auth/register', { body: account({ role: 'restaurant' }) });
  assert.equal(noLocation.status, 400);
});

test('401 without a valid token, 403 with the wrong role', async () => {
  assert.equal((await t.call('GET', '/test/riders-only')).status, 401);
  assert.equal((await t.call('GET', '/test/riders-only', { token: 'forged.token.here' })).status, 401);
  const { body } = await t.call('POST', '/api/eval/actors', { body: { riders: 1, customers: 1, near } });
  assert.equal((await t.call('GET', '/test/riders-only', { token: body.customers[0].token })).status, 403);
  assert.equal((await t.call('GET', '/test/riders-only', { token: body.riders[0].token })).status, 200);
});

test('unknown routes use the same error format', async () => {
  const res = await t.call('GET', '/nope');
  assert.equal(res.status, 404);
  assert.deepEqual(Object.keys(res.body.error), ['code', 'message', 'details', 'request_id']);
});

test('eval actors match the contract exactly', async () => {
  const { status, body } = await t.call('POST', '/api/eval/actors', {
    body: { riders: 100, restaurants: 2, customers: 3, near, rider_capacity: 2 },
  });
  assert.equal(status, 200);
  assert.deepEqual([body.riders.length, body.restaurants.length, body.customers.length], [100, 2, 3]);
  assert.deepEqual(Object.keys(body.riders[0]), ['id', 'token', 'capacity']);
  assert.deepEqual(Object.keys(body.customers[0]), ['id', 'token']);
  assert.equal(body.riders[0].capacity, 2);
});

test('eval hook does not exist when the flag is off', async () => {
  const off = await startTestApp({ evalHooksEnabled: false });
  try {
    assert.equal((await off.call('POST', '/api/eval/actors', { body: { riders: 1, near } })).status, 404);
  } finally {
    await off.stop();
  }
});

test('the database itself refuses to exceed rider capacity', async () => {
  const { body } = await t.call('POST', '/api/eval/actors', { body: { riders: 1, near, rider_capacity: 1 } });
  await assert.rejects(
    t.db.query('UPDATE riders SET active_orders = 2 WHERE id = $1', [body.riders[0].id]),
    /rider_within_capacity/,
  );
});
