\set QUIET on
\pset tuples_only on
-- fixture rows (as superuser), fixed UUIDs
INSERT INTO staff_users(id,name,phone_e164,role,pin_hash) VALUES
 ('00000000-0000-7000-8000-000000000001','Counter','+919000000002','COUNTER','x'),
 ('00000000-0000-7000-8000-000000000002','Rider','+919000000004','DELIVERY_BOY','x'),
 ('00000000-0000-7000-8000-000000000009','NotARider','+919000000009','KOT','x');
INSERT INTO customers(id,phone_e164) VALUES ('00000000-0000-7000-8000-0000000000c1','+919848000002');
INSERT INTO checkout_sessions(id,status,menu_version,expires_at) VALUES
 ('00000000-0000-7000-8000-0000000000a1','LOCKED',1,now()+interval '30 min');
INSERT INTO orders(id,display_code,area_tag,checkout_session_id,status_token,customer_id,customer_name,customer_phone_e164,delivery_address_json,items_snapshot_json,total_paise,payment_mode,status,
  subtotal_paise,taxable_value_paise,cgst_paise,sgst_paise)
 VALUES ('00000000-0000-7000-8000-0000000000b1','NLG-261210-001','Core','00000000-0000-7000-8000-0000000000a1','tok1','00000000-0000-7000-8000-0000000000c1','A','+919848000002','{}','[]',20000,'COD','DISPATCHED',
  19048,19048,476,476);
INSERT INTO delivery_assignments(id,order_id,rider_id,status,otp_hash,otp_salt,otp_expires_at,otp_ciphertext) VALUES
 ('00000000-0000-7000-8000-0000000000d1','00000000-0000-7000-8000-0000000000b1','00000000-0000-7000-8000-000000000002','ASSIGNED','h','s',now()+interval '60 min','c');
INSERT INTO cod_settlements(order_id,expected_paise,status) VALUES ('00000000-0000-7000-8000-0000000000b1',20000,'UNCOLLECTED');

SET ROLE app_runtime;
\echo '--- P1 payment_attempts: two INITIATED prepaid attempts with NULL checkout_session_id (uq_one_inflight bypass)'
BEGIN;
INSERT INTO payment_attempts(id,purpose,gateway_order_id,amount_paise,status,expires_at) VALUES
 ('00000000-0000-7000-8000-0000000000e1','CHECKOUT_PREPAID','CS-x-ATT1',100,'INITIATED',now()),
 ('00000000-0000-7000-8000-0000000000e2','CHECKOUT_PREPAID','CS-x-ATT2',100,'INITIATED',now());
SELECT 'P1 RESULT: accepted both -> GAP (NULL key escapes the partial unique index)';
ROLLBACK;
\echo '--- P2 cash_handover_ledger: second PENDING_HANDOVER for the same order/assignment'
BEGIN;
INSERT INTO cash_handover_ledger(id,rider_id,order_id,assignment_id,amount_paise,status) VALUES
 ('00000000-0000-7000-8000-0000000000f1','00000000-0000-7000-8000-000000000002','00000000-0000-7000-8000-0000000000b1','00000000-0000-7000-8000-0000000000d1',20000,'PENDING_HANDOVER'),
 ('00000000-0000-7000-8000-0000000000f2','00000000-0000-7000-8000-000000000002','00000000-0000-7000-8000-0000000000b1','00000000-0000-7000-8000-0000000000d1',20000,'PENDING_HANDOVER');
SELECT 'P2 RESULT: accepted duplicate cash liability -> GAP';
ROLLBACK;
\echo '--- P3 cash ledger rider differs from the assignment rider (and is not a rider)'
BEGIN;
INSERT INTO cash_handover_ledger(id,rider_id,order_id,assignment_id,amount_paise,status) VALUES
 ('00000000-0000-7000-8000-0000000000f3','00000000-0000-7000-8000-000000000009','00000000-0000-7000-8000-0000000000b1','00000000-0000-7000-8000-0000000000d1',1,'ACKNOWLEDGED');
