-- 0012_bvr_dish_offers.sql — Dish offers, phase 1 (BD-160, owner-approved 2026-12-21, Rule 9). Depends on 0001-0011.
-- NOT frozen canon. Additive only: 2 new tables, 3 columns (defaults keep every existing row as "no offer" and every
-- existing coupon as "all food"), 1 relaxed check, indexes, 1 grant. Nothing existing changes meaning.

-- B1 Dish price cuts the Admin makes: money off each plate of one dish (all portions) or one portion, online only.
--    Never deleted once used (old bills point at them): switched off. No use counter, so no lock (BD-160 h).
CREATE TABLE dish_offers (
  id               UUID PRIMARY KEY,
  menu_item_id     UUID NOT NULL REFERENCES menu_items(id),
  variant_id       UUID REFERENCES menu_item_variants(id),
  kind             TEXT NOT NULL CHECK (kind IN ('FLAT','PERCENT')),
  amount_paise     INTEGER CHECK (amount_paise IS NULL OR amount_paise > 0),
  percent_bps      INTEGER CHECK (percent_bps IS NULL OR percent_bps BETWEEN 100 AND 9000),
  max_plates       INTEGER CHECK (max_plates IS NULL OR max_plates BETWEEN 1 AND 99),
  starts_at        TIMESTAMPTZ NOT NULL,
  ends_at          TIMESTAMPTZ NOT NULL,
  enabled          BOOLEAN NOT NULL DEFAULT true,
  created_by       UUID REFERENCES staff_users(id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT dish_offers_window_check CHECK (ends_at > starts_at),
  CONSTRAINT dish_offers_kind_amount_check CHECK ((kind = 'FLAT' AND amount_paise IS NOT NULL AND percent_bps IS NULL)
                                                  OR (kind = 'PERCENT' AND percent_bps IS NOT NULL AND amount_paise IS NULL))
);
CREATE INDEX idx_dish_offers_item ON dish_offers (menu_item_id);
CREATE INDEX idx_dish_offers_variant ON dish_offers (variant_id);

-- B2 A code can be for chosen dishes only: money off each plate of them (BD-160 c). The list is replaced as a whole
--    when the Admin changes it, so app_runtime may DELETE here (0006 made DELETE explicit-only).
ALTER TABLE coupons ADD COLUMN applies_to TEXT NOT NULL DEFAULT 'ALL_FOOD' CHECK (applies_to IN ('ALL_FOOD','DISHES'));
CREATE TABLE coupon_dishes (
  id           UUID PRIMARY KEY,
  coupon_id    UUID NOT NULL REFERENCES coupons(id),
  menu_item_id UUID NOT NULL REFERENCES menu_items(id),
  variant_id   UUID REFERENCES menu_item_variants(id)
);
CREATE UNIQUE INDEX uq_coupon_dishes ON coupon_dishes (coupon_id, menu_item_id, COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid));
CREATE INDEX idx_coupon_dishes_item ON coupon_dishes (menu_item_id);
CREATE INDEX idx_coupon_dishes_variant ON coupon_dishes (variant_id);
GRANT DELETE ON coupon_dishes TO app_runtime;

-- B3 A ₹-off code for chosen dishes may carry a cap per order too (BD-160 c); the all-food ₹ code still may not.
ALTER TABLE coupons DROP CONSTRAINT coupons_check1;
ALTER TABLE coupons ADD CONSTRAINT coupons_kind_amount_check CHECK (
     (kind = 'FLAT' AND amount_paise IS NOT NULL AND percent_bps IS NULL AND (max_discount_paise IS NULL OR applies_to = 'DISHES'))
  OR (kind = 'PERCENT' AND percent_bps IS NOT NULL AND amount_paise IS NULL));

-- B4 The frozen price carries the dish offers apart from the coupon; the order copies it for the bill.
ALTER TABLE checkout_sessions ADD COLUMN offer_discount_paise INTEGER NOT NULL DEFAULT 0 CHECK (offer_discount_paise >= 0);
ALTER TABLE orders ADD COLUMN offer_discount_paise INTEGER NOT NULL DEFAULT 0 CHECK (offer_discount_paise >= 0);
