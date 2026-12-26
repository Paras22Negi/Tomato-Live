CREATE TABLE orders (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id     uuid NOT NULL REFERENCES users(id),
  restaurant_id   uuid NOT NULL REFERENCES restaurants(id),
  rider_id        uuid REFERENCES riders(id),
  status          text NOT NULL DEFAULT 'PLACED'
                  CHECK (status IN ('PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED')),
  items           jsonb NOT NULL,
  total_paise     int NOT NULL CHECK (total_paise > 0),  -- whole paise: decimals lose money
  drop_lat        double precision NOT NULL,
  drop_lng        double precision NOT NULL,
  paid_at         timestamptz,
  idempotency_key text NOT NULL,
  request_hash    text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  -- The same customer can never create two orders with one key.
  UNIQUE (customer_id, idempotency_key)
);

-- History of every status change, used later to explain delays.
CREATE TABLE order_events (
  id       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status   text NOT NULL,
  actor_id uuid,
  at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX order_events_by_order ON order_events (order_id, id);

-- The provider's event id is the primary key, so each event counts once.
CREATE TABLE payment_events (
  id           text PRIMARY KEY,
  order_id     uuid NOT NULL REFERENCES orders(id),
  amount_paise int NOT NULL,
  received_at  timestamptz NOT NULL DEFAULT now()
);
