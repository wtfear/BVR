# apps/print-agent (Go): ST-13 Counter PC print agent

`nagaraju-print-agent.exe` (BD-R38) runs in Session 1 on the Counter PC (C2 §9.2 L636-668). Plan:
`docs/plans/SLICE_3_7_PLAN.md` (BD-93). It shares only wire formats with the TypeScript workspace: the
Print-WSS frames of `packages/contracts/src/wss.ts` and raw ESC/POS bytes. The api draws every order slip
(BD-74); the agent forwards `payloadEscposB64` to the right printer.

| Sub-step | Package | State |
|---|---|---|
| 3.7a | `internal/config` (DX §4.4 config.json, strict), `cmd/agent` (`--version`, `--check-config`) | done |
| 3.7b | `internal/printer` (two isolated pipelines), `internal/printer/tcp9100` (DLE EOT, RT-13c), `internal/printer/dedup` (1,000-entry ring) | done |
| 3.7c | `internal/wss` (frame codec on the shared fixture, client: bearer dial, heartbeat 15 s, watchdog, close codes, backoff), run loop in `cmd/agent` (dev token) | done |
| 3.7d1 | `internal/secure` (DPAPI user scope, RT-10 ACL check), `--protect-token`, token rule | done |
| 3.7d2 | `internal/loopback` (127.0.0.1:9191: status, Test Print ×2, printer addresses, LAN scan, token rotation), `internal/printer/scan`, `cmd/agent/control.go` | done |
| 3.7e | `internal/updater` (signed manifest BD-95, SemVer no-downgrade, SHA-256, `--self-check`, swap with rollback, `--wait-parent-pid` relaunch, 03:30 IST) | done |
| 3.7f | `internal/overlay` (pill and sound state machine, generated WAVs, BD-96), `internal/win32` (top-most no-activate pill, `PlaySound`, Core Audio mute/volume), `cmd/agent/alerts.go` | done |
| 3.7g | Built agent E2E in `verify:slice3` (`apps/api/test/print-agent.e2e.pg16.test.ts`, BD-97), Go in the CI `pg16` job | done |

```powershell
pnpm agent:test    # go vet + go test (apps/print-agent)
pnpm agent:vuln    # govulncheck, pinned as a go.mod tool
```

Dev config (DX §4.4): `ws://127.0.0.1:3000/api/wss/print-agent`, printers on `127.0.0.1:9100` / `:9101`
(`tools/mock-printer`). Printer IPs must be loopback or private LAN (RT-05); a plaintext token is accepted
only with a loopback `ws://` URL (RT-10).
