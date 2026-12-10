# apps/print-agent (Go) — placeholder

The Go module is created in **Slice 3.7** (requires Go installed; see `tools/preflight.ps1`).
Scope (C2 §6–§9): a Session-1 Scheduled Task on the Counter PC (ST-13) running two isolated raw
`:9100` printer goroutines (`COUNTER_BILL` 192.168.1.200, `KITCHEN_KOT` 192.168.1.201), a Win32
overlay pill, WASAPI audio, a DPAPI-protected device token, a `127.0.0.1:9191` loopback UI, and an
Ed25519-signed updater. Binary name: `nagaraju-print-agent.exe` (BD-R38). It shares only wire
formats (Print-WSS frames, ESC/POS) with the TypeScript workspace.
