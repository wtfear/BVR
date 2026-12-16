# Owner's screen list: steps

Spec: `docs/superpowers/specs/2026-12-16-owner-ui-list-design.md`. Executed natively in one session, test first, one commit per step. Decision: BD-132.

Global limits: no server, migration, route, dependency or DAG change. No frozen doc edit. Bundle 105 KiB gzip / 90 KiB Brotli. Nothing pushed without the owner's OK.

1. **Errors** `api/friendlyError.ts`: `friendlyError(err, locale, audience) -> { code?, message }`, used by the five portal formatters; `client.ts` gives 502/503/504/413/429 without our envelope a proper code; `ErrorBanner` hides the code. Tests: offline, TypeError, 502 HTML, unknown code, field names, customer OTP wording, no code on screen.
2. **Customer** `format.ts imageSized(url, cssPx)`, cart icon, filter chips, My Orders, checkout photos, cookie notice, pop-ups, desktop width, ₹399 fallback gone.
3. **Pop-ups and bell** `components/ui/notify.ts` (`notify`, `useNotifications`, `markAllRead`), `NotificationBell`, `ToastStack`.
4. **Admin** page by page, then a test that no page shows a technical word.
5. **Counter** shell, words, Refunds page, Back to Admin.
6. **Gate** Chromium: every page at 320, 360, 768, 1024, 1366 px has no sideways scroll and no cut-off table; load-speed test; `verify:slice3`.

Review focus: a notification must never hold customer data; a pop-up must not cover the pay button; a repeated event must not pile up; a filter that hides everything must offer "Clear"; a 12 h close must not be refused because the clock moved.
