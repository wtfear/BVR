\set ON_ERROR_STOP off
SET ROLE app_runtime;
\echo '=== NEGATIVE (each must ERROR)'
\echo 'N1 ledger rider differs from assignment rider'
INSERT INTO cash_handover_ledger(id,rider_id,order_id,assignment_id,amount_paise,status) VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000009','00000000-0000-7000-8000-0000000000b1','00000000-0000-7000-8000-0000000000d1',20000,'PENDING_HANDOVER');
\echo 'N2 DELIVERY_FAILED without fault class'
UPDATE orders SET status='DELIVERY_FAILED' WHERE id='00000000-0000-7000-8000-0000000000b1';
\echo 'N3 second uncleared manual override'
BEGIN; INSERT INTO store_manual_overrides(id,mode,reason,expires_at,created_by) VALUES (gen_random_uuid(),'FORCE_OPEN','a',now()+interval '1 hour','00000000-0000-7000-8000-000000000001');
INSERT INTO store_manual_overrides(id,mode,reason,expires_at,created_by) VALUES (gen_random_uuid(),'FORCE_CLOSED','b',now()+interval '1 hour','00000000-0000-7000-8000-000000000001'); ROLLBACK;
\echo 'N4 PRINTER_KOT cancel without verbal confirmation'
UPDATE orders SET status='CANCELLED_BY_COUNTER' WHERE id='00000000-0000-7000-8000-0000000000b1';
\echo 'N5 runtime DELETE on refund_ledger / orders / customers'
DELETE FROM refund_ledger; DELETE FROM orders; DELETE FROM customers;
\echo 'N6 runtime UPDATE on rider_shift_settlements'
UPDATE rider_shift_settlements SET discrepancy_note='x';

\echo '=== POSITIVE (each block must COMMIT and print OK)'
\set ON_ERROR_STOP on
BEGIN; -- F1 COD cash: CONFIRM_FIXED_CASH -> handover ack (C1 SM5)
UPDATE cod_settlements SET status='CASH_COLLECTED', version=version+1 WHERE order_id='00000000-0000-7000-8000-0000000000b1';
INSERT INTO cash_handover_ledger(id,rider_id,order_id,assignment_id,amount_paise,status) VALUES ('00000000-0000-7000-8000-00000000f001','00000000-0000-7000-8000-000000000002','00000000-0000-7000-8000-0000000000b1','00000000-0000-7000-8000-0000000000d1',20000,'PENDING_HANDOVER');
UPDATE cash_handover_ledger SET status='ACKNOWLEDGED', acknowledged_by='00000000-0000-7000-8000-000000000001', acknowledged_at=now() WHERE id='00000000-0000-7000-8000-00000000f001';
UPDATE cod_settlements SET status='HANDED_OVER_TO_COUNTER', version=version+1 WHERE order_id='00000000-0000-7000-8000-0000000000b1';
-- F2 dispute row (revoked rider "report cash taken") may coexist with the live row
INSERT INTO cash_handover_ledger(id,rider_id,order_id,assignment_id,amount_paise,status) VALUES (gen_random_uuid(),'00000000-0000-7000-8000-000000000002','00000000-0000-7000-8000-0000000000b1','00000000-0000-7000-8000-0000000000d1',20000,'DISPUTED');
-- F3 OTP flow: 4 wrong tries, resend, valid -> COMPLETED -> DELIVERED + rating
UPDATE delivery_assignments SET status='AWAITING_OTP', otp_attempts=4, version=version+1;
UPDATE delivery_assignments SET otp_attempts=0, otp_resend_count=otp_resend_count+1, otp_ciphertext='c2';
UPDATE delivery_assignments SET status='COMPLETED', verified_at=now(), version=version+1;
UPDATE orders SET status='DELIVERED', delivered_at=now(), version=version+1 WHERE id='00000000-0000-7000-8000-0000000000b1';
UPDATE orders SET rating_score=5, rated_at=now() WHERE id='00000000-0000-7000-8000-0000000000b1';
UPDATE customers SET delivered_orders_count=delivered_orders_count+1;
SELECT 'F1-F3 OK (cash ledger, dispute coexistence, OTP/resend/complete, deliver+rate)'; COMMIT;

