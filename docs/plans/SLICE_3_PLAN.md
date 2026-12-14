# Slice 3 plan: `apps/web` import, contract alignment, `verify:slice3`

Status: **APPROVED by the owner on 2026-12-14** (all six decisions D1–D6 below, plus the privacy rule P1). Recorded as BD-90. Push only with a fresh owner approval (BD-10).

Source: the owner's independently built frontend `BVR-Frontend` @ `67ae5c1` (React 19, Vite, Tailwind 4; Customer, Auth/Pair, Counter, Delivery PWA, Kitchen, Admin). Read-only audit 2026-12-14:
- all 99 business routes are called; the 47 error codes match exactly; 90 of 92 paired DTOs match (TypeScript compiler check against `@bvr/contracts`);
- its own gate passes in a scratch copy (31/31 tests); customer `/` = **97.79 KiB gzip / 84.13 KiB Brotli** (entry + initial CSS + the `/` menu chunk); only 1 error under our strict `tsconfig.base.json`;
- 4 P0: the Admin refunds queue (A-7 shape, #33/#34 id), Admin store hours (A-1 shape), the checkout draft saved to `localStorage` before consent (BD-28), and the untracked folder breaking the root lint.

## Owner decisions (2026-12-14)

| # | Decision |
|---|---|
| D1 | **BD-19 closed:** keep React. Hard CI limit **105 KiB gzip / 90 KiB Brotli** for customer `/`, measured as entry JS + initial CSS + the `/` menu chunk. Ratchet-only downward. LCP ≤ 2.0 s (Jio 4G profile) stays the target. Follow-up: lazy-load checkout out of `/`, aim ≤ 90 KiB. |
| D2 | pnpm only. New packages: `wouter`, `dexie` (RT-04), `tailwindcss` + `@tailwindcss/vite` 4; dev: Testing Library, `jsdom`, `fake-indexeddb`, `playwright`. Versions aligned to Vite 8, `@vitejs/plugin-react` 6, React 19.3.1. |
| D3 | Kitchen route `/kot` (UX:L133); `/kds` redirects to `/kot`. |
| D4 | Admin zones keep the pure-SVG radius editor (no Leaflet; UX:L136 named `chunk-admin-map (Leaflet)`). |
| D5 | The design zips and the API-matrix PDF are not imported. |
| D6 | CI runs `pnpm verify:slice3`, including Playwright Chromium end-to-end tests. |
| P1 | **Privacy rule (standing):** never commit `.env.local`, KYC PDFs or real merchant details (legal name, address, phones, email, FSSAI, GSTIN). The legal pages and the static KYC pre-render read them from `VITE_*` env vars at build time, with safe non-sensitive fallbacks. |

## Sub-tasks (one Conventional Commit each; every commit passes the pre-commit gate)

| # | Work | Done when |
|---|---|---|
| 3.0 | This plan + BD-90. | decisions-integrity green |
| 3.1 | Import into `apps/web` (replacing the Slice 0 placeholder) **with** its pnpm dependencies and config, so the commit is green: no nested `.git`, `package-lock.json`, `docs/backend-ref`, design zips/PDF (D5), `qa-screenshots`, `dist`. `tsconfig` extends the base; ESLint gains service-worker and Node globals for `public/sw.js` and `scripts/`; the web Vitest suite (jsdom) joins `test:unit`. Its FD-01…FD-10 live on as BD-90 (b). | `verify:fast` + `lint:dag` green; 31 web tests pass |
| 3.2 | `src/api/types.ts` re-exports `@bvr/contracts` types (type-only, BD-33) instead of hand copies; then, test-first: A-7 refunds list reads `data` and #33/#34 use the row's uuid `id`; A-1 hours use `StoreShift`; #73 ledger fields; A-3 `override` (singular); BD-28 checkout draft in `sessionStorage` while typing, copied to `localStorage` only after #6 succeeds with consent. | compiler-checked DTOs; failing tests first |
| 3.3 | Real `check:bundle-budget` (D1 method and limits) replaces the stub; `/kot` (D3). | gate fails a mutant over the limit |
| 3.4 | RT-08 cross-tab single-flight refresh (`navigator.locks`); RT-13a SSE `visibilitychange` resume grace; RT-12 re-suspend detection; English + Telugu copy for the error codes without one; dead no-refresh paths removed; `/dev-media` proxied in dev. | tests per item |
| 3.5 | Legal pages (`/about`, `/contact`, `/privacy-policy`, `/terms`, `/refund-policy`) pre-rendered at build time as static zero-JS HTML (UX:L126, Cashfree/Meta KYC), filled from env per P1. | built HTML has the text with JS off; no merchant value in git |
| 3.6 | `verify:slice3` = `verify:slice2` + `build:web` + bundle gate + Playwright end-to-end against the built site and `pnpm dev:api` (seeded dev DB, mock Cashfree/WhatsApp): customer COD (OTP via A-24) and prepaid → `/order/return`; Counter accept → dispatch; delivery handover; kitchen cancel aborts packing (RT-13b); SSE `Last-Event-ID` resume; Admin refunds; CSRF wrong Origin refused. Pre-push hook and CI (D6). | `verify:slice3` ALL PASS locally |
| 3.7 | Go print agent (`apps/print-agent`, C2 §9.2). | separate plan |
| 3.8 | Slice 3 exit gate: clean dev DB, `verify:slice3` ALL PASS, RT-04/08/12/13a/13b IMPLEMENTED. | — |
