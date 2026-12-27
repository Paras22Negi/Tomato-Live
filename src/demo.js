import { hashPassword } from './modules/auth/passwords.js';
import { withTransaction } from './db.js';

// Public test logins, listed in the README. Only created when DEMO_ACCOUNTS=true.
export const DEMO_PASSWORD = 'tomato-demo-1';

export async function createDemoAccounts(db) {
  const { rowCount } = await db.query("SELECT 1 FROM users WHERE email = 'admin@tomato.demo'");
  if (rowCount) return;
  const hash = await hashPassword(DEMO_PASSWORD);
  await withTransaction(db, async (tx) => {
    const ids = {};
    for (const role of ['customer', 'restaurant', 'rider', 'admin']) {
      const { rows } = await tx.query(
        'INSERT INTO users (role, name, email, password_hash) VALUES ($1, $2, $3, $4) RETURNING id',
        [role, `Demo ${role}`, `${role}@tomato.demo`, hash]);
      ids[role] = rows[0].id;
    }
    await tx.query('INSERT INTO riders (id, capacity) VALUES ($1, 2)', [ids.rider]);
    await tx.query('INSERT INTO restaurants (id, lat, lng) VALUES ($1, 28.6139, 77.2090)', [ids.restaurant]);
  });
}
