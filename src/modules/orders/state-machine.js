import { AppError } from '../../errors.js';

// Reads as: from PLACED you can go to ACCEPTED, and only a restaurant may do it.
// Anything not written here is illegal. Admins may make any legal move.
const transitions = {
  PLACED: { ACCEPTED: ['restaurant'], CANCELLED: ['customer', 'restaurant'] },
  // Cooking has started, so the customer can no longer cancel.
  ACCEPTED: { READY: ['restaurant'], CANCELLED: ['restaurant'] },
  READY: { PICKED_UP: ['rider'], CANCELLED: ['restaurant'] },
  // The food has left the restaurant: it can only be delivered.
  PICKED_UP: { DELIVERED: ['rider'] },
  DELIVERED: {},
  CANCELLED: {},
};

export const STATUSES = Object.keys(transitions);

export function assertTransition(order, next, role) {
  const allowedRoles = transitions[order.status][next];
  if (!allowedRoles) {
    throw new AppError(409, 'ILLEGAL_TRANSITION', `Cannot go from ${order.status} to ${next}`,
      { from: order.status, to: next, allowed: Object.keys(transitions[order.status]) });
  }
  if (role !== 'admin' && !allowedRoles.includes(role)) {
    throw new AppError(403, 'FORBIDDEN', `A ${role} cannot move an order to ${next}`);
  }
  if (next === 'ACCEPTED' && !order.paid_at) {
    throw new AppError(409, 'PAYMENT_REQUIRED', 'The order has not been paid yet');
  }
  if (next === 'PICKED_UP' && !order.rider_id) {
    throw new AppError(409, 'NO_RIDER', 'No rider is assigned yet');
  }
}
