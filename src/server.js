import { loadConfig } from './config.js';
import { createDb } from './db.js';
import { migrate } from './migrate.js';
import { buildApp } from './app.js';
import { createRedis } from './redis.js';
import { createDispatcher } from './modules/dispatch/dispatcher.js';
import { createLocationStore } from './modules/locations/store.js';
import { ensureAdmin } from './modules/auth/routes.js';

const config = loadConfig();
const db = createDb(config.databaseUrl);
await migrate(db);
await ensureAdmin(db, config);

const redis = createRedis(config.redisUrl);
const locations = createLocationStore(redis, `${config.prefix}:riders`);
const dispatcher = createDispatcher({ db, redis, locations, config });
const app = await buildApp({ config, db, locations, dispatcher, logger: true });
await dispatcher.start();
await app.listen({ port: config.port, host: '0.0.0.0' });

// Hosts send SIGTERM before stopping us: finish current requests, then exit.
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, async () => {
    await app.close();
    await dispatcher.stop();
    redis.disconnect();
    await db.end();
    process.exit(0);
  });
}
