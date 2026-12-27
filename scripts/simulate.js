// Simulates a busy city against a running server and checks the promises:
// one rider per order, never more than capacity, every order delivered.
//   npm run simulate                                    200 orders, 100 riders, local server
//   BASE_URL=https://... ORDERS=300 SECONDS=120 npm run simulate
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { signPayload } from '../src/modules/payments/signature.js';

const BASE_URL = process.env.BASE_URL ?? `http://localhost:${process.env.PORT ?? 3000}`;
const ORDERS = Number(process.env.ORDERS ?? 200);
const RIDERS = Number(process.env.RIDERS ?? 100);
const SECONDS = Number(process.env.SECONDS ?? 40); // orders are spread over this time
const CAPACITY = 2;
// A random spot, so earlier runs' riders and orders don't mix with this one.
const near = { lat: 10 + Math.random() * 15, lng: 73 + Math.random() * 10 };
const nearby = (spread) => ({
  lat: near.lat + (Math.random() - 0.5) * spread, lng: near.lng + (Math.random() - 0.5) * spread,
});

const problems = [];
const latencies = [];
let requests = 0;
async function call(method, path, { token, body, headers = {} } = {}) {
  requests++;
  const raw = typeof body === 'string' ? body : body && JSON.stringify(body);
  const started = performance.now();
  const res = await fetch(BASE_URL + path, {
    method,
    body: raw,
    headers: {
      ...(raw && { 'content-type': 'application/json' }), ...(token && { authorization: `Bearer ${token}` }), ...headers,
    },
  });
  latencies.push(performance.now() - started);
  const json = await res.json();
  if (res.status >= 500 || res.status === 429) problems.push(`${method} ${path} -> ${res.status} ${json.error?.code}`);
  return { status: res.status, body: json };
}

const { body: actors } = await call('POST', '/api/eval/actors', {
  body: { riders: RIDERS, restaurants: 10, customers: 20, near, rider_capacity: CAPACITY },
});
const orders = new Map(); // id -> { readyAt, offeredAt, riders: Set, delivered }
let finished = false;
const allDelivered = () => orders.size === ORDERS && [...orders.values()].every((o) => o.delivered);

async function rider(actor) {
  let position = nearby(0.04);
  let load = 0;
  const ping = async () => {
    while (!finished) {
      position = { lat: position.lat + (Math.random() - 0.5) * 0.001, lng: position.lng + (Math.random() - 0.5) * 0.001 };
      await call('POST', `/api/riders/${actor.id}/location`, { token: actor.token, body: position });
      await sleep(5000);
    }
  };
  const deliver = async (orderId) => {
    await sleep(1000 + Math.random() * 3000);
    for (const status of ['PICKED_UP', 'DELIVERED']) {
      const res = await call('POST', `/api/orders/${orderId}/status`, { token: actor.token, body: { status } });
      if (res.status !== 200) problems.push(`order ${orderId} ${status} -> ${res.status}`);
      if (status === 'DELIVERED') load--;
    }
    orders.get(orderId).delivered = true;
  };
  const work = async () => {
    await sleep(Math.random() * 1000);
    while (!finished) {
      const { body } = await call('GET', `/api/riders/${actor.id}/offers`, { token: actor.token });
      for (const offer of body.offers ?? []) {
        const order = orders.get(offer.order_id);
        if (!order) continue;
        order.offeredAt ??= Date.now();
        const res = await call('POST', `/api/riders/${actor.id}/offers/${offer.offer_id}/accept`, { token: actor.token });
        if (res.status !== 200) continue;
        order.riders.add(actor.id);
        if (order.riders.size > 1) problems.push(`DOUBLE ASSIGNMENT on order ${offer.order_id}`);
        if (++load > CAPACITY) problems.push(`OVER CAPACITY: rider ${actor.id} has ${load}`);
        deliver(offer.order_id).catch((err) => problems.push(err.message));
      }
      await sleep(1000);
    }
  };
  await Promise.all([ping(), work()]);
}

async function placeOrder(i) {
  await sleep((i / ORDERS) * SECONDS * 1000);
  const customer = actors.customers[i % actors.customers.length];
  const restaurant = actors.restaurants[i % actors.restaurants.length];
  const { body: order } = await call('POST', '/api/orders', {
    token: customer.token,
    headers: { 'idempotency-key': randomUUID() },
    body: { restaurant_id: restaurant.id, items: [{ name: 'Thali', quantity: 1, price: 150 }], dropoff: nearby(0.05) },
  });
  const event = JSON.stringify({ id: `evt_${randomUUID()}`, type: 'payment.succeeded', data: { order_id: order.id, amount: order.total } });
  await call('POST', '/api/payments/webhook', {
    body: event, headers: { 'x-signature': signPayload(process.env.WEBHOOK_SECRET, event) },
  });
  await call('POST', `/api/orders/${order.id}/status`, { token: restaurant.token, body: { status: 'ACCEPTED' } });
  const state = { readyAt: Date.now(), offeredAt: null, riders: new Set(), delivered: false };
  orders.set(order.id, state);
  await call('POST', `/api/orders/${order.id}/status`, { token: restaurant.token, body: { status: 'READY' } });
}

const started = Date.now();
const safely = (promise) => promise.catch((err) => problems.push(err.message));
const everyone = Promise.all([
  ...actors.riders.map((r) => safely(rider(r))),
  ...Array.from({ length: ORDERS }, (_, i) => safely(placeOrder(i))),
]);
while (!allDelivered() && Date.now() - started < (SECONDS + 60) * 1000) await sleep(500);
finished = true;
await everyone;

const percentile = (values, p) => values.sort((a, b) => a - b)[Math.floor((values.length - 1) * p)];
const states = [...orders.values()];
const waits = states.filter((o) => o.offeredAt).map((o) => o.offeredAt - o.readyAt);
const delivered = states.filter((o) => o.delivered).length;
if (delivered !== ORDERS) problems.push(`only ${delivered} of ${ORDERS} orders were delivered`);
console.log({
  orders: ORDERS, riders: RIDERS, delivered, seconds: Math.round((Date.now() - started) / 1000), requests,
  ready_to_offer_ms: { p50: percentile(waits, 0.5), p95: percentile(waits, 0.95), max: percentile(waits, 1) },
  http_ms: { p50: Math.round(percentile(latencies, 0.5)), p95: Math.round(percentile(latencies, 0.95)) },
  problems: problems.length,
});
console.log(problems.length ? [...new Set(problems)].slice(0, 20).join('\n') : 'PASS: no double assignment, no rider over capacity');
process.exit(problems.length ? 1 : 0);
