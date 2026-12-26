import { AppError } from '../../errors.js';

export const signToken = (app, user) => app.jwt.sign({ sub: user.id, role: user.role });

// Use as a route's onRequest hook: requireRole('rider', 'admin').
// 401 = we don't know who you are. 403 = we know, but you may not do this.
export function requireRole(...roles) {
  return async (request) => {
    try {
      await request.jwtVerify();
    } catch {
      throw new AppError(401, 'UNAUTHORIZED', 'Missing or invalid token');
    }
    if (roles.length && !roles.includes(request.user.role)) {
      throw new AppError(403, 'FORBIDDEN', `Requires role: ${roles.join(' or ')}`);
    }
  };
}
