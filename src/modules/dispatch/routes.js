import { requireRole } from '../auth/guards.js';
import { requireSelf } from '../locations/routes.js';
import { idParams } from '../../schemas.js';
import { acceptOffer, declineOffer, listOffers } from './offers.js';

const security = [{ bearer: [] }];
const uuid = { type: 'string', format: 'uuid' };
const offerParams = { type: 'object', required: ['id', 'offerId'], properties: { id: uuid, offerId: uuid } };

export async function dispatchRoutes(app, { db, dispatcher, hub }) {
  const onRequest = [requireRole('rider'), requireSelf];

  app.get('/api/riders/:id/offers', {
    onRequest,
    schema: { tags: ['riders'], summary: 'Offers waiting for this rider', security, params: idParams },
  }, async (request) => ({ offers: await listOffers(db, request.params.id) }));

  app.post('/api/riders/:id/offers/:offerId/accept', {
    onRequest,
    schema: { tags: ['riders'], summary: 'Accept an offer within 30 seconds', security, params: offerParams },
  }, async (request) => {
    const result = await acceptOffer(db, request.params.id, request.params.offerId);
    await hub.publish(`order:${result.order_id}`, {}); // the customer sees their rider
    return result;
  });

  app.post('/api/riders/:id/offers/:offerId/decline', {
    onRequest,
    schema: { tags: ['riders'], summary: 'Decline an offer', security, params: offerParams },
  }, async (request) => {
    const result = await declineOffer(db, request.params.id, request.params.offerId);
    await dispatcher.enqueue(result.order_id); // ask the next rider immediately
    return result;
  });
}
