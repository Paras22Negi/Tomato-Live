import pg from 'pg';

// A pool keeps a few open connections and lends them out, because opening
// a new Postgres connection for every request is slow.
export function createDb(databaseUrl) {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 10 });
  // Without this listener, an idle connection dropping would crash the process.
  pool.on('error', (err) => console.error('postgres pool error:', err.message));
  return pool;
}

// Runs fn inside a transaction: everything in it is saved, or nothing is.
export async function withTransaction(pool, fn) {
  const client = await pool.connect();
  let failure;
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch((e) => { failure = e; });
    throw err;
  } finally {
    // Passing an error tells the pool to discard a broken connection.
    client.release(failure);
  }
}