BEGIN; -- F4 prepaid checkout: ATT1 fails, ATT2 initiated, captured; refund lifecycle
INSERT INTO checkout_sessions(id,status,menu_version,expires_at) VALUES ('00000000-0000-7000-8000-0000000000a2','PAYMENT_METHOD',1,now()+interval '30 min');
INSERT INTO payment_attempts(id,purpose,checkout_session_id,gateway_order_id,amount_paise,status,expires_at) VALUES ('00000000-0000-7000-8000-00000000e101','CHECKOUT_PREPAID','00000000-0000-7000-8000-0000000000a2','CS-a2-ATT1',30000,'FAILED',now());
INSERT INTO payment_attempts(id,purpose,checkout_session_id,gateway_order_id,amount_paise,status,expires_at) VALUES ('00000000-0000-7000-8000-00000000e102','CHECKOUT_PREPAID','00000000-0000-7000-8000-0000000000a2','CS-a2-ATT2',30000,'INITIATED',now()+interval '22 min');
UPDATE payment_attempts SET status='CAPTURED', cf_payment_id='p1' WHERE id='00000000-0000-7000-8000-00000000e102';
UPDATE checkout_sessions SET status='LOCKED' WHERE id='00000000-0000-7000-8000-0000000000a2';
INSERT INTO orders(id,display_code,area_tag,checkout_session_id,status_token,customer_id,customer_name,customer_phone_e164,delivery_address_json,items_snapshot_json,total_paise,payment_mode,status,subtotal_paise,taxable_value_paise,cgst_paise,sgst_paise,round_off_paise,kitchen_mode_snapshot)
 VALUES ('00000000-0000-7000-8000-0000000000b2','NLG-261210-002','Core','00000000-0000-7000-8000-0000000000a2','tok2','00000000-0000-7000-8000-0000000000c1','A','+919848000002','{}','[]',30000,'PREPAID','KOT_PREPARING',28571,28571,714,714,1,'PRINTER_KOT');
UPDATE orders SET status='CANCELLED_BY_COUNTER', cancel_verbal_confirmed_at=now() WHERE id='00000000-0000-7000-8000-0000000000b2';
INSERT INTO refund_ledger(id,payment_attempt_id,order_id,refund_id,amount_paise,reason,status) VALUES ('00000000-0000-7000-8000-00000000e201','00000000-0000-7000-8000-00000000e102','00000000-0000-7000-8000-0000000000b2','rf_b2',30000,'CANCELLED_BY_COUNTER','REFUND_DUE');
UPDATE refund_ledger SET status='REFUND_INITIATED', initiated_at=now(), cf_refund_id='cfr1' WHERE id='00000000-0000-7000-8000-00000000e201';
UPDATE refund_ledger SET status='REFUND_CONFIRMED', confirmed_at=now(), refund_arn='rrn1' WHERE id='00000000-0000-7000-8000-00000000e201';
SELECT 'F4 OK (prepaid retry, capture, PRINTER_KOT cancel w/ verbal, refund DUE->INITIATED->CONFIRMED)'; COMMIT;

BEGIN; -- F5 overrides: create, then new one clears ALL uncleared (incl. expired) per BD-R41
INSERT INTO store_manual_overrides(id,mode,reason,expires_at,created_by) VALUES (gen_random_uuid(),'FORCE_CLOSED','rain',now()+interval '2 hour','00000000-0000-7000-8000-000000000001');
UPDATE store_manual_overrides SET cleared_at=now() WHERE cleared_at IS NULL;
INSERT INTO store_manual_overrides(id,mode,reason,expires_at,created_by) VALUES (gen_random_uuid(),'FORCE_OPEN','late',now()+interval '12 hour','00000000-0000-7000-8000-000000000001');
SELECT 'F5 OK (override replace + 12h window)'; COMMIT;

BEGIN; -- F6 retention purges + DPDP anonymize remain possible
INSERT INTO idempotency_keys(key,actor_id,request_hash,status,expires_at) VALUES ('k1','a','h','COMPLETED',now());
DELETE FROM idempotency_keys WHERE expires_at <= now(); DELETE FROM webhook_events; DELETE FROM cod_verification_otps;
DELETE FROM order_view_sessions; DELETE FROM staff_refresh_tokens; DELETE FROM customer_sessions;
UPDATE customers SET name='DELETED_USER', phone_e164='anon_'||id, saved_addresses_json='[]', anonymized_at=now();
UPDATE orders SET customer_name='DELETED_USER', customer_phone_e164='REDACTED', delivery_address_json='{"redacted":true}';
SELECT 'F6 OK (retention deletes, DPDP anonymize)'; COMMIT;
RESET ROLE;
