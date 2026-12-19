-- 0010_bvr_checkout_gst_mode.sql — GST added on top (BD-140, owner-approved 2026-12-19, Rule 9). Depends on 0001-0009.
-- NOT frozen canon. Additive only: 1 nullable column. Existing rows stay NULL and are read as INCLUSIVE, the only mode
-- used before this. Written with the frozen pricing (fsm setField checkout pricing) so an order keeps the GST mode it
-- was priced with even if the Admin switches mode before the payment lands. app_runtime already holds UPDATE.
ALTER TABLE checkout_sessions ADD COLUMN gst_mode TEXT CHECK (gst_mode IN ('INCLUSIVE','EXCLUSIVE','COMPOSITION','UNREGISTERED'));
