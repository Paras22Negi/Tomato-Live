import { randomUUID } from 'node:crypto';
import { signPayload } from '../src/modules/payments/signature.js';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db.js';
import { createRedis } from '../src/redis.js';
import { createDispatcher } from '../src/modules/dispatch/dispatcher.js';
import { createLocationStore } from '../src/modules/locations/store.js';

export function testDatabaseUrl() {
  const url = new URL(process.env.DATABASE_URL);
  url.pathname = '/tomato_test';
  return url.toString();
}

export async function startTestApp(overrides = {}) {
  const config = {
    webhookSecret: 'whsec_test', jwtSecret: 'test-secret-test-secret-test-secret', evalHooksEnabled: true,
    redisUrl: process.env.REDIS_URL, prefix: `test-${randomUUID()}`, offerTtlSeconds: 30, dispatchRadiusKm: 5,
    ...overrides,
  };
  const db = createDb(testDatabaseUrl());
  const redis = createRedis(config.redisUrl);
  const locations = createLocationStore(redis, `${config.prefix}:riders`);
  const log = { info() {}, error: console.error };
  const dispatcher = createDispatcher({ db, redis, locations, config, log });
  const app = await buildApp({ config, db, locations, dispatcher });
  // Tests that need background dispatch call dispatcher.start() themselves.
  return {
    app,
    db,
    locations,
    dispatcher,
    // inject() sends a fake HTTP request straight into the app.
    call: async (method, url, { body, token, headers = {} } = {}) => {
      const res = await app.inject({
        method, url, payload: body, headers: { ...headers, ...(token && { authorization: `Bearer ${token}` }) },
      });
      return { status: res.statusCode, body: res.json() };
    },
    stop: async () => {
      await app.close();
      await dispatcher.stop();
      const keys = await redis.keys(`${config.prefix}:*`);
      if (keys.length) await redis.del(keys);
      redis.disconnect();
      await db.end();
    },
  };
}

// Creates one of each actor plus helpers for the common order steps.
export async function setupOrderWorld(t, near = { lat: 28.6139, lng: 77.209 }) {
  const { body: actors } = await t.call('POST', '/api/eval/actors', {
    body: { riders: 1, restaurants: 1, customers: 2, near },
  });
  const [customer, stranger] = actors.customers;
  const [restaurant] = actors.restaurants;
  const [rider] = actors.riders;
  const orderBody = { restaurant_id: restaurant.id, items: [{ name: 'Dosa', quantity: 2, price: 99.95 }] };

  const place = (key = randomUUID(), body = orderBody) =>
    t.call('POST', '/api/orders', { token: customer.token, body, headers: { 'idempotency-key': key } });
  const move = (id, status, actor) =>
    t.call('POST', `/api/orders/${id}/status`, { token: actor.token, body: { status } });
  const webhook = (event, { secret = 'whsec_test', timestamp, signature } = {}) => {
    const raw = JSON.stringify(event);
    return t.call('POST', '/api/payments/webhook', {
      body: raw,
      headers: { 'content-type': 'application/json', 'x-signature': signature ?? signPayload(secret, raw, timestamp) },
    });
  };
  const paidEvent = (order, extra = {}) => ({
    id: `evt_${randomUUID()}`, type: 'payment.succeeded', data: { order_id: order.id, amount: order.total, ...extra },
  });
  const placePaid = async () => {
    const { body: order } = await place();
    await webhook(paidEvent(order));
    return order;
  };
  return { customer, stranger, restaurant, rider, orderBody, place, move, webhook, paidEvent, placePaid };
}
