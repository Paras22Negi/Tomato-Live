// Plays the payment provider: node --env-file=.env scripts/mock-payment.js <order id> <amount>
import { randomUUID } from 'node:crypto';
import { signPayload } from '../src/modules/payments/signature.js';

const [orderId, amount] = process.argv.slice(2);
const baseUrl = process.env.BASE_URL ?? `http://localhost:${process.env.PORT ?? 3000}`;
const body = JSON.stringify({
  id: `evt_${randomUUID()}`, type: 'payment.succeeded', data: { order_id: orderId, amount: Number(amount) },
});
const res = await fetch(`${baseUrl}/api/payments/webhook`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-signature': signPayload(process.env.WEBHOOK_SECRET, body) },
  body,
});
console.log(res.status, await res.text());
