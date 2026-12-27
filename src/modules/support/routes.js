import { AppError } from '../../errors.js';
import { requireRole } from '../auth/guards.js';
import { getOrder } from '../orders/service.js';
import { buildFacts, classifyDelay, isGrounded, plainAnswer } from './facts.js';

const security = [{ bearer: [] }];

export async function supportRoutes(app, { db, locations, ai }) {
  app.post('/api/support/ask', {
    onRequest: requireRole(),
    // AI calls are slow and limited, so this route has a tighter limit.
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    schema: {
      tags: ['support'],
      summary: 'Ask about an order: "where is my order?", "why is it late?"',
      description: "Without `order_id`, uses the customer's most recent order.",
      security,
      body: {
        type: 'object',
        required: ['question'],
        properties: {
          question: { type: 'string', minLength: 1, maxLength: 500 },
          order_id: { type: 'string', format: 'uuid' },
        },
      },
    },
  }, async (request) => {
    const { question } = request.body;
    const orderId = request.body.order_id ?? await latestOrderId(request.user.sub);
    if (!orderId) throw new AppError(404, 'ORDER_NOT_FOUND', 'You have no orders yet');
    const order = await getOrder(db, orderId, request.user);

    const { rows: events } = await db.query(
      'SELECT status, at FROM order_events WHERE order_id = $1 ORDER BY id', [orderId]);
    const rider = order.rider_id ? await locations.get(order.rider_id) : { online: false, location: null };
    const facts = buildFacts(order, events, rider);

    const { is_late, delay_reason, delay_detail, minutes_over, ...status } = facts;
    const tools = {
      get_order_status: { description: 'Current status, rider and ETA of the order', run: () => status },
      get_delay_reason: {
        description: 'Whether the order is late, and why',
        run: () => ({ is_late, delay_reason, delay_detail, minutes_over }),
      },
    };
    const reply = await ai.ask(question, tools, (answer) => isGrounded(answer, facts))
      ?? { answer: plainAnswer(facts), source: 'rules', tools_used: Object.keys(tools) };

    // status comes from the database, never from the AI.
    return { ...reply, order_id: orderId, status: order.status, facts };
  });

  app.get('/api/ops/delays', {
    onRequest: requireRole('admin'),
    schema: { tags: ['support'], summary: 'Late active orders, with the reason for each', security },
  }, async () => {
    const { rows } = await db.query(
      `SELECT o.*, (SELECT json_agg(json_build_object('status', e.status, 'at', e.at) ORDER BY e.id)
                    FROM order_events e WHERE e.order_id = o.id) AS events
       FROM orders o WHERE status NOT IN ('DELIVERED', 'CANCELLED')
       ORDER BY created_at DESC LIMIT 500`);
    const orders = [];
    const by_reason = {};
    for (const order of rows) {
      const online = order.rider_id ? (await locations.get(order.rider_id)).online : false;
      const { is_late, delay_reason, delay_detail, minutes_over } = classifyDelay(order, order.events ?? [], online);
      if (!is_late) continue;
      by_reason[delay_reason] = (by_reason[delay_reason] ?? 0) + 1;
      orders.push({ order_id: order.id, status: order.status, delay_reason, delay_detail, minutes_over });
    }
    return { total: orders.length, by_reason, orders };
  });

  const latestOrderId = async (customerId) => (await db.query(
    'SELECT id FROM orders WHERE customer_id = $1 ORDER BY created_at DESC LIMIT 1', [customerId])).rows[0]?.id;
}
