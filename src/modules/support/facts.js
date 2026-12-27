import { etaSeconds } from '../tracking/eta.js';

// How long each stage may take, in minutes, and who is responsible if it takes longer.
const stages = {
  PLACED: { limit: 5, reason: 'RESTAURANT_SLOW_TO_ACCEPT', text: 'the restaurant is taking long to accept it' },
  ACCEPTED: { limit: 20, reason: 'KITCHEN_DELAY', text: 'the kitchen is taking longer than usual' },
  READY: { limit: 3, reason: 'NO_RIDER_AVAILABLE', text: 'we are having trouble finding a free rider nearby' },
  RIDER_ASSIGNED: { limit: 15, reason: 'RIDER_SLOW_TO_PICKUP', text: 'the rider is taking long to reach the restaurant' },
  PICKED_UP: { limit: 30, reason: 'DELIVERY_TRAVEL_DELAY', text: 'the trip to you is taking longer than usual' },
};
export const DELAY_REASONS = [...Object.values(stages).map((s) => s.reason), 'PAYMENT_PENDING', 'RIDER_OFFLINE'];

const statusText = {
  PLACED: 'waiting for the restaurant to accept it',
  ACCEPTED: 'being prepared by the restaurant',
  READY: 'ready at the restaurant',
  PICKED_UP: 'with the rider, on the way to you',
  DELIVERED: 'delivered',
  CANCELLED: 'cancelled',
};

// Finds the stage that went furthest over its limit.
// events: [{ status, at }] oldest first.
export function classifyDelay(order, events, riderOnline, now = Date.now()) {
  let worst = null;
  events.forEach((event, i) => {
    const stage = stages[event.status];
    if (!stage) return;
    const end = events[i + 1] ? new Date(events[i + 1].at).getTime() : now;
    const over = (end - new Date(event.at).getTime()) / 60_000 - stage.limit;
    if (over > 0 && (!worst || over > worst.over)) {
      worst = { over, reason: stage.reason, text: stage.text, current: i === events.length - 1 };
    }
  });
  if (!worst || order.status === 'CANCELLED') return { is_late: false, delay_reason: null, delay_detail: null, minutes_over: 0 };

  if (worst.current && worst.reason === 'RESTAURANT_SLOW_TO_ACCEPT' && !order.paid_at) {
    Object.assign(worst, { reason: 'PAYMENT_PENDING', text: 'we have not received the payment yet' });
  } else if (worst.current && order.rider_id && !riderOnline) {
    Object.assign(worst, { reason: 'RIDER_OFFLINE', text: "we have lost contact with the rider's phone" });
  }
  return {
    is_late: true, delay_reason: worst.reason, delay_detail: worst.text, minutes_over: Math.ceil(worst.over),
  };
}

// Everything support may say about an order. Nothing outside this object is known.
export function buildFacts(order, events, rider, now = Date.now()) {
  const eta = etaSeconds(order, rider.location, now);
  return {
    status: order.status,
    status_text: statusText[order.status],
    paid: order.paid_at !== null,
    rider_assigned: order.rider_id !== null,
    minutes_since_order: Math.floor((now - new Date(order.created_at).getTime()) / 60_000),
    eta_minutes: eta === null || order.status === 'DELIVERED' ? null : Math.max(1, Math.ceil(eta / 60)),
    ...classifyDelay(order, events, rider.online, now),
  };
}

// A correct answer without any AI. Used when AI is unavailable or fails the check below.
export function plainAnswer(facts) {
  const parts = [`Your order is ${facts.status_text}.`];
  if (facts.status === 'PLACED' && !facts.paid) parts.push('We have not received the payment yet.');
  if (facts.status === 'READY') {
    parts.push(facts.rider_assigned ? 'A rider is assigned and will collect it.' : 'We are finding a rider.');
  }
  if (facts.is_late) parts.push(`It is running late because ${facts.delay_detail}.`);
  else if (facts.eta_minutes) parts.push('It is not running late.');
  if (facts.eta_minutes) parts.push(`Estimated delivery is in about ${facts.eta_minutes} minutes.`);
  return parts.join(' ');
}

// Phrases that claim a status. If the AI claims one that is not the real one, reject it.
const claims = {
  ACCEPTED: /\bbeing (prepared|cooked|made)\b/i,
  PICKED_UP: /\b(been|was|already|has) (already )?(picked up|collected)\b|\bout for delivery\b|\bon (the|its|their) way to you\b/i,
  DELIVERED: /\b(been|was|is|already|got) (already |successfully |now )*delivered\b/i,
  CANCELLED: /\b(been|was|is|already|got) (already |now )*cancell?ed\b/i,
};

// "not running late", "hasn't been delivered": the opposite of a claim.
const DENIAL = /(?:\bnot|n['’]t)\s+(?:(?:yet|currently|actually|been|running|being)\s+)*(late|delayed|delivered|picked up|collected|cancell?ed)\b/gi;

export function isGrounded(answer, facts) {
  if (!answer || answer.length > 800) return false;
  // We can only check English, so refuse other alphabets.
  if (/[^\P{L}\p{Script=Latin}]/u.test(answer)) return false;
  // Check denials first, then remove them so they are not mistaken for claims.
  for (const [, word] of answer.matchAll(DENIAL)) {
    if (/late|delayed/i.test(word) && facts.is_late) return false;
    if (/delivered/i.test(word) && facts.status === 'DELIVERED') return false;
    if (/cancel/i.test(word) && facts.status === 'CANCELLED') return false;
  }
  const claimed = answer.replace(DENIAL, ' ');
  for (const [status, pattern] of Object.entries(claims)) {
    if (status !== facts.status && pattern.test(claimed)) return false;
  }
  for (const [code] of answer.matchAll(/\b(PLACED|ACCEPTED|READY|PICKED_UP|DELIVERED|CANCELLED)\b/g)) {
    if (code !== facts.status) return false;
  }
  if (!facts.is_late && /\b(is|running|been) (late|delayed)\b/i.test(claimed)) return false;
  // Every number must come from the facts, so an ETA cannot be made up.
  const known = new Set(JSON.stringify(facts).match(/\d+/g) ?? []);
  return (answer.match(/\d+/g) ?? []).every((n) => known.has(n));
}
