# Slice 3 exit gate: record and manual checklist

Recorded as BD-98 on 2026-12-15. Sources: SLICE_3_PLAN row 3.8; SLICE_3_7_PLAN D3, D4; C2 §10.7 L834–L851.

## 1. What the gate asks (SLICE_3_PLAN 3.8)

| Item | Result |
|---|---|
| `pnpm verify:slice3` ALL PASS | See SESSION_STATE for the run, the commit and the step timings. It now also runs `agent:test`, `agent:vuln` and the built-agent E2E (BD-97). |
| Clean dev DB | The CI `pg16` job builds the database from nothing on every run: roles, migrate twice (the second applies 0), `verify:slice3`, seed twice. The local dev DB was **not** reset: `db:reset` wipes the volume and needs the owner's OK (CLAUDE.md §9). Locally, migrate and seed ran on the existing DB (both idempotent). |
| RT-04, RT-08, RT-12, RT-13a, RT-13b IMPLEMENTED | Done in `docs/RT_REGISTER.md`. RT-13b gained its missing test (`kdsPortal.test.tsx`). RT-04's web half is the rider-scoped Dexie replay. |

## 2. Manual drills (cannot run in CI). Owner or commissioning, before go-live

| # | Drill | Pass when |
|---|---|---|
| M1 | **Counter alert pill** (BD-96, plan D4) on the Counter PC over Petpooja | Pill top-right, never steals focus while typing in Petpooja; hidden at zero; AMBER and RED readable from 2 m. |
| M2 | **Chime and KOT alarm** (BD-96) | Chime on a new order; the loud alarm repeats every 20 s while a KOT is unprinted, and stops when it prints. Muting Windows shows `SOUND MUTED` on the pill within 15 s, and `audioMuted` reaches the Counter's printer health. |
| M3 | **AT-14 on real printers**: pull the kitchen printer's LAN cable mid-shift | The bill still prints; the KOT alert goes RED on the Counter. |
| M4 | **AT-10 / K3 on the ST-A18 KDS** (RT-12, RT-13a, RT-13b) | Cold boot arms audio; a background/resume shows no false OFFLINE; a Counter cancel during the 5 s pack bar aborts it. |
| M5 | **AT-06 power cut + Autologon** (RT-06, Slice 4 staging) | The agent is back and printing within a minute of power returning, with no login. |
| M6 | **Telugu review** by a native reader of the customer, kitchen and delivery copy | No wrong or awkward strings. |

## 3. Carried to Slice 4 (audit P2s and plan items, not 3.8 gate items)

- Release signing and the `release-print-agent.yml` workflow (plan D3); an MSI or installer and Task Scheduler setup.
- A Chromium checkout E2E (customer COD with OTP and prepaid through the mock Cashfree), and a11y tests for the Counter, Admin and Delivery portals.
- Hand-written response DTOs left in `apps/web` (3.6c moved settlement and slip types to contracts).
- The AA token-darkening decision for the customer theme.
- Done here: the worktree's `core.hooksPath` is now the relative `.githooks` that `pnpm hooks:install` sets.
