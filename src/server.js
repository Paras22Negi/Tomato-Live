import { loadConfig } from './config.js';
import { createDb } from './db.js';
import { migrate } from './migrate.js';
import { buildApp } from './app.js';
import { createDemoAccounts } from './demo.js';
import { createServices } from './services.js';

const config = loadConfig();
const db = createDb(config.databaseUrl);
await migrate(db);
if (config.demoAccounts) await createDemoAccounts(db);

const services = createServices({ config, db, log: console });
const app = await buildApp({ config, services, logger: true });
await services.dispatcher.start();
await app.listen({ port: config.port, host: '0.0.0.0' });

// Hosts send SIGTERM before stopping us: finish current requests, then exit.
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, async () => {
    await app.close();
    await services.stop();
    await db.end();
    process.exit(0);
  });
}
