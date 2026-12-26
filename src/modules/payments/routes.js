import { AppError } from '../../errors.js';
import { withTransaction } from '../../db.js';
import { toPaise } from '../orders/service.js';
import { isValidSignature } from './signature.js';

export async function paymentRoutes(app, { db, webhookSecret }) {
  // The signature covers the exact bytes sent, so keep them alongside the parsed
  // JSON. This parser applies only to the routes in this file.
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, async (request, raw) => {
    request.rawBody = raw;
    try {
      return JSON.parse(raw);
    } catch {
      throw new AppError(400, 'BAD_REQUEST', 'Body is not valid JSON');
    }
  });

  app.post('/api/payments/webhook', {
    // Runs before validation: a forged request learns nothing about our format.
    preValidation: async (request) => {
      if (!isValidSignature(webhookSecret, request.headers['x-signature'], request.rawBody ?? '')) {
        throw new AppError(401, 'INVALID_SIGNATURE', 'Signature is missing, wrong or expired');
      }
    },
    schema: {
      tags: ['payments'],
      summary: 'Signed events from the payment provider',
      description: 'Header `X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`',
      body: {
        type: 'object',
        required: ['id', 'type', 'data'],
        properties: {
          id: { type: 'string', minLength: 1, maxLength: 200 },
          type: { type: 'string' },
          data: { type: 'object' },
        },
        if: { properties: { type: { const: 'payment.succeeded' } } },
        then: {
          properties: {
            data: {
              type: 'object',
              required: ['order_id', 'amount'],
              properties: {
                order_id: { type: 'string', format: 'uuid' },
                amount: { type: 'number', minimum: 0, maximum: 20000000 },
              },
            },
          },
        },
      },
    },
  }, async (request) => {
    const { id, type, data } = request.body;
    // Reply 200 to events we don't use, or the provider would keep resending them.
    if (type !== 'payment.succeeded') return { received: true, ignored: true };

    return withTransaction(db, async (tx) => {
      const { rows: [order] } = await tx.query(
        'SELECT id, total_paise FROM orders WHERE id = $1 FOR UPDATE', [data.order_id]);
      if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
      if (toPaise(data.amount) !== order.total_paise) {
        throw new AppError(422, 'AMOUNT_MISMATCH', 'Paid amount does not match the order total');
      }
      const { rowCount } = await tx.query(
        `INSERT INTO payment_events (id, order_id, amount_paise) VALUES ($1, $2, $3)
         ON CONFLICT (id) DO NOTHING`, [id, order.id, order.total_paise]);
      if (!rowCount) return { received: true, duplicate: true };

      await tx.query(
        'UPDATE orders SET paid_at = COALESCE(paid_at, now()), updated_at = now() WHERE id = $1', [order.id]);
      return { received: true, duplicate: false };
    });
  });
}
