-- 0007_bvr_fk_indexes_and_stats_checks.sql — Additive BVR performance + integrity deltas on PostgreSQL 16 (BD-45).
-- NOT frozen canon: owner-approved 2026-12-11 after a measured benchmark (pnpm bench:db). Depends on 0001-0006.
-- Adds 3 indexes and 1 CHECK only; removes nothing; no type or column change (generated schema unchanged).
-- Plain CREATE INDEX (not CONCURRENTLY): the migrator runs each file in one transaction; tables are tiny pre-launch.
-- Fails loudly (and rolls back completely) if daily_order_stats already holds a negative value.

-- I1 nightly purge (C2:L580, NFR:L92): every deleted refresh token makes PostgreSQL check that no other token's
--    replaced_by_id points at it. Unindexed, that is a full scan per deleted row (measured 28.8 s for 20k rows).
--    Partial: the FK lookup is always "replaced_by_id = $1", which implies NOT NULL; live tokens carry NULL.
CREATE INDEX idx_staff_refresh_replaced_by ON staff_refresh_tokens (replaced_by_id) WHERE replaced_by_id IS NOT NULL;

-- I2 DPDP anonymize (NFR:L106) revokes all of a customer's sessions; also serves the ON DELETE CASCADE from customers.
--    Full index (no predicate): the revoke and the cascade must reach revoked rows too.
CREATE INDEX idx_customer_sessions_customer ON customer_sessions (customer_id);

-- I3 DPDP anonymize (NFR:L106) deletes the customer's order_view_sessions, found by order.
CREATE INDEX idx_order_view_sessions_order ON order_view_sessions (order_id);

-- C1 daily_order_stats is the nightly rollup kept 6 years for GST (C2:L500, NFR:L120). Refunds have their own
--    column, so no total is ever decremented: a negative value can only be a bug.
ALTER TABLE daily_order_stats ADD CONSTRAINT chk_daily_stats_non_negative CHECK (
  delivered_count >= 0 AND gross_prepaid_paise >= 0 AND gross_cod_cash_paise >= 0 AND gross_cod_upi_paise >= 0
  AND est_pg_fee_paise >= 0 AND refund_confirmed_paise >= 0 AND cash_handover_pending >= 0);