SELECT 'P3 RESULT: accepted wrong rider, wrong amount, ACKNOWLEDGED with no acknowledged_by -> GAP';
ROLLBACK;
\echo '--- P4 orders: tax reconciliation bypass with subtotal_paise = 0'
BEGIN;
UPDATE orders SET subtotal_paise=0, taxable_value_paise=1, cgst_paise=0, sgst_paise=0 WHERE id='00000000-0000-7000-8000-0000000000b1';
SELECT 'P4 RESULT: totals no longer reconcile but CHECK passed -> GAP';
ROLLBACK;
\echo '--- P5 orders: DELIVERED without delivered_at, DELIVERY_FAILED without fault class'
BEGIN;
UPDATE orders SET status='DELIVERED' WHERE id='00000000-0000-7000-8000-0000000000b1';
UPDATE orders SET status='DELIVERY_FAILED', failure_fault_class=NULL WHERE id='00000000-0000-7000-8000-0000000000b1';
SELECT 'P5 RESULT: accepted -> GAP (state/column coherence not enforced)';
ROLLBACK;
\echo '--- P6 delivery_assignments: otp_attempts = 99, otp_resend_count = 50'
BEGIN; UPDATE delivery_assignments SET otp_attempts=99, otp_resend_count=50; SELECT 'P6 RESULT: accepted -> GAP (no bound backstop)'; ROLLBACK;
\echo '--- P7 store_manual_overrides: two active overrides, one 30 days long'
BEGIN;
INSERT INTO store_manual_overrides(id,mode,reason,expires_at,created_by) VALUES
 (gen_random_uuid(),'FORCE_OPEN','x',now()+interval '30 days','00000000-0000-7000-8000-000000000001'),
 (gen_random_uuid(),'FORCE_CLOSED','y',now()+interval '1 hour','00000000-0000-7000-8000-000000000001');
SELECT 'P7 RESULT: accepted two concurrent opposite overrides and a 30-day override -> GAP';
ROLLBACK;
\echo '--- P8 refund_ledger: MANUAL_DASHBOARD_CONFIRMED with no cf_refund_id / arn'
BEGIN;
INSERT INTO payment_attempts(id,purpose,order_id,gateway_order_id,amount_paise,status,expires_at) VALUES ('00000000-0000-7000-8000-0000000000e9','DOORSTEP_COD_UPI','00000000-0000-7000-8000-0000000000b1','NLG-x-COD1',20000,'CAPTURED',now());
INSERT INTO refund_ledger(id,payment_attempt_id,refund_id,amount_paise,reason,status) VALUES (gen_random_uuid(),'00000000-0000-7000-8000-0000000000e9','rf_1',999999,'x','MANUAL_DASHBOARD_CONFIRMED');
SELECT 'P8 RESULT: accepted closure without evidence AND refund > captured amount -> GAP';
ROLLBACK;
\echo '--- P9 runtime role DELETE on money tables'
BEGIN;
DELETE FROM cod_settlements; DELETE FROM delivery_assignments;
SELECT 'P9 RESULT: app_runtime deleted cod_settlements + delivery_assignments -> GAP (least privilege)';
ROLLBACK;
\echo '--- P10 runtime role UPDATE/DELETE on order_state_events (expected: denied)'
BEGIN; INSERT INTO order_state_events(aggregate,aggregate_id,to_status,actor_role) VALUES ('ORDER','00000000-0000-7000-8000-0000000000b1','X','SYSTEM'); SAVEPOINT s;
UPDATE order_state_events SET reason='tamper'; ROLLBACK TO s; DELETE FROM order_state_events; ROLLBACK;
\echo '--- P11 runtime cannot create tables in public (expected: denied)'
CREATE TABLE public.evil(x int);
\echo '--- P12 Invariant 3: second order for the same checkout session (expected: denied)'
INSERT INTO orders(id,display_code,area_tag,checkout_session_id,status_token,customer_id,customer_name,customer_phone_e164,delivery_address_json,items_snapshot_json,total_paise,payment_mode,status)
 VALUES (gen_random_uuid(),'NLG-261210-002','Core','00000000-0000-7000-8000-0000000000a1','tok2','00000000-0000-7000-8000-0000000000c1','A','+9','{}','[]',100,'COD','ORDER_PLACED');
\echo '--- P13 second active assignment for the same order (expected: denied)'
INSERT INTO delivery_assignments(id,order_id,rider_id,status,otp_hash,otp_salt,otp_expires_at,otp_ciphertext) VALUES (gen_random_uuid(),'00000000-0000-7000-8000-0000000000b1','00000000-0000-7000-8000-000000000002','ASSIGNED','h','s',now(),'c');
RESET ROLE;
