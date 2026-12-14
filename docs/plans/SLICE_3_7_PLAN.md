# Slice 3.7 plan: Go print agent (`apps/print-agent`)

Status: APPROVED by the owner 2026-12-14 (D1 all four dependencies; D2 `windows-latest` CI job; BD-93). Sources: C2 §6.3 L476–489 (wire), C2 §9.2 L636–668 (LLD),
C2 §10.7 L842 (AT-05), L851 (AT-14), DX §4.4 L133–150 (config), OPS §3.3 L155 (govulncheck), BD-74 (slips are
rendered by the api; the agent forwards bytes), BD-R38 (binary name), RT-05, RT-06, RT-10, RT-13c.

## What already exists (do not rebuild)
- **Server side is done** (Slice 2.9, BD-74): `#84 GET /api/wss/print-agent`, Bearer device token checked
  before the upgrade; the hub claims jobs, resends unanswered ones on reconnect (15 min, cancel slips 30 min),
  settles `PRINT_ACK` / `PRINT_FAIL`, and sends `OVERLAY_SYNC`. Close codes: 1001 going away, 1008 policy, 1013
  try later, 4001 replaced by a newer connection, 4401 token revoked. The **server** sends the 20 s pings.
- **Slips are drawn by the api** (`SlipRenderer`, `payloadEscposB64`). The agent never builds ESC/POS for orders;
  it decodes Base64 and writes the bytes. It only builds its own two **test prints** (loopback UI).
- **Wire contract** `packages/contracts/src/wss.ts`: strict objects. The Go side mirrors it with
  `DisallowUnknownFields`, and a fixture test feeds the same JSON samples to both sides.
- **`tools/mock-printer`**: TCP ESC/POS printers on :9100 / :9101 with `DLE EOT` status and faults
  (PAPER_OUT, COVER_OPEN, HUNG, OFFLINE), used by the cross-language end-to-end test.

## Sub-steps (one Conventional Commit each)
| # | Scope | Proof |
|---|---|---|
| 3.7a | Go module `apps/print-agent` (`cmd/agent`, `internal/...` per C2:L638), config load + validation (DX §4.4 schema; printer IPs loopback or RFC1918 only; `ws://` only for loopback, else `wss://`), structured logs without token or payload. `pnpm agent:test` (= `go vet ./...` + `go test ./...`), `pnpm agent:vuln` (govulncheck). | config table tests |
| 3.7b | Printer pipelines: `tcp9100` writer with `DLE EOT` **4 s pre-write + 400 ms post-write** checks (RT-13c), 10 s status poller per printer, **two independent buffered workers** (`counterBillCh`, `kitchenKotCh`), fault → `PRINT_FAIL.errorCode` (TCP_REFUSED, PAPER_OUT, COVER_OPEN, TIMEOUT); **1,000-entry dedup ring** `printed_job_ids.json`, mutex + fsync + atomic rename, checked before printing and before `PRINT_ACK`. | **AT-14 (Go)**: hung KOT never delays a bill; buzzer bytes reach the printer intact; ring keeps 1,000, survives restart, drops a resent job; fault mapping per mock status byte |
| 3.7c | WSS client: Bearer header, capped jittered backoff 1–30 s, `HEARTBEAT` every 15 s (both printer states + audio), answers server pings, strict frame decode (unknown key or bad enum = drop + log type only), routes `PRINT_JOB` by `printerRole`, sends ACK/FAIL; close codes: 4401 → stop retrying and show "token revoked" in the loopback UI, 4001 → back off long, 1013 → retry later. `OVERLAY_SYNC` fans out to the overlay. | `httptest` WebSocket server: reconnect, resend dedup, revoked stop, malformed frames, cross-language fixture |
| 3.7d | Loopback UI `127.0.0.1:9191` (RT-05): Host allowlist (`127.0.0.1:9191`, `localhost:9191`) → 403, `Sec-Fetch-Site` same-origin/none only, per-boot 32-byte `X-Agent-Local-Token`, printer IPs RFC1918-only (no SSRF to public IPs), Test Print (Counter Bill) / Test Print (Kitchen KOT + buzzer), token rotation, bounded /24 `:9100` LAN scan. Token at rest via **DPAPI** (`CryptProtectData`, Windows build tag; plaintext only when `dev_plaintext_token` is set and the WSS URL is loopback). Startup check that `config.json` ACL is not world-readable (RT-10). | **AT-05** loopback: evil Host, cross-site, public printer IP → 403; DPAPI round-trip (Windows) |
| 3.7e | Signed updater (RT-06, RT-10): manifest → **Ed25519** signature + SHA-256 → strict SemVer monotonic (`errDowngradeBlocked`) → `--self-check` → swap `agent.exe`/`agent.old.exe`/`agent.new.exe` → detached relaunch `--wait-parent-pid` → exit; delete `.old` after a healthy 15 s. Runs at start and **03:30 IST** (`Asia/Kolkata` via embedded `time/tzdata`, never host TZ). Public key embedded at build (`-ldflags`); tests use a throwaway key. | **AT-05** downgrade refused; bad signature, bad hash, equal version refused; swap rollback on self-check failure |
| 3.7f | Windows-only UX: Win32 always-on-top pill (`WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW`) driven by `OVERLAY_SYNC` (RED whenever `kotPrintAlertCount > 0`), chime via `PlaySound` on embedded WAVs, mute/volume read every 15 s via the Core Audio endpoint (WASAPI) for `HEARTBEAT`. | unit tests for the severity → pill/chime state machine; **manual commissioning drill** for the window and sound (cannot run in CI) |
| 3.7g | End-to-end: `verify:slice3` gains `agent:test`, `agent:vuln`, and a step that runs the **built agent** against the built api + `tools/mock-printer`: mint a device token (SQL, hashed like the api), place a COD order through the api, Counter accepts → bill and KOT slips arrive at the right mock printer, `print_jobs` → `PRINTED`, `orders.kot_printed_at` set; KOT printer HUNG → bill still prints, KOT `PRINT_FAIL` → `KOT_PRINT_ALERT`. CI job `print-agent (Go)` on `windows-latest`. Docs: RT-05/06/10/13c rows, SECURITY_AUDIT_LOG (loopback + updater are Rule 6 surfaces), SESSION_STATE. | the gate itself; mutants per sub-step |

