-- 0004_dual_printer_kot_mode.sql — Additive v2.1.0 Dual-Mode Kitchen & Dual-Printer LAN Deltas
-- Depends strictly on 0001_init_v2.sql, 0002_stage4b_deltas.sql, and 0003_prd_deltas.sql.

-- 1. Freeze per-order kitchen mode snapshot + KOT print/cancel audit timestamps on orders
ALTER TABLE orders
  ADD COLUMN kitchen_mode_snapshot TEXT NOT NULL DEFAULT 'PRINTER_KOT'
    CHECK (kitchen_mode_snapshot IN ('PRINTER_KOT','KDS')),
  ADD COLUMN kot_printed_at TIMESTAMPTZ,
  ADD COLUMN cancel_verbal_confirmed_at TIMESTAMPTZ;

-- 2. Expand print_jobs for dual LAN :9100 printers (COUNTER_BILL + KITCHEN_KOT) & 90s KOT SLA alerting
ALTER TABLE print_jobs
  ADD COLUMN printer_role TEXT NOT NULL DEFAULT 'COUNTER_BILL'
    CHECK (printer_role IN ('COUNTER_BILL','KITCHEN_KOT')),
  ADD COLUMN alerted_at TIMESTAMPTZ;

-- Safely drop any prior unnamed or named CHECK constraint on print_jobs.job_type via pg_constraint
DO $$
DECLARE
  v_conname TEXT;
BEGIN
  FOR v_conname IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'print_jobs'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) LIKE '%job_type%'
  LOOP
    EXECUTE format('ALTER TABLE print_jobs DROP CONSTRAINT %I', v_conname);
  END LOOP;
END $$;

ALTER TABLE print_jobs
  ADD CONSTRAINT chk_print_jobs_job_type
  CHECK (job_type IN ('ORDER_BILL','REPRINT','KOT_SLIP','KOT_REPRINT','KOT_CANCEL_SLIP'));

-- Enforce at most one initial KOT_SLIP per order (mirrors uq_print_order_bill; reprints use KOT_REPRINT)
CREATE UNIQUE INDEX uq_print_kot_slip ON print_jobs (order_id)
  WHERE job_type = 'KOT_SLIP';

-- Hot partial index for 15s sla-timers 90s unprinted KOT SLA sweep (E22b; zero Seq Scan on db.t4g.micro)
CREATE INDEX idx_print_jobs_kot_sla ON print_jobs (created_at)
  WHERE job_type IN ('KOT_SLIP','KOT_CANCEL_SLIP')
    AND status IN ('PENDING','CLAIMED','FAILED')
    AND alerted_at IS NULL;

-- 3. Dual-printer health map on device_api_tokens (retains printer_status column for backward compatibility)
ALTER TABLE device_api_tokens
  ADD COLUMN printers_health_json JSONB NOT NULL
    DEFAULT '{"COUNTER_BILL":"OFFLINE","KITCHEN_KOT":"OFFLINE"}'::jsonb;

-- 4. Canonical store_settings seed row for runtime-configurable Dual-Mode Kitchen (Day-0: PRINTER_KOT)
INSERT INTO store_settings (key, value_json)
VALUES (
  'kitchen_mode',
  '{"mode":"PRINTER_KOT","kot_print_sla_sec":90,"kot_reprint_max_age_min":15}'::jsonb
)
ON CONFLICT (key) DO NOTHING;
