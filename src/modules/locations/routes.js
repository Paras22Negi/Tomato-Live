import { AppError } from '../../errors.js';
import { idParams, locationSchema } from '../../schemas.js';
import { requireRole } from '../auth/guards.js';

const security = [{ bearer: [] }];

// A rider may only act as themselves.
export async function requireSelf(request) {
  if (request.user.role !== 'admin' && request.user.sub !== request.params.id) {
    throw new AppError(403, 'FORBIDDEN', 'You can only act as yourself');
  }
}

export async function locationRoutes(app, { db, locations, hub }) {
  app.post('/api/riders/:id/location', {
    onRequest: [requireRole('rider'), requireSelf],
    schema: {
      tags: ['riders'], summary: 'Location ping, sent about every 5 seconds',
      security, params: idParams, body: locationSchema,
    },
  }, async (request) => {
    // Redis only. Pings never touch Postgres.
    const { lat, lng } = request.body;
    await locations.save(request.params.id, { lat, lng });
    await hub.publish(`rider:${request.params.id}`, { lat, lng });
    return { ok: true };
  });

  app.get('/api/riders/:id', {
    onRequest: [requireRole('rider', 'admin'), requireSelf],
    schema: {
      tags: ['riders'], summary: 'Rider load, position and whether they are online',
      security, params: idParams,
    },
  }, async (request) => {
    const { rows: [rider] } = await db.query(
      'SELECT id, capacity, slots_used FROM riders WHERE id = $1', [request.params.id]);
    if (!rider) throw new AppError(404, 'RIDER_NOT_FOUND', 'Rider not found');
    return { ...rider, ...(await locations.get(rider.id)) };
  });
}
