import { AppError } from '../../errors.js';
import { withTransaction } from '../../db.js';
import { locationSchema } from '../../schemas.js';
import { hashPassword, verifyPassword } from './passwords.js';
import { requireRole, signToken } from './guards.js';

const email = { type: 'string', format: 'email', maxLength: 254 };
const password = { type: 'string', minLength: 8, maxLength: 128 };

const registerBody = {
  type: 'object',
  required: ['role', 'name', 'email', 'password'],
  properties: {
    // admin is deliberately missing: nobody can sign themselves up as one.
    role: { type: 'string', enum: ['customer', 'restaurant', 'rider'] },
    name: { type: 'string', minLength: 1, maxLength: 100 },
    email,
    password,
    capacity: { type: 'integer', minimum: 1, maximum: 10, default: 2, description: 'Riders only' },
    location: { ...locationSchema, description: 'Required for restaurants' },
  },
  if: { properties: { role: { const: 'restaurant' } } },
  then: { required: ['location'] },
};

export async function authRoutes(app, { db }) {
  // Compared against when the email is unknown, so both cases take equal time
  // and an attacker cannot discover which emails exist.
  const dummyHash = await hashPassword('no-such-user');

  app.post('/api/auth/register', {
    schema: { tags: ['auth'], summary: 'Create an account', body: registerBody },
  }, async (request, reply) => {
    const { role, name, capacity, location } = request.body;
    const passwordHash = await hashPassword(request.body.password);

    const user = await withTransaction(db, async (tx) => {
      const { rows } = await tx.query(
        `INSERT INTO users (role, name, email, password_hash) VALUES ($1, $2, $3, $4)
         ON CONFLICT (email) DO NOTHING RETURNING id, role, name`,
        [role, name, request.body.email.toLowerCase(), passwordHash],
      );
      if (!rows.length) throw new AppError(409, 'EMAIL_TAKEN', 'Email is already registered');
      if (role === 'rider') {
        await tx.query('INSERT INTO riders (id, capacity) VALUES ($1, $2)', [rows[0].id, capacity]);
      }
      if (role === 'restaurant') {
        await tx.query('INSERT INTO restaurants (id, lat, lng) VALUES ($1, $2, $3)',
          [rows[0].id, location.lat, location.lng]);
      }
      return rows[0];
    });
    return reply.code(201).send({ user, token: signToken(app, user) });
  });

  app.post('/api/auth/login', {
    schema: {
      tags: ['auth'],
      summary: 'Exchange email and password for a token',
      body: {
        type: 'object',
        required: ['email', 'password'],
        properties: { email, password: { type: 'string', maxLength: 128 } },
      },
    },
  }, async (request) => {
    const { rows } = await db.query(
      'SELECT id, role, name, password_hash FROM users WHERE email = $1',
      [request.body.email.toLowerCase()],
    );
    const ok = await verifyPassword(request.body.password, rows[0]?.password_hash ?? dummyHash);
    if (!rows.length || !ok) throw new AppError(401, 'BAD_CREDENTIALS', 'Wrong email or password');
    const { id, role, name } = rows[0];
    return { user: { id, role, name }, token: signToken(app, { id, role }) };
  });

  app.get('/api/auth/me', {
    onRequest: requireRole(),
    schema: { tags: ['auth'], summary: 'Who am I?', security: [{ bearer: [] }] },
  }, async (request) => ({ id: request.user.sub, role: request.user.role }));
}

export async function ensureAdmin(db, config) {
  if (!config.adminEmail || !config.adminPassword) return;
  await db.query(
    `INSERT INTO users (role, name, email, password_hash) VALUES ('admin', 'Admin', $1, $2)
     ON CONFLICT (email) DO NOTHING`,
    [config.adminEmail.toLowerCase(), await hashPassword(config.adminPassword)],
  );
}
