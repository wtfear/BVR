-- PostgreSQL 16 (AWS RDS Mumbai) Production DDL — Topologically Ordered (Zero Forward FKs)
-- NOTE: Native uuidv7() is PostgreSQL 18+ only. On AWS RDS PostgreSQL 16, all UUIDv7 primary keys
-- are generated in Fastify/Node application code (using the 'uuidv7' npm package) before INSERT.

-- 1. Staff Users & Role Management
CREATE TABLE staff_users (
  id            UUID PRIMARY KEY,
  name          TEXT NOT NULL,
  phone_e164    TEXT UNIQUE NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('COUNTER','KOT','DELIVERY_BOY','ADMIN')),
  pin_hash      TEXT NOT NULL,
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  token_version INTEGER NOT NULL DEFAULT 1,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. Customers & Repeat-Order COD Eligibility
CREATE TABLE customers (
  id                     UUID PRIMARY KEY,
  phone_e164             TEXT UNIQUE NOT NULL,
  name                   TEXT,
  delivered_orders_count INTEGER NOT NULL DEFAULT 0,
  is_blocked             BOOLEAN NOT NULL DEFAULT FALSE,
  saved_addresses_json   JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_customers_phone ON customers (phone_e164);

CREATE TABLE customer_sessions (
  id          UUID PRIMARY KEY,
  customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  phone_e164  TEXT NOT NULL,
  token_hash  TEXT UNIQUE NOT NULL,
  expires_at  TIMESTAMPTZ NOT NULL,
  revoked_at  TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE cod_verification_otps (
  id          UUID PRIMARY KEY,
  phone_e164  TEXT NOT NULL,
  otp_hash    TEXT NOT NULL,
  otp_salt    TEXT NOT NULL,
  attempts    SMALLINT NOT NULL DEFAULT 0,
  expires_at  TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_cod_otps_phone ON cod_verification_otps (phone_e164, created_at DESC);

-- 3. Menu Categories, Items & Delivery Zones (Admin CRUD + Counter/KOT On/Off)
CREATE TABLE menu_categories (
  id           UUID PRIMARY KEY,
  name         TEXT UNIQUE NOT NULL,
  sort_order   INTEGER NOT NULL DEFAULT 0,
  is_available BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE menu_items (
  id           UUID PRIMARY KEY,
  category_id  UUID NOT NULL REFERENCES menu_categories(id),
  name         TEXT NOT NULL,
  description  TEXT,
  price_paise  INTEGER NOT NULL CHECK (price_paise > 0),
  diet_type    TEXT NOT NULL CHECK (diet_type IN ('VEG','NON_VEG','EGG')),
  image_url    TEXT,
  is_available BOOLEAN NOT NULL DEFAULT TRUE,
  menu_version INTEGER NOT NULL DEFAULT 1,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE delivery_zones (
  id                  UUID PRIMARY KEY,
  name                TEXT NOT NULL,
  zone_type           TEXT NOT NULL CHECK (zone_type IN ('POLYGON','RADIUS','LOCALITY_LIST')),
  geojson             JSONB NOT NULL,
  allow_manual_verify BOOLEAN NOT NULL DEFAULT FALSE,
  is_active           BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by          UUID REFERENCES staff_users(id),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 4. Store Availability & Schedules (Sub-Machine #8 — D-11)
CREATE TABLE store_schedules (
  id                    UUID PRIMARY KEY,
  day_of_week           SMALLINT NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  open_time_ist         TIME NOT NULL,
  close_time_ist        TIME NOT NULL,
  crosses_midnight      BOOLEAN GENERATED ALWAYS AS (close_time_ist <= open_time_ist) STORED,
  last_order_cutoff_min SMALLINT NOT NULL DEFAULT 15 CHECK (last_order_cutoff_min >= 0),
  is_active             BOOLEAN NOT NULL DEFAULT TRUE,
  CHECK (open_time_ist <> close_time_ist),
  CHECK (
    last_order_cutoff_min < CASE
      WHEN close_time_ist > open_time_ist
        THEN EXTRACT(EPOCH FROM (close_time_ist - open_time_ist)) / 60
      ELSE 1440 - EXTRACT(EPOCH FROM (open_time_ist - close_time_ist)) / 60
    END
  )
);

CREATE TABLE store_date_overrides (
  override_date_ist  DATE PRIMARY KEY,
  is_closed          BOOLEAN NOT NULL DEFAULT FALSE,
  custom_shifts_json JSONB,
  reason             TEXT NOT NULL,
  updated_by         UUID REFERENCES staff_users(id),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE store_manual_overrides (
  id         UUID PRIMARY KEY,
  mode       TEXT NOT NULL CHECK (mode IN ('FORCE_CLOSED','FORCE_OPEN')),
  reason     TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  cleared_at TIMESTAMPTZ,
  created_by UUID NOT NULL REFERENCES staff_users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_store_manual_active ON store_manual_overrides (expires_at) WHERE cleared_at IS NULL;

CREATE TABLE store_settings (
  key        TEXT PRIMARY KEY,
  value_json JSONB NOT NULL,
  updated_by UUID REFERENCES staff_users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 5. Checkout Sessions (Sub-Machine #1)
CREATE TABLE checkout_sessions (
  id                  UUID PRIMARY KEY,
  customer_phone_e164 TEXT,
  status              TEXT NOT NULL CHECK (status IN ('MENU','CART','DETAILS','ADDRESS_CHECK','PAYMENT_METHOD','COD_OTP_PENDING','AWAITING_PAYMENT','LOCKED','ABANDONED')),
  menu_version        INTEGER NOT NULL,
  zone_id             UUID REFERENCES delivery_zones(id),
  cart_snapshot_json  JSONB NOT NULL DEFAULT '[]'::jsonb,
  delivery_addr_json  JSONB,
  total_paise         INTEGER CHECK (total_paise IS NULL OR total_paise > 0),
  expires_at          TIMESTAMPTZ NOT NULL,
  version             INTEGER NOT NULL DEFAULT 1,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 6. Master Orders Table (Sub-Machine #3 — UUIDv7 PK + Sequential Display Code)
CREATE TABLE orders (
  id                    UUID PRIMARY KEY,
  display_code          TEXT UNIQUE NOT NULL,
  area_tag              TEXT NOT NULL,
  checkout_session_id   UUID UNIQUE NOT NULL REFERENCES checkout_sessions(id),
  status_token          TEXT UNIQUE NOT NULL,
  customer_id           UUID NOT NULL REFERENCES customers(id),
  customer_name         TEXT NOT NULL,
  customer_phone_e164   TEXT NOT NULL,
  delivery_address_json JSONB NOT NULL,
  items_snapshot_json   JSONB NOT NULL,
  total_paise           INTEGER NOT NULL CHECK (total_paise > 0),
  payment_mode          TEXT NOT NULL CHECK (payment_mode IN ('PREPAID','COD')),
  status                TEXT NOT NULL CHECK (status IN ('ORDER_PLACED','EXCEPTION_REVIEW','KOT_SENT','KOT_REJECT_REQUESTED','KOT_ACCEPTED','KOT_PREPARING','KOT_PACKED','DISPATCHED','DELIVERED','COUNTER_REJECTED','CANCELLED_BY_COUNTER','DELIVERY_FAILED')),
  exception_reasons     TEXT[] NOT NULL DEFAULT '{}' CHECK (exception_reasons <@ ARRAY['STOCK_CONFLICT','STORE_CLOSED']::TEXT[]),
  kot_emergency_flagged BOOLEAN NOT NULL DEFAULT FALSE,
  kds_cancel_acked_at   TIMESTAMPTZ,
  failure_fault_class   TEXT CHECK (failure_fault_class IN ('RESTAURANT_OR_RIDER_FAULT','CUSTOMER_FAULT')),
  refund_eligibility    TEXT CHECK (refund_eligibility IN ('NOT_APPLICABLE','AUTO_DUE','ADMIN_DISCRETION')),
  rating_score          SMALLINT CHECK (rating_score BETWEEN 1 AND 5),
  rating_note           TEXT,
  version               INTEGER NOT NULL DEFAULT 1,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (status <> 'EXCEPTION_REVIEW' OR cardinality(exception_reasons) > 0)
);
CREATE INDEX idx_orders_active ON orders (status, created_at)
  WHERE status NOT IN ('DELIVERED','COUNTER_REJECTED','CANCELLED_BY_COUNTER','DELIVERY_FAILED');

-- Order-Scoped Cookie Sessions (First-Time Prepaid PIN Recovery — Micro-Fix #3)
CREATE TABLE order_view_sessions (
  id                  UUID PRIMARY KEY,
  token_hash          TEXT UNIQUE NOT NULL,
  checkout_session_id UUID NOT NULL REFERENCES checkout_sessions(id),
  order_id            UUID NULL REFERENCES orders(id),
  expires_at          TIMESTAMPTZ NOT NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 7. Payment Attempts (Sub-Machine #2 — Checkout Prepaid + Doorstep COD-UPI)
CREATE TABLE payment_attempts (
  id                  UUID PRIMARY KEY,
  purpose             TEXT NOT NULL CHECK (purpose IN ('CHECKOUT_PREPAID','DOORSTEP_COD_UPI')),
  checkout_session_id UUID REFERENCES checkout_sessions(id),
  order_id            UUID REFERENCES orders(id),
  gateway_order_id    TEXT UNIQUE NOT NULL,
  cf_order_id         TEXT,
  cf_payment_id       TEXT UNIQUE,
  utr                 TEXT,
  payment_rail        TEXT CHECK (payment_rail IN ('UPI','CARD','NETBANKING','WALLET')),
  amount_paise        INTEGER NOT NULL CHECK (amount_paise > 0),
  status              TEXT NOT NULL CHECK (status IN ('INITIATED','PENDING','TERMINATION_PENDING','CAPTURED','FAILED','USER_DROPPED','TERMINATED','EXPIRED','LATE_CAPTURED')),
  failure_reason      TEXT,
  expires_at          TIMESTAMPTZ NOT NULL,
  version             INTEGER NOT NULL DEFAULT 1,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_one_captured_checkout ON payment_attempts (checkout_session_id)
  WHERE purpose = 'CHECKOUT_PREPAID' AND status = 'CAPTURED';
CREATE UNIQUE INDEX uq_one_captured_doorstep ON payment_attempts (order_id)
  WHERE purpose = 'DOORSTEP_COD_UPI' AND status = 'CAPTURED';

-- 8. Delivery Assignments & Per-Assignment OTPs (Sub-Machine #4)
CREATE TABLE delivery_assignments (
  id                   UUID PRIMARY KEY,
  order_id             UUID NOT NULL REFERENCES orders(id),
  rider_id             UUID NOT NULL REFERENCES staff_users(id),
  status               TEXT NOT NULL CHECK (status IN ('ASSIGNED','AWAITING_COD_SETTLEMENT','AWAITING_OTP','OTP_LOCKED','FAILURE_REQUESTED','COMPLETED','COMPLETED_OVERRIDE','REVOKED','FAILED')),
  otp_hash             TEXT NOT NULL,
  otp_salt             TEXT NOT NULL,
  otp_attempts         SMALLINT NOT NULL DEFAULT 0,
  otp_resend_count     SMALLINT NOT NULL DEFAULT 0,
  otp_expires_at       TIMESTAMPTZ NOT NULL,
  custody_confirmed_by UUID REFERENCES staff_users(id),
  override_reason      TEXT,
  verified_at          TIMESTAMPTZ,
  version              INTEGER NOT NULL DEFAULT 1,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_active_assignment_per_order ON delivery_assignments (order_id)
  WHERE status IN ('ASSIGNED','AWAITING_COD_SETTLEMENT','AWAITING_OTP','OTP_LOCKED','FAILURE_REQUESTED');
CREATE INDEX idx_assignments_rider ON delivery_assignments (rider_id, status);

-- 9. Doorstep COD Settlement & Cash Handover Ledger (Sub-Machine #5)
CREATE TABLE cod_settlements (
  order_id           UUID PRIMARY KEY REFERENCES orders(id),
  expected_paise     INTEGER NOT NULL CHECK (expected_paise > 0),
  status             TEXT NOT NULL CHECK (status IN ('UNCOLLECTED','UPI_QR_PENDING','CASH_COLLECTED','UPI_CONFIRMED','HANDED_OVER_TO_COUNTER','SETTLED_VIA_PG','VOIDED_ON_FAILURE')),
  payment_attempt_id UUID REFERENCES payment_attempts(id),
  version            INTEGER NOT NULL DEFAULT 1,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE cash_handover_ledger (
  id              UUID PRIMARY KEY,
  rider_id        UUID NOT NULL REFERENCES staff_users(id),
  order_id        UUID NOT NULL REFERENCES orders(id),
  assignment_id   UUID NOT NULL REFERENCES delivery_assignments(id),
  amount_paise    INTEGER NOT NULL CHECK (amount_paise > 0),
  status          TEXT NOT NULL CHECK (status IN ('PENDING_HANDOVER','ACKNOWLEDGED','DISPUTED')),
  acknowledged_by UUID REFERENCES staff_users(id),
  acknowledged_at TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 10. Refund Ledger (Sub-Machine #6 — Cashfree Create Refund API + Webhook)
CREATE TABLE refund_ledger (
  id                 UUID PRIMARY KEY,
  payment_attempt_id UUID NOT NULL REFERENCES payment_attempts(id),
  order_id           UUID NULL REFERENCES orders(id),
  refund_id          TEXT UNIQUE NOT NULL,
  cf_refund_id       TEXT UNIQUE,
  refund_arn         TEXT,
  amount_paise       INTEGER NOT NULL CHECK (amount_paise > 0),
  refund_speed       TEXT NOT NULL DEFAULT 'STANDARD' CHECK (refund_speed IN ('STANDARD','INSTANT')),
  reason             TEXT NOT NULL,
  failure_reason     TEXT,
  status             TEXT NOT NULL CHECK (status IN ('REFUND_DUE','REFUND_INITIATED','REFUND_CONFIRMED','REFUND_FAILED','MANUAL_DASHBOARD_CONFIRMED')),
  initiated_by       UUID REFERENCES staff_users(id),
  initiated_at       TIMESTAMPTZ,
  confirmed_at       TIMESTAMPTZ,
  version            INTEGER NOT NULL DEFAULT 1,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_refund_open ON refund_ledger (status) WHERE status IN ('REFUND_DUE','REFUND_FAILED');

-- 11. Append-Only Audit Ledger, Outbox, Idempotency & Webhooks (Sub-Machine #7)
CREATE TABLE order_state_events (
  event_seq     BIGSERIAL PRIMARY KEY,
  aggregate     TEXT NOT NULL,
  aggregate_id  UUID NOT NULL,
  order_id      UUID NULL REFERENCES orders(id),
  from_status   TEXT,
  to_status     TEXT NOT NULL,
  actor_role    TEXT NOT NULL,
  actor_id      UUID,
  reason        TEXT,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_events_order ON order_state_events (order_id, event_seq);

CREATE TABLE print_jobs (
  id             UUID PRIMARY KEY,
  order_id       UUID NOT NULL REFERENCES orders(id),
  job_type       TEXT NOT NULL CHECK (job_type IN ('ORDER_BILL','REPRINT')),
  payload_escpos TEXT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('PENDING','CLAIMED','PRINTED','FAILED','STALE_SKIPPED')),
  attempts       SMALLINT NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  printed_at     TIMESTAMPTZ
);
CREATE UNIQUE INDEX uq_print_order_bill ON print_jobs (order_id) WHERE job_type = 'ORDER_BILL';

CREATE TABLE notification_outbox (
  id                 UUID PRIMARY KEY,
  dedup_key          TEXT UNIQUE NOT NULL,
  order_id           UUID NULL REFERENCES orders(id),
  assignment_id      UUID NULL REFERENCES delivery_assignments(id),
  recipient_phone    TEXT NOT NULL,
  template_name      TEXT NOT NULL,
  template_vars_json JSONB NOT NULL,
  status             TEXT NOT NULL CHECK (status IN ('PENDING','SENT_ACCEPTED','DELIVERED','FAILED_RETRYABLE','FAILED_TERMINAL')),
  meta_message_id    TEXT UNIQUE,
  attempts           SMALLINT NOT NULL DEFAULT 0,
  next_retry_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  error_code         TEXT,
  error_detail       TEXT,
  delivered_at       TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE idempotency_keys (
  key           TEXT PRIMARY KEY,
  actor_id      TEXT NOT NULL,
  request_hash  TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('IN_PROGRESS','COMPLETED')),
  response_code INTEGER,
  response_json JSONB,
  expires_at    TIMESTAMPTZ NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE webhook_events (
  provider    TEXT NOT NULL CHECK (provider IN ('CASHFREE','META_WA')),
  event_id    TEXT NOT NULL,
  event_type  TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, event_id)
);

CREATE TABLE daily_order_stats (
  stat_date_ist         DATE PRIMARY KEY,
  delivered_count       INTEGER NOT NULL DEFAULT 0,
  gross_prepaid_paise   BIGINT NOT NULL DEFAULT 0,
  gross_cod_cash_paise  BIGINT NOT NULL DEFAULT 0,
  gross_cod_upi_paise   BIGINT NOT NULL DEFAULT 0,
  est_pg_fee_paise      BIGINT NOT NULL DEFAULT 0,
  refund_confirmed_paise BIGINT NOT NULL DEFAULT 0,
  cash_handover_pending BIGINT NOT NULL DEFAULT 0
);

