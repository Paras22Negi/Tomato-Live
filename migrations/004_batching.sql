-- True when the rider was chosen because they already collect a nearby order here.
ALTER TABLE offers ADD COLUMN batched boolean NOT NULL DEFAULT false;
CREATE INDEX active_orders_by_rider ON orders (rider_id) WHERE status IN ('READY', 'PICKED_UP');
CREATE INDEX orders_by_customer ON orders (customer_id, created_at DESC);
