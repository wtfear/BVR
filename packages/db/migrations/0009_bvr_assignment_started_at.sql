-- 0009_bvr_assignment_started_at.sql — "Start delivery" (BD-139, owner-approved 2026-12-19, Rule 9). Depends on 0001-0008.
-- NOT frozen canon. Additive only: 1 nullable column. Nothing existing changes; existing rows stay NULL (not started).
-- Written only by the RIDER_START_TRIP transition (fsm setField 'assignment.started_at'); app_runtime already holds
-- UPDATE on delivery_assignments, so no grant changes.
ALTER TABLE delivery_assignments ADD COLUMN started_at TIMESTAMPTZ;