## Decisions needing the owner (Rule 9)
- **D1 dependencies (new, Go):** `github.com/coder/websocket` (WebSocket client; small, no CGO, context-based)
  · `golang.org/x/sys/windows` (DPAPI, Win32, ACL; official Go sub-repo) · `golang.org/x/mod/semver` (the exact
  `semver.Compare` C2:L668 names) · `golang.org/x/vuln/cmd/govulncheck` (tool only, pinned). Core Audio is
  called through `x/sys` COM vtables rather than adding `go-ole`.
- **D2 CI:** a new `print-agent (Go)` job on `windows-latest` (DPAPI and Win32 code compile and test only on
  Windows), plus the Go steps inside `verify:slice3` (pre-push).
- **D3 release signing** (`release-print-agent.yml`, `AGENT_ED25519_*` secrets) stays in **Slice 4**; 3.7 builds
  the verifier and tests it with a throwaway key.
- **D4** the overlay window and the chime are proven by a manual drill on the Counter PC (listed in the 3.8 exit
  checklist with AT-10 / K3), not in CI.

## Adversarial notes (Rule 4)
- Crash between print and ACK: the ring is fsynced **before** the ACK; a resend of the same `jobId` prints
  nothing and re-sends the ACK, so the server settles it (C2:L658).
- Crash between write and ring update: the slip may print twice on restart; acceptable and visible, never lost.
  Writing the ring first would risk a slip that never prints, which is worse for the kitchen.
- A hung printer socket must not hold the other pipeline or the WSS read loop: per-printer goroutine, deadlines
  on every dial/read/write, and a bounded channel (when full → immediate `PRINT_FAIL TIMEOUT`, never block).
- Token never in logs, URLs or the loopback page; loopback responses `Cache-Control: no-store`.
- Clock: the 03:30 IST updater uses `Asia/Kolkata` explicitly; all wire timestamps are RFC 3339 with offset.
