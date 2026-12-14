# Slice 2.16 draft: server entry and 12 s SIGTERM drain

Status: **APPROVED by the owner on 2026-12-14** (both decisions as recommended; for the schema check the migrator grants `app_runtime` read-only access to the ledger). Recorded as BD-87. Sources: SLICE_2_PLAN row 2.16 and §6 exit gate; C2:L474 (drain timeline), C2 §7.1 L492–L500 (workers); BD-54 (pg-boss 12), BD-86 h. One commit: `feat(api): server entry and 12 s SIGTERM drain (Slice 2.16, BD-87)`. No numbered migration, no new dependency, no contract change; one read-only grant in the migrator's ledger setup (owner-approved).

## 1. What exists already

`buildApp` builds every route, both hubs and every worker body, but nothing starts them. `readyz` already answers 503 when `isShuttingDown()` is true. `app.close()` already sends `SERVER_RESTART` to SSE clients (`sseHub.close`) and WS close 1001 to the print agent (`printHub.close`). `createBoss` and `ensureQueues` exist. Each queue has a starter: `startWaDispatch`, `startCfRecon`, `startCfRefund`, `startSlaTimers`, `startMaintenance`.

## 2. New: `apps/api/src/server.ts`

**Start, in order:**
1. `loadConfig()` from the environment. A bad config exits with code 1 and lists the problems, never the values.
2. API pool (`createKysely('api', DATABASE_URL)`).
3. pg-boss (`createBoss`, `start`, `ensureQueues`).
4. `buildApp` with `jobs` = the boss, and `isShuttingDown`.
5. The five workers.
6. `listen(HOST, PORT)`.

If any step fails, whatever has already started is closed and the process exits with code 1.

**Drain, `shutdown(reason)`** (C2:L474), on SIGTERM or SIGINT; a second signal is ignored:

| t | Step |
|---|---|
| 0.0 s | `isShuttingDown = true`: readyz answers 503 |
| 0.1 s | `app.close()`: the listener stops; `SERVER_RESTART` reaches SSE clients; WS 1001 goes to ST-13; in-flight HTTP finishes (a request on a kept-alive connection gets Fastify's 503) |
| 0.2 s | `boss.stop({ graceful: true, timeout: 8000, close: true })`, in parallel with the HTTP drain |
| ≤ 11 s | API pool closed |
| exit | code 0; code 1 if anything failed or the 12 s hard deadline fired |

**`dev:api` script:** `tsc -b apps/api && node --env-file-if-exists=apps/api/.env apps/api/dist/server.js`. With `.env.example` copied as is, it uses the Cashfree and WhatsApp mocks. The root `dev` stays a stub until Slice 3.9.

## 3. Tests: `drain.test.ts` (pg16, real listener on port 0)

`shutdown` is exported and called directly. On Windows `process.kill(pid, 'SIGTERM')` ends a process without running its handler, so a signal sent to a child would test nothing. One small test checks that both handlers are installed.

- **Timeline:** with an SSE client, a print agent WS and a slow in-flight request:
  - readyz 503 before the listener closes;
  - the SSE client gets `SERVER_RESTART`; the WS closes with 1001;
  - the slow request completes with 200;
  - boss stopped, pools closed, exit code 0, within 12 s on a fake timeline.
- **After the flip:** a request arriving after the flip gets 503.
- **Hard deadline:** a request that never ends: exit 1 at 12 s, never hung.
- **Start-up failure:** an unreachable database, or a bad config, exits 1 and leaves nothing running.
- **Signals:** a second signal during the drain does not start a second drain.

## 4. Readings (mine, recorded as BD-87 unless you say otherwise)

- **(a)** SIGINT drains like SIGTERM: Ctrl+C in dev and Windows service stops.
- **(b)** The API and all five workers run in one process, the single Lightsail box of C2 §10.
- **(c)** The drain steps are ordered as C2 says, but the HTTP drain and `boss.stop` run at the same time. Each has its own limit (≤ 10 s HTTP, 8 s boss), all inside the 12 s deadline.

## 5. Owner decisions (approved 2026-12-14)

1. **Uncaught errors.** C2 says "Sentry alert", but the Sentry SDK is not a dependency (adding it is Rule 9). Recommended: log `fatal`, run the same drain, exit 1, and let systemd restart the process; Sentry waits for Slice 4.
2. **Schema check at start.** Recommended: refuse to start (exit 1) when the database's migration ledger lacks a migration this build expects, so a deploy that skipped `db:migrate` fails loudly instead of answering 500s.
