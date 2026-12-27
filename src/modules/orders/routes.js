import { requireRole } from '../auth/guards.js';
import { idParams, locationSchema } from '../../schemas.js';
import { trackingState } from '../tracking/eta.js';
import { changeStatus, createOrder, getOrder, presentOrder } from './service.js';
import { STATUSES } from './state-machine.js';

const security = [{ bearer: [] }];

const createBody = {
  type: 'object',
  required: ['restaurant_id', 'items'],
  properties: {
    restaurant_id: { type: 'string', format: 'uuid' },
    items: {
      type: 'array',
      minItems: 1,
      maxItems: 40,
      items: {
        type: 'object',
        required: ['name', 'price'],
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 200 },
          quantity: { type: 'integer', minimum: 1, maximum: 50, default: 1 },
          price: { type: 'number', minimum: 0, maximum: 10000, description: 'Rupees per unit' },
        },
      },
    },
    dropoff: { ...locationSchema, description: "Where to deliver. Defaults to the restaurant's location." },
  },
};

export async function orderRoutes(app, { db, dispatcher, hub, locations }) {
  app.post('/api/orders', {
    onRequest: requireRole('customer'),
    schema: {
      tags: ['orders'],
      summary: 'Place an order (safe to retry with the same Idempotency-Key)',
      security,
      headers: {
        type: 'object',
        required: ['idempotency-key'],
        properties: { 'idempotency-key': { type: 'string', minLength: 1, maxLength: 200 } },
      },
      body: createBody,
    },
  }, async (request, reply) => {
    const { order, created } = await createOrder(
      db, request.user.sub, request.headers['idempotency-key'], request.body);
    if (!created) reply.header('Idempotency-Replayed', 'true');
    return reply.code(created ? 201 : 200).send(presentOrder(order));
  });

  app.get('/api/orders/:id', {
    onRequest: requireRole(),
    schema: { tags: ['orders'], summary: 'Get one order', security, params: idParams },
  }, async (request) => {
    const order = await getOrder(db, request.params.id, request.user);
    const position = order.rider_id && (await locations.get(order.rider_id)).location;
    const { rider, eta_seconds, eta_at } = trackingState(order, position);
    return { ...presentOrder(order), rider, eta_seconds, eta_at };
  });

  app.post('/api/orders/:id/status', {
    onRequest: requireRole(),
    schema: {
      tags: ['orders'],
      summary: 'Move an order to its next status',
      security,
      params: idParams,
      body: {
        type: 'object',
        required: ['status'],
        properties: { status: { type: 'string', enum: STATUSES } },
      },
    },
  }, async (request) => {
    const order = await changeStatus(db, request.params.id, request.body.status, request.user);
    // Only drop a note in the queue. The worker finds the rider in the background.
    if (order.status === 'READY') await dispatcher.enqueue(order.id);
    await hub.publish(`order:${order.id}`, {});
    return presentOrder(order);
  });
}
