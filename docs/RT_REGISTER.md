# Red-Team Control Register (`RT-01…RT-19`)

**Why this file exists.** No frozen doc contains an RT definition table. README names C2 as the
owner (RM:L13, L22), but the IDs only appear inline. This register reconstructs each control from
its body usage. Several IDs carry unrelated meanings, so they get sub-IDs (`RT-13a/b/c`). Body usage
wins over the C2 changelog tags (C2:L8), which contradict it in places (BD-R33).

**Maintenance.** When a control is implemented, fill in **Code** with the real path and set
**Status** to `IMPLEMENTED`. Once its AT passes, set it to `VERIFIED` and cite the passing run in
`docs/SECURITY_AUDIT_LOG.md`. Status values: `PLANNED` → `IMPLEMENTED` → `VERIFIED`.

| RT | Control (essence) | Sources (line refs) | Planned code location | Test | Slice | Status |
|---|---|---|---|---|---|---|
| RT-01 | Gapless SSE `Last-Event-ID` replay: `txid xid8` + `pg_snapshot_xmin` watermark. **Augmented by BD-07a** (advisory-lock commit-ordered `event_seq`) | C2:L8, L361, L463–469, L838; C1:L9; API:L286 | `packages/db/src/replay.ts`, `apps/api/src/realtime/sseHub.ts`, `packages/fsm/src/gateway.ts` | AT-01, **AT-01b** | 1, 2 | PLANNED |
| RT-02 | Exactly-once outbox enqueue via deterministic `dedup_key` (UNIQUE NOT NULL), e.g. `assign:{aid}:wa3:r{n}` | C1:L11, L351, L448; C2:L839 | `packages/fsm` outbox effects | AT-02 | 1 | PLANNED |
| RT-03 | Class B two-txn external calls: parent state moves only in Txn2; `uq_one_inflight_*` blocks duplicate INITIATED attempts; `UPI_QR_PENDING → UNCOLLECTED` rollback; 5 s timeout → probe → `503 Retry-After` | C1:L11, L176, L226, L394, L398; C2:L301–308, L366, L840; API:L126 | `packages/fsm/src/gateway.ts` (Class B helper), `apps/api/src/adapters/cashfree.ts` | AT-03 | 1, 2 | PLANNED |
| RT-04 | Atomic offline COD+OTP handover: one CAS; wrong OTP still commits `CASH_COLLECTED` + ledger and returns `422 INVALID_OTP_CASH_RECORDED`; Dexie replay-safe | C1:L11, L354, L560, L974; C2:L633, L841; API:L120, L201 | `packages/fsm/src/machines/deliveryAssignment.ts`, `apps/web` Dexie queue | AT-04 | 1, 2, 3 | PLANNED |
| RT-05 | Print-agent loopback `127.0.0.1:9191` hardening: Host / `Sec-Fetch-Site` / private-IP checks | C2:L8, L667, L842 | `apps/print-agent/internal/loopback` | AT-05 | 3 | PLANNED |
| RT-06 | Agent self-relaunch after update (<1 s) + Sysinternals Autologon so cold boots reach Session 1 unattended | C2:L8, L646, L667, L843 | `apps/print-agent/internal/updater`, install scripts | AT-06 | 3, 4 | PLANNED |
| RT-07 | Anti-enumeration: `/details` never leaks `cod_eligible`; Turnstile on `/details` + `/cod`; 3-tier OTP limits; first-time phone → UPI-only with zero WA | C1:L11, L175, L181–182, L967; C2:L8, L525, L577, L844; API:L140, L143 | `apps/api` checkout routes, Turnstile plugin | AT-07 | 2 | PLANNED |
| RT-08 | Refresh-token rotation with a 10 s grace window; family revoke on replay; cross-tab single-flight refresh | C2:L8, L576, L611, L845; API:L166 | `apps/api/src/plugins/auth.ts`, `apps/web` auth client | AT-08 | 2, 3 | PLANNED |
| RT-09 | Login brute-force defence: Argon2id behind bounded `Semaphore(2)` (`maxQueue=4`), 5 fails → 5 m lock, Cloudflare rate limit on `/login` | C2:L8, L525, L576, L845; API:L125, L165 | `apps/api/src/plugins/auth.ts` | AT-08 | 2 | PLANNED |
| RT-10 | Agent secrets/config: NTFS ACL lock on `config.json`, DPAPI, monotonic SemVer updater (no downgrade) | C2:L8, L643, L667, L842 | `apps/print-agent/internal/{config,updater}` | AT-05 | 3 | PLANNED |
| RT-11a | Webhook **unlocked pre-lookup**, then locks in ascending rank | C2:L252, L509; C1:L11, L235 | `apps/api` webhook handlers | AT-09 | 2 | PLANNED |
| RT-11b | `sla-timers` sweeps use `FOR UPDATE SKIP LOCKED LIMIT 25`, one txn per row | C2:L253, L499, L846 | `apps/api/src/workers/slaTimers.ts` | AT-09 | 2 | PLANNED |
| RT-11c | StoreAvailability live-clock guard: expired manual overrides ignored even if cached in the LRU | C1:L484 | `packages/fsm/src/pure/storeAvailability.ts` | AT-12 | 1 | PLANNED |
| RT-12 | ST-A18 KDS: audio arm banner when `AudioContext` is suspended; cold-boot autoplay; WebView ≥ required version | C2:L8, L632, L671, L832, L847 | `apps/web` `/kot` portal | AT-10, K-gate | 3 | PLANNED |
| RT-13a | `ManagedSseClient` `visibilitychange` resume grace (no false OFFLINE after background throttling) | C2:L8, L601 | `apps/web/src/lib/sseClient.ts` | AT-10 | 3 | PLANNED |
| RT-13b | 5 s `MARK_PACKED` bar aborts immediately on SSE `CANCELLED_BY_COUNTER` | C2:L632, L831, L847 | `apps/web` `/kot` | AT-10 | 3 | PLANNED |
| RT-13c | Printer `DLE EOT` checks: 4 s pre-write + 400 ms post-write on each `:9100` pipeline | C2:L661 | `apps/print-agent/internal/printer/tcp9100` | AT-14 (Go) | 3 | PLANNED |
| RT-14 | Refund + MDR guards: `payment_methods='upi'` default; `max_order_value_paise=500000`; `max_card_orders_per_phone_per_day=2`; `x-idempotency-key: refund_id`; **INSTANT refunds Admin-only** | C1:L11, L176, L431, L436, L976; C2:L303, L504, L848; API:L182 | `apps/api/src/adapters/cashfree.ts`, refund route (BD-R24) | AT-11 | 2 | PLANNED |
| RT-15a | Hot worker partial indexes (5 tables) to protect `t4g.micro` CPU credits | C2:L375, L846 | migration 0002 (verbatim) | AT-09 (`EXPLAIN`) | 1 | PLANNED |
| RT-15b | Atomic deploy: extract the web release first, flip the symlink last | C2:L740, L850 | `infra/deploy/deploy.sh`, `deploy-prod.yml` | AT-13 / deploy smoke | 4 | PLANNED |
| RT-16 | Counter/Admin recovery paths + timers: `COUNTER_RECORD_CASH_AND_OVERRIDE` (dead phone), 90 m post-close auto-refund (**clock per BD-04**), 02:00 IST digest | C1:L11, L282, L353, L399; C2:L499–500, L849 | `packages/fsm` SM3/SM4/SM5; `apps/api/src/workers/{slaTimers,maintenance}.ts` | AT-12 | 1, 2 | PLANNED |
| RT-17a | Engine-level append-only `order_state_events` (`REVOKE UPDATE, DELETE` from `app_runtime`, CI role guard) | C2:L8, L386, L849 | migration 0002 (verbatim); census test | census (1.5) | 1 | PLANNED |
| RT-17b | OPEN-wins evaluation across midnight-touching shifts; DB CHECKs back the cutoff | C1:L11, L509 | `packages/fsm/src/pure/storeAvailability.ts` | AT-12 | 1 | PLANNED |
| RT-18a | Stale-webhook (>5 m) dedup **before** any outbound Cashfree GET (amplification DoS) | C1:L45, L235; C2:L507 | `apps/api` Cashfree webhook | AT-11 | 2 | PLANNED |
| RT-18b | Image upload hardening: ≤ 2 MB, `RIFF....WEBP` magic bytes (413/415) | C2:L577, L848; API:L216 | `apps/api` admin image route | AT-11 | 2 | PLANNED |
| RT-19a | Single refund obligation per payment attempt (`uq_one_refund_per_attempt`) | C2:L372; C1:L436 | migration 0002 (verbatim); SM6 | AT-02 / 1.13 | 1 | PLANNED |
| RT-19b | PIN rotation also rotates `otp_ciphertext`; IDOR-safe `GET /api/orders/:id/pin` rejects `?t=` | C1:L351; C2:L578 | SM4; `apps/api` pin route | AT-02 | 1, 2 | PLANNED |
| RT-19c | Zero-PII, **zero-PIN** `public-status?t=` | C1:L968 | `apps/api` public-status route | route conformance (Slice 2) | 2 | PLANNED |

**Coverage check (2026-12-10).** All 19 IDs are present. Sub-IDs exist for RT-11, -13, -15, -17,
-18 and -19. Every control maps to an AT or a named gate.
