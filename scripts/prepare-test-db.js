// Tests use their own database so they never touch development data.
import { createDb } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { testDatabaseUrl } from '../test/helpers.js';

const admin = createDb(process.env.DATABASE_URL);
const { rowCount } = await admin.query("SELECT 1 FROM pg_database WHERE datname = 'tomato_test'");
if (!rowCount) await admin.query('CREATE DATABASE tomato_test');
await admin.end();

const db = createDb(testDatabaseUrl());
await migrate(db);
await db.end();
