import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { registerErrorHandling } from './errors.js';
import { authRoutes } from './modules/auth/routes.js';
import { evalRoutes } from './modules/eval/routes.js';
import { dispatchRoutes } from './modules/dispatch/routes.js';
import { locationRoutes } from './modules/locations/routes.js';
import { orderRoutes } from './modules/orders/routes.js';
import { paymentRoutes } from './modules/payments/routes.js';

// Builds the app without starting it, so tests can use it without a real port.
export async function buildApp({ config, db, locations, dispatcher, logger = false }) {
  const app = Fastify({
    logger,
    // Be strict: "5" is not a number. Fastify would otherwise convert it quietly.
    ajv: { customOptions: { coerceTypes: false } },
  });

  registerErrorHandling(app);

  await app.register(jwt, {
    secret: config.jwtSecret,
    sign: { algorithm: 'HS256', expiresIn: '7d' },
    verify: { algorithms: ['HS256'] },
  });

  // Swagger must be registered before the routes it documents.
  await app.register(swagger, {
    openapi: {
      info: { title: 'Tomato Live API', version: '0.1.0' },
      components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } } },
    },
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });

  // Does not touch the database, so an uptime pinger won't use up its free hours.
  app.get('/health', { schema: { tags: ['system'], summary: 'Is the process up?' } },
    async () => ({ status: 'ok' }));

  await app.register(authRoutes, { db });
  await app.register(orderRoutes, { db, dispatcher });
  await app.register(locationRoutes, { db, locations });
  await app.register(dispatchRoutes, { db, dispatcher });
  await app.register(paymentRoutes, { db, webhookSecret: config.webhookSecret });
  if (config.evalHooksEnabled) await app.register(evalRoutes, { db });
  return app;
}
