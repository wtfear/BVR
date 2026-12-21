-- 0011_bvr_coupons.sql — Coupon codes (BD-159, owner-approved 2026-12-21, Rule 9). Depends on 0001-0010.
-- NOT frozen canon. Additive only: 2 new tables, 4 columns (defaults keep every existing row as "no discount"),
-- 3 indexes, 1 grant. Nothing existing changes meaning.

-- A1 The codes the Admin makes. Stored upper case; never deleted once used (old bills point at them): switched off.
CREATE TABLE coupons (
  id                 UUID PRIMARY KEY,
  code               TEXT NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9]{4,16}$'),
  kind               TEXT NOT NULL CHECK (kind IN ('FLAT','PERCENT')),
  amount_paise       INTEGER CHECK (amount_paise IS NULL OR amount_paise > 0),
  percent_bps        INTEGER CHECK (percent_bps IS NULL OR percent_bps BETWEEN 100 AND 9000),
  max_discount_paise INTEGER CHECK (max_discount_paise IS NULL OR max_discount_paise > 0),
  min_subtotal_paise INTEGER NOT NULL DEFAULT 0 CHECK (min_subtotal_paise >= 0),
  starts_at          TIMESTAMPTZ NOT NULL,
  ends_at            TIMESTAMPTZ NOT NULL,
  total_limit        INTEGER CHECK (total_limit IS NULL OR total_limit > 0),
  per_phone_limit    INTEGER NOT NULL DEFAULT 1 CHECK (per_phone_limit > 0),
  first_order_only   BOOLEAN NOT NULL DEFAULT false,
  enabled            BOOLEAN NOT NULL DEFAULT true,
  created_by         UUID REFERENCES staff_users(id),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  CHECK ((kind = 'FLAT' AND amount_paise IS NOT NULL AND percent_bps IS NULL AND max_discount_paise IS NULL)
      OR (kind = 'PERCENT' AND percent_bps IS NOT NULL AND amount_paise IS NULL))
);

-- A2 One use per checkout session, reserved when online payment is chosen (the coupon row is locked, rank 2c).
--    Whether it still counts is worked out from the session and its order (BD-159 f), so a cancel or full refund
--    gives the use back without a write. customer_id, not the phone: erasure (DPDP) needs nothing more here.
CREATE TABLE coupon_redemptions (
  id                  UUID PRIMARY KEY,
  coupon_id           UUID NOT NULL REFERENCES coupons(id),
  checkout_session_id UUID NOT NULL UNIQUE REFERENCES checkout_sessions(id),
  customer_id         UUID NOT NULL REFERENCES customers(id),
  discount_paise      INTEGER NOT NULL CHECK (discount_paise > 0),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_coupon_redemptions_coupon ON coupon_redemptions (coupon_id, customer_id);

-- A3 The frozen price carries the discount; the order copies it with the code as printed on the bill.
ALTER TABLE checkout_sessions
  ADD COLUMN coupon_id      UUID REFERENCES coupons(id),
  ADD COLUMN discount_paise INTEGER NOT NULL DEFAULT 0 CHECK (discount_paise >= 0);
ALTER TABLE orders
  ADD COLUMN discount_paise INTEGER NOT NULL DEFAULT 0 CHECK (discount_paise >= 0),
  ADD COLUMN coupon_code    TEXT CHECK (coupon_code IS NULL OR coupon_code ~ '^[A-Z0-9]{4,16}$');
CREATE INDEX idx_orders_coupon_code ON orders (coupon_code) WHERE coupon_code IS NOT NULL;

-- A4 Choosing to pay again without the code removes the session's reservation. SELECT/INSERT/UPDATE come from the
--    bootstrap's default privileges (OPS:L69-L73); 0006 made DELETE explicit-only. Coupons are never deleted.
GRANT DELETE ON coupon_redemptions TO app_runtime;
