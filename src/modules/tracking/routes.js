import { requireRole } from '../auth/guards.js';
import { idParams } from '../../schemas.js';
import { getOrder } from '../orders/service.js';
import { trackingState } from './eta.js';

const HEARTBEAT_MS = 15_000;
const FINISHED = ['DELIVERED', 'CANCELLED'];

export async function trackingRoutes(app, { db, locations, hub }) {
  const open = new Set();
  // Streams never end by themselves, so close them when the server shuts down.
  app.addHook('preClose', async () => { for (const close of open) close(); });

  app.get('/api/orders/:id/track', {
    onRequest: requireRole(),
    schema: {
      tags: ['tracking'],
      summary: 'Live order status, rider position and ETA (Server-Sent Events)',
      description: 'Sends a `status` event immediately and on every change, and a `location` event '
        + 'for each rider ping. Every event has the same JSON: '
        + '`{order_id, status, rider: {id, lat, lng}, eta_seconds, eta_at, at}`. '
        + 'The stream ends after DELIVERED or CANCELLED.',
      security: [{ bearer: [] }],
      params: idParams,
    },
  }, async (request, reply) => {
    const { id } = request.params;
    let order = await getOrder(db, id, request.user); // 403/404 before the stream starts
    let stopOrder = () => {};
    let stopRider = () => {};
    let followedRider = null;
    let closed = false;

    // From here we write to the connection ourselves; Fastify steps aside.
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no', // tells proxies not to hold events back
    });

    const send = (event, rider) => {
      if (closed) return;
      if (res.writableLength > 1_000_000) return close(); // client stopped reading
      res.write(`event: ${event}\ndata: ${JSON.stringify(trackingState(order, rider))}\n\n`);
    };
    const heartbeat = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);
    function close() {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      stopOrder();
      stopRider();
      open.delete(close);
      res.end();
    }
    open.add(close);
    res.on('close', close);

    // Reads the true state from the database and sends it.
    const refresh = async () => {
      order = await getOrder(db, id, { role: 'admin' });
      if (order.rider_id && order.rider_id !== followedRider) {
        followedRider = order.rider_id;
        stopRider();
        stopRider = await hub.subscribe(`rider:${followedRider}`, (position) => send('location', position));
      }
      send('status', order.rider_id && (await locations.get(order.rider_id)).location);
      if (FINISHED.includes(order.status)) close();
      if (closed) { stopOrder(); stopRider(); } // the client left while we were waiting
    };
    // One refresh at a time, so updates always leave in order.
    let last = Promise.resolve();
    const queueRefresh = () => {
      last = last.then(() => !closed && refresh()).catch((err) => { request.log.error(err); close(); });
      return last;
    };

    try {
      // Subscribe BEFORE reading, so a change in between is not missed.
      stopOrder = await hub.subscribe(`order:${id}`, queueRefresh);
      await queueRefresh();
    } catch (err) {
      request.log.error(err);
      close();
    }
  });
}
