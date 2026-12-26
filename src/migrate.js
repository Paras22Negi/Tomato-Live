import { readdir, readFile } from 'node:fs/promises';
import { withTransaction } from './db.js';

const dir = new URL('../migrations/', import.meta.url);

// Applies each migrations/*.sql file once, in filename order.
export async function migrate(pool) {
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  await withTransaction(pool, async (tx) => {
    // Only one process may migrate at a time; the others wait here.
    await tx.query('SELECT pg_advisory_xact_lock(727274)');
    await tx.query('CREATE TABLE IF NOT EXISTS migrations (name text PRIMARY KEY)');
    const { rows } = await tx.query('SELECT name FROM migrations');
    const done = new Set(rows.map((r) => r.name));
    for (const file of files) {
      if (done.has(file)) continue;
      await tx.query(await readFile(new URL(file, dir), 'utf8'));
      await tx.query('INSERT INTO migrations (name) VALUES ($1)', [file]);
    }
  });
}
