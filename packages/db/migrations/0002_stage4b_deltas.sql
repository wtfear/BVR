-- 0002_stage4b_deltas.sql — Additive Stage 4B/4D Production Deltas on PostgreSQL 16
-- Depends strictly on 0001_init_v2.sql (all 25 canonical tables from v2.0.md).

-- 1. Crash-safe 30s lease reclamation for Class B external-API idempotency locks
ALTER TABLE idempotency_keys
  ADD COLUMN locked_until TIMESTAMPTZ;

-- 2. AES-256-GCM encrypted 4-digit PIN for cookie-authenticated GET /api/orders/:id/pin (Invariant #12)
ALTER TABLE delivery_assignments
  ADD COLUMN otp_ciphertext TEXT NOT NULL;

-- 3. Rotating 7-day Staff Refresh Tokens (15m JWT + offline rider token renewal)
CREATE TABLE staff_refresh_tokens (
  id             UUID PRIMARY KEY,
  staff_user_id  UUID NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
  token_hash     TEXT UNIQUE NOT NULL,
  token_version  INTEGER NOT NULL,
  device_label   TEXT,
  expires_at     TIMESTAMPTZ NOT NULL,
  revoked_at     TIMESTAMPTZ,
  replaced_by_id UUID REFERENCES staff_refresh_tokens(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_staff_refresh_user ON staff_refresh_tokens (staff_user_id)
  WHERE revoked_at IS NULL;

-- 4. Durable Postgres-backed ST-13 Print Agent Tokens & Heartbeat (replaces Redis under ADR-02)
CREATE TABLE device_api_tokens (
  id             UUID PRIMARY KEY,
  device_name    TEXT NOT NULL,
  token_hash     TEXT UNIQUE NOT NULL,
  is_active      BOOLEAN NOT NULL DEFAULT TRUE,
  last_seen_at   TIMESTAMPTZ,
  printer_status TEXT CHECK (printer_status IN ('ONLINE','PAPER_OUT','COVER_OPEN','OFFLINE')),
  audio_muted    BOOLEAN NOT NULL DEFAULT FALSE,
  expires_at     TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_device_tokens_active ON device_api_tokens (is_active)
  WHERE is_active = TRUE;

-- 5. Atomic gapless daily sequence for NLG-YYMMDD-NNN display codes (D-09)
CREATE TABLE display_code_sequences (
  date_ist DATE PRIMARY KEY,
  last_seq INTEGER NOT NULL DEFAULT 0 CHECK (last_seq >= 0)
);

-- 6. PostgreSQL 16 MVCC safe-watermark column for gapless SSE replay (RT-01)
ALTER TABLE order_state_events
  ADD COLUMN txid xid8 NOT NULL DEFAULT pg_current_xact_id();
CREATE INDEX idx_events_seq_txid ON order_state_events (event_seq, txid);

-- 7. Prevent concurrent in-flight Cashfree attempts while parent stays in PAYMENT_METHOD/UNCOLLECTED (RT-03)
CREATE UNIQUE INDEX uq_one_inflight_checkout_attempt ON payment_attempts (checkout_session_id)
  WHERE purpose = 'CHECKOUT_PREPAID' AND status IN ('INITIATED','PENDING');
CREATE UNIQUE INDEX uq_one_inflight_doorstep_attempt ON payment_attempts (order_id)
  WHERE purpose = 'DOORSTEP_COD_UPI' AND status IN ('INITIATED','PENDING');

-- 8. Single refund obligation per payment attempt (retries mutate existing row in place; RT-19)
CREATE UNIQUE INDEX uq_one_refund_per_attempt ON refund_ledger (payment_attempt_id);

-- 9. Hot worker partial indexes to protect db.t4g.micro CPU credits (RT-15)
CREATE INDEX idx_checkout_expiring ON checkout_sessions (expires_at)
  WHERE status NOT IN ('LOCKED','ABANDONED');
CREATE INDEX idx_pay_attempts_expiring ON payment_attempts (expires_at)
  WHERE status IN ('INITIATED','PENDING','TERMINATION_PENDING');
CREATE INDEX idx_outbox_pending ON notification_outbox (next_retry_at)
  WHERE status IN ('PENDING','FAILED_RETRYABLE');
CREATE INDEX idx_print_jobs_pending ON print_jobs (created_at)
  WHERE status IN ('PENDING','CLAIMED');
CREATE INDEX idx_idempotency_expires ON idempotency_keys (expires_at);

-- 10. Engine-level append-only immutability on order_state_events with CI role guard (Invariant #1, RT-17)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    REVOKE UPDATE, DELETE ON order_state_events FROM app_runtime;
  END IF;
END $$;
