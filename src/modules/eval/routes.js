import { withTransaction } from '../../db.js';
import { locationSchema } from '../../schemas.js';
import { signToken } from '../auth/guards.js';

const count = { type: 'integer', minimum: 0, maximum: 1000, default: 0 };

// Test hook required by the brief. Only registered when EVAL_HOOKS_ENABLED=true.
export async function evalRoutes(app, { db }) {
  app.post('/api/eval/actors', {
    schema: {
      tags: ['eval'],
      summary: 'Create test riders, restaurants and customers with tokens',
      body: {
        type: 'object',
        required: ['near'],
        properties: {
          riders: count,
          restaurants: count,
          customers: count,
          near: locationSchema,
          rider_capacity: { type: 'integer', minimum: 1, maximum: 10, default: 2 },
        },
      },
    },
  }, async (request) => {
    const { riders, restaurants, customers, near, rider_capacity: capacity } = request.body;

    return withTransaction(db, async (tx) => {
      // generate_series makes n rows in one query instead of n round trips.
      const createUsers = async (role, n) => (await tx.query(
        `INSERT INTO users (role, name)
         SELECT $1, 'eval ' || $1 || ' ' || i FROM generate_series(1, $2::int) AS i
         RETURNING id, role`,
        [role, n],
      )).rows;

      const riderUsers = await createUsers('rider', riders);
      const restaurantUsers = await createUsers('restaurant', restaurants);
      const customerUsers = await createUsers('customer', customers);

      await tx.query('INSERT INTO riders (id, capacity) SELECT unnest($1::uuid[]), $2',
        [riderUsers.map((u) => u.id), capacity]);
      await tx.query('INSERT INTO restaurants (id, lat, lng) SELECT unnest($1::uuid[]), $2, $3',
        [restaurantUsers.map((u) => u.id), near.lat, near.lng]);

      const withToken = (user) => ({ id: user.id, token: signToken(app, user) });
      return {
        riders: riderUsers.map((u) => ({ ...withToken(u), capacity })),
        restaurants: restaurantUsers.map(withToken),
        customers: customerUsers.map(withToken),
      };
    });
  });
}
