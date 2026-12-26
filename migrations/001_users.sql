-- One login table for every role. Role-specific data lives in its own table.
CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  role          text NOT NULL CHECK (role IN ('customer', 'restaurant', 'rider', 'admin')),
  name          text NOT NULL,
  email         text UNIQUE,
  password_hash text,            -- NULL for eval actors: they only ever use tokens
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE riders (
  id            uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  capacity      int NOT NULL CHECK (capacity > 0),
  active_orders int NOT NULL DEFAULT 0,
  -- Last line of defence: the database itself refuses to overload a rider,
  -- even if the application code has a bug.
  CONSTRAINT rider_within_capacity CHECK (active_orders BETWEEN 0 AND capacity)
);

CREATE TABLE restaurants (
  id  uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  lat double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng double precision NOT NULL CHECK (lng BETWEEN -180 AND 180)
);
