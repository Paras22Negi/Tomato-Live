-- One slot = one order a rider is carrying OR has been offered.
-- Reserving at offer time means a rider is never offered more than they can carry.
ALTER TABLE riders RENAME COLUMN active_orders TO slots_used;

CREATE TABLE offers (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id   uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  rider_id   uuid NOT NULL REFERENCES riders(id),
  status     text NOT NULL DEFAULT 'PENDING'
             CHECK (status IN ('PENDING', 'ACCEPTED', 'EXPIRED', 'DECLINED', 'CANCELLED')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL
);

-- The database itself guarantees: at most one live offer, and one winner, per order.
CREATE UNIQUE INDEX one_pending_offer_per_order ON offers (order_id) WHERE status = 'PENDING';
CREATE UNIQUE INDEX one_accepted_offer_per_order ON offers (order_id) WHERE status = 'ACCEPTED';
CREATE INDEX offers_by_order ON offers (order_id);
CREATE INDEX pending_offers_by_rider ON offers (rider_id) WHERE status = 'PENDING';
CREATE INDEX orders_waiting_for_rider ON orders (updated_at) WHERE status = 'READY' AND rider_id IS NULL;
