-- 0003_prd_deltas.sql — Additive Round 2 PRD & Localization Deltas on PostgreSQL 16
-- Depends strictly on 0001_init_v2.sql (25 tables) + 0002_stage4b_deltas.sql (3 tables + RT indexes).
-- Verified: menu_items.diet_type already enforces CHECK (diet_type IN ('VEG','NON_VEG','EGG')) in 0001_init_v2.sql.

-- 1. Menu Categories: Telugu name + soft-delete archive
ALTER TABLE menu_categories
  ADD COLUMN name_te     TEXT,
  ADD COLUMN archived_at TIMESTAMPTZ;

-- 2. Menu Items: Telugu localization, sort order, prep time, allergens, packaging fee, soft-delete
ALTER TABLE menu_items
  ADD COLUMN name_te             TEXT,
  ADD COLUMN description_te      TEXT,
  ADD COLUMN sort_order          INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN prep_time_min       SMALLINT NOT NULL DEFAULT 15 CHECK (prep_time_min > 0),
  ADD COLUMN allergens           TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN packaging_fee_paise INTEGER NOT NULL DEFAULT 0 CHECK (packaging_fee_paise >= 0),
  ADD COLUMN archived_at         TIMESTAMPTZ;

-- 3. Menu Portion Variants (Universal Variant Invariant: >= 1 variant per menu_item)
CREATE TABLE menu_item_variants (
  id           UUID PRIMARY KEY,
  menu_item_id UUID NOT NULL REFERENCES menu_items(id),
  label        TEXT NOT NULL,
  label_te     TEXT,
  price_paise  INTEGER NOT NULL CHECK (price_paise > 0),
  is_default   BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order   INTEGER NOT NULL DEFAULT 0,
  is_available BOOLEAN NOT NULL DEFAULT TRUE,
  archived_at  TIMESTAMPTZ,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_variants_item ON menu_item_variants (menu_item_id, sort_order)
  WHERE archived_at IS NULL;
CREATE UNIQUE INDEX uq_one_default_variant_per_item ON menu_item_variants (menu_item_id)
  WHERE is_default = TRUE AND archived_at IS NULL;

-- 4. Delivery Zones: Per-zone delivery fee (default Rs.25), MOV (Rs.149), free cutoff (Rs.399), ETA
ALTER TABLE delivery_zones
  ADD COLUMN delivery_fee_paise        INTEGER NOT NULL DEFAULT 2500 CHECK (delivery_fee_paise >= 0),
  ADD COLUMN min_order_value_paise     INTEGER NOT NULL DEFAULT 14900 CHECK (min_order_value_paise >= 0),
  ADD COLUMN free_delivery_above_paise INTEGER DEFAULT 39900 CHECK (free_delivery_above_paise IS NULL OR free_delivery_above_paise >= 0),
  ADD COLUMN est_delivery_min          SMALLINT NOT NULL DEFAULT 20 CHECK (est_delivery_min > 0);

-- 5. Checkout Sessions: Itemized pricing breakdown + sanitized cooking instructions
ALTER TABLE checkout_sessions
  ADD COLUMN subtotal_paise       INTEGER CHECK (subtotal_paise IS NULL OR subtotal_paise > 0),
  ADD COLUMN packaging_fee_paise  INTEGER NOT NULL DEFAULT 0 CHECK (packaging_fee_paise >= 0),
  ADD COLUMN delivery_fee_paise   INTEGER NOT NULL DEFAULT 0 CHECK (delivery_fee_paise >= 0),
  ADD COLUMN gst_paise            INTEGER NOT NULL DEFAULT 0 CHECK (gst_paise >= 0),
  ADD COLUMN round_off_paise      INTEGER NOT NULL DEFAULT 0 CHECK (round_off_paise BETWEEN -50 AND 50),
  ADD COLUMN special_instructions TEXT CHECK (special_instructions IS NULL OR char_length(special_instructions) <= 150);

-- 6. Orders: Frozen tax/fee breakdown, delivered_at (for 7d rating window), rating metadata, ETA
ALTER TABLE orders
  ADD COLUMN subtotal_paise       INTEGER NOT NULL DEFAULT 0 CHECK (subtotal_paise >= 0),
  ADD COLUMN packaging_fee_paise  INTEGER NOT NULL DEFAULT 0 CHECK (packaging_fee_paise >= 0),
  ADD COLUMN delivery_fee_paise   INTEGER NOT NULL DEFAULT 0 CHECK (delivery_fee_paise >= 0),
  ADD COLUMN taxable_value_paise  INTEGER NOT NULL DEFAULT 0 CHECK (taxable_value_paise >= 0),
  ADD COLUMN cgst_paise           INTEGER NOT NULL DEFAULT 0 CHECK (cgst_paise >= 0),
  ADD COLUMN sgst_paise           INTEGER NOT NULL DEFAULT 0 CHECK (sgst_paise >= 0),
  ADD COLUMN round_off_paise      INTEGER NOT NULL DEFAULT 0 CHECK (round_off_paise BETWEEN -50 AND 50),
  ADD COLUMN gst_mode             TEXT NOT NULL DEFAULT 'INCLUSIVE' CHECK (gst_mode IN ('INCLUSIVE','EXCLUSIVE','COMPOSITION','UNREGISTERED')),
  ADD COLUMN special_instructions TEXT CHECK (special_instructions IS NULL OR char_length(special_instructions) <= 150),
  ADD COLUMN estimated_delivery_min SMALLINT CHECK (estimated_delivery_min IS NULL OR estimated_delivery_min > 0),
  ADD COLUMN delivered_at         TIMESTAMPTZ,
  ADD COLUMN rated_at             TIMESTAMPTZ,
  ADD COLUMN rating_tags          TEXT[] NOT NULL DEFAULT '{}';

ALTER TABLE orders
  ADD CONSTRAINT chk_orders_tax_reconciliation
  CHECK (subtotal_paise = 0 OR (taxable_value_paise + cgst_paise + sgst_paise + round_off_paise = total_paise));

CREATE INDEX idx_orders_open_cod_phone ON orders (customer_phone_e164)
  WHERE payment_mode = 'COD'
    AND status NOT IN ('DELIVERED','COUNTER_REJECTED','CANCELLED_BY_COUNTER','DELIVERY_FAILED');

-- 7. Staff Users: Rider On-Duty toggle + PIN rotation timestamp
ALTER TABLE staff_users
  ADD COLUMN is_on_duty      BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN duty_updated_at TIMESTAMPTZ,
  ADD COLUMN pin_changed_at  TIMESTAMPTZ;

CREATE INDEX idx_staff_active_riders ON staff_users (role, is_on_duty)
  WHERE role = 'DELIVERY_BOY' AND is_active = TRUE;

-- 8. End-of-Shift Rider Batch Cash Tally & Short-Cash Discrepancy Ledger
CREATE TABLE rider_shift_settlements (
  id                     UUID PRIMARY KEY,
  rider_id               UUID NOT NULL REFERENCES staff_users(id),
  counter_staff_id       UUID NOT NULL REFERENCES staff_users(id),
  expected_paise         INTEGER NOT NULL CHECK (expected_paise >= 0),
  actual_collected_paise INTEGER NOT NULL CHECK (actual_collected_paise >= 0),
  discrepancy_paise      INTEGER GENERATED ALWAYS AS (actual_collected_paise - expected_paise) STORED,
  discrepancy_note       TEXT,
  settled_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (actual_collected_paise = expected_paise OR (discrepancy_note IS NOT NULL AND char_length(trim(discrepancy_note)) >= 5))
);
CREATE INDEX idx_shift_settlements_rider ON rider_shift_settlements (rider_id, settled_at DESC);

ALTER TABLE cash_handover_ledger
  ADD COLUMN shift_settlement_id UUID REFERENCES rider_shift_settlements(id);

CREATE INDEX idx_cash_handover_pending_rider ON cash_handover_ledger (rider_id)
  WHERE status = 'PENDING_HANDOVER' AND shift_settlement_id IS NULL;

-- 9. Customers: DPDP Act 2023 / Rules 2025 Consent Audit & Erasure Timestamp
ALTER TABLE customers
  ADD COLUMN dpdp_consent_at      TIMESTAMPTZ,
  ADD COLUMN dpdp_consent_version TEXT,
  ADD COLUMN anonymized_at        TIMESTAMPTZ;
