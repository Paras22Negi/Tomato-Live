import { createHmac, timingSafeEqual } from 'node:crypto';

const TOLERANCE_SECONDS = 300;

// HMAC: only someone who knows the secret can produce the right value.
const hmac = (secret, timestamp, rawBody) =>
  createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest();

export function signPayload(secret, rawBody, timestamp = Math.floor(Date.now() / 1000)) {
  return `t=${timestamp},v1=${hmac(secret, timestamp, rawBody).toString('hex')}`;
}

export function isValidSignature(secret, header, rawBody, now = Date.now() / 1000) {
  const match = /^t=(\d{1,12}),\s*v1=([0-9a-f]{64})$/i.exec(header ?? '');
  if (!match) return false;
  const [, timestamp, signature] = match;
  // A captured request with a genuine signature stops working after 5 minutes.
  if (Math.abs(now - Number(timestamp)) > TOLERANCE_SECONDS) return false;
  // Constant-time compare: response time does not hint how much was correct.
  return timingSafeEqual(hmac(secret, timestamp, rawBody), Buffer.from(signature, 'hex'));
}
