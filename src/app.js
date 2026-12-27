import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { registerErrorHandling } from './errors.js';
import { authRoutes } from './modules/auth/routes.js';
import { evalRoutes } from './modules/eval/routes.js';
import { dispatchRoutes } from './modules/dispatch/routes.js';
import { locationRoutes } from './modules/locations/routes.js';
import { orderRoutes } from './modules/orders/routes.js';
import { supportRoutes } from './modules/support/routes.js';
import { trackingRoutes } from './modules/tracking/routes.js';
import { paymentRoutes } from './modules/payments/routes.js';

// Builds the app without starting it, so tests can use it without a real port.
export async function buildApp({ config, services, logger = false }) {
  const { db, redis } = services;
  const app = Fastify({
    logger,
    disableRequestLogging: true, // two log lines per ping would be mostly noise
    // Be strict: "5" is not a number. Fastify would otherwise convert it quietly.
    ajv: { customOptions: { coerceTypes: false } },
  });

  registerErrorHandling(app);

  await app.register(jwt, {
    secret: config.jwtSecret,
    sign: { algorithm: 'HS256', expiresIn: '7d' },
    verify: { algorithms: ['HS256'] },
  });

  // Counted per user, in Redis. Runs after login checks, so we know who is asking.
  await app.register(rateLimit, {
    hook: 'preHandler',
    max: config.rateLimitPerMinute,
    timeWindow: '1 minute',
    keyGenerator: (request) => request.user?.sub ?? request.ip,
    redis,
    nameSpace: `${config.prefix}:rate:`,
    skipOnError: true, // if Redis is down, serve people instead of refusing them
  });

  // Swagger must be registered before the routes it documents.
  await app.register(swagger, {
    openapi: {
      info: { title: 'Tomato Live API', version: '0.1.0' },
      components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } } },
    },
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });

  app.get('/', { schema: { hide: true } }, async (request, reply) => reply.redirect('/docs'));

  // Does not touch the database, so an uptime pinger won't use up its free hours.
  app.get('/health', { config: { rateLimit: false }, schema: { tags: ['system'], summary: 'Is the process up?' } },
    async () => ({ status: 'ok' }));

  await app.register(authRoutes, { db });
  await app.register(orderRoutes, services);
  await app.register(locationRoutes, services);
  await app.register(dispatchRoutes, services);
  await app.register(trackingRoutes, services);
  await app.register(supportRoutes, services);
  await app.register(paymentRoutes, { ...services, webhookSecret: config.webhookSecret });
  if (config.evalHooksEnabled) await app.register(evalRoutes, { db });
  return app;
}
