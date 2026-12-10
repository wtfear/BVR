-- 0006_bvr_integrity_hardening.sql — Additive BVR integrity + least-privilege deltas on PostgreSQL 16 (BD-35).
-- NOT frozen canon: built from the tested draft docs/plans/db-review/03_DRAFT_0006_integrity_hardening.sql and
-- hand-reviewed at Slice 1 pause P1. Depends on 0001-0005. Adds constraints, indexes and privilege tightening only.
-- Fails loudly if app_runtime is missing (REVOKE/GRANT name it directly, unlike 0002's role-guarded REVOKE).
-- Every CHECK below was proven against the C1 happy paths (F1-F6) and the DB review gap probes (P1-P9, N1-N7).
-- H1 payment_attempts: purpose must carry its parent key (NULL keys escape uq_one_inflight_* / uq_one_captured_*)
ALTER TABLE payment_attempts ADD CONSTRAINT chk_pa_purpose_parent CHECK (
  (purpose = 'CHECKOUT_PREPAID' AND checkout_session_id IS NOT NULL) OR
  (purpose = 'DOORSTEP_COD_UPI' AND order_id IS NOT NULL));

-- H2 cash_handover_ledger: one live cash liability per order; rider/order must match the assignment; ack evidence
CREATE UNIQUE INDEX uq_one_live_cash_per_order ON cash_handover_ledger (order_id)
  WHERE status IN ('PENDING_HANDOVER','ACKNOWLEDGED');
ALTER TABLE delivery_assignments ADD CONSTRAINT uq_assignment_order_rider UNIQUE (id, order_id, rider_id);
ALTER TABLE cash_handover_ledger ADD CONSTRAINT fk_cash_assignment_coherent
  FOREIGN KEY (assignment_id, order_id, rider_id) REFERENCES delivery_assignments (id, order_id, rider_id);
ALTER TABLE cash_handover_ledger ADD CONSTRAINT chk_cash_ack_evidence CHECK (
  status <> 'ACKNOWLEDGED' OR (acknowledged_by IS NOT NULL AND acknowledged_at IS NOT NULL));

-- H3 orders: reconciliation always active; status/column coherence
ALTER TABLE orders ADD CONSTRAINT chk_orders_breakdown_present CHECK (subtotal_paise > 0);
ALTER TABLE orders ADD CONSTRAINT chk_orders_delivered_at CHECK (status <> 'DELIVERED' OR delivered_at IS NOT NULL);
ALTER TABLE orders ADD CONSTRAINT chk_orders_failed_fault CHECK (status <> 'DELIVERY_FAILED' OR failure_fault_class IS NOT NULL);
ALTER TABLE orders ADD CONSTRAINT chk_orders_rating_after_delivery CHECK (rating_score IS NULL OR status = 'DELIVERED');
ALTER TABLE orders ADD CONSTRAINT chk_orders_printer_kot_verbal_cancel CHECK (
  status <> 'CANCELLED_BY_COUNTER' OR kitchen_mode_snapshot <> 'PRINTER_KOT' OR cancel_verbal_confirmed_at IS NOT NULL);

-- H4 attempt/resend bounds (C1 SM4: 5 OTP tries, 3 resends; SM1: 3 COD OTP tries)
ALTER TABLE delivery_assignments ADD CONSTRAINT chk_da_otp_bounds CHECK (otp_attempts BETWEEN 0 AND 5 AND otp_resend_count BETWEEN 0 AND 3);
ALTER TABLE delivery_assignments ADD CONSTRAINT chk_da_override_reason CHECK (status <> 'COMPLETED_OVERRIDE' OR override_reason IS NOT NULL);
ALTER TABLE delivery_assignments ADD CONSTRAINT chk_da_completed_verified CHECK (status <> 'COMPLETED' OR verified_at IS NOT NULL);
ALTER TABLE cod_verification_otps ADD CONSTRAINT chk_cod_otp_attempts CHECK (attempts BETWEEN 0 AND 3);

-- H5 manual overrides: <= 12h, at most one uncleared (creation clears all prior, incl. expired: BD-R41)
ALTER TABLE store_manual_overrides ADD CONSTRAINT chk_override_window CHECK (
  expires_at > created_at AND expires_at <= created_at + interval '12 hours');
CREATE UNIQUE INDEX uq_one_uncleared_manual_override ON store_manual_overrides ((cleared_at IS NULL)) WHERE cleared_at IS NULL;

-- H6 refund evidence
ALTER TABLE refund_ledger ADD CONSTRAINT chk_refund_manual_evidence CHECK (
  status <> 'MANUAL_DASHBOARD_CONFIRMED' OR cf_refund_id IS NOT NULL OR refund_arn IS NOT NULL);
ALTER TABLE refund_ledger ADD CONSTRAINT chk_refund_confirmed_at CHECK (status <> 'REFUND_CONFIRMED' OR confirmed_at IS NOT NULL);
ALTER TABLE refund_ledger ADD CONSTRAINT chk_refund_initiated_at CHECK (
  status NOT IN ('REFUND_INITIATED','REFUND_CONFIRMED') OR initiated_at IS NOT NULL);

-- H7 indexes for real lookup paths on unindexed FKs
CREATE INDEX idx_orders_customer ON orders (customer_id, created_at DESC);
CREATE INDEX idx_refund_order ON refund_ledger (order_id) WHERE order_id IS NOT NULL;
CREATE INDEX idx_cash_handover_order ON cash_handover_ledger (order_id);
CREATE INDEX idx_outbox_order ON notification_outbox (order_id) WHERE order_id IS NOT NULL;
CREATE INDEX idx_order_view_sessions_checkout ON order_view_sessions (checkout_session_id);

-- H8 least privilege: app_runtime deletes only the 6 purge-by-retention tables (NFR 5.2); immutable tallies
REVOKE DELETE ON ALL TABLES IN SCHEMA public FROM app_runtime;
GRANT DELETE ON idempotency_keys, cod_verification_otps, order_view_sessions,
                staff_refresh_tokens, webhook_events, customer_sessions TO app_runtime;
REVOKE UPDATE ON rider_shift_settlements, webhook_events FROM app_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE app_migrator IN SCHEMA public REVOKE DELETE ON TABLES FROM app_runtime;
