# Printer setup and verification (Go Print Agent)

For: the owner, commissioning staff and developers. Written 2026-12-15 against Slice 3 (`e62ab5c`).
Sources: C2 §9.2 L636–668, C2 §6.3 L476–489, BD-93…BD-97, `docs/plans/SLICE_3_EXIT_CHECKLIST.md`.
Every flag, field, port, route and button below was read from the code. If the code changes, this guide must change with it.

All IP addresses, host names and tokens here are **placeholders**. Never write a real token into this file, a ticket or a chat.

---

## 1. How Printer Routing Works (Quick Mental Model)

The api draws every slip as raw ESC/POS bytes. The agent never decides what a slip says. It only takes each job
from the print hub (`/api/wss/print-agent`) and sends it to the printer for the job's **role**.

```
 Counter clicks "Accept & Print KOT"                Counter clicks a rider chip under
 (event COUNTER_ACCEPT)                             "Assign Rider & Print Bill" (ASSIGN_RIDER_DISPATCH)
            │                                                   │
            ▼                                                   ▼
   print job KOT_SLIP                                  print job ORDER_BILL
   role KITCHEN_KOT                                    role COUNTER_BILL
            │                                                   │
            ▼                                                   ▼
 kitchen_kot_ip:kitchen_kot_port                     counter_bill_ip:counter_bill_port
 3 beeps (ESC B), NO customer name/phone/address     0 beeps, "DIRECT DELIVERY - TAX INVOICE"
 header "DIRECT DELIVERY KOT"
```

| Event | Job type | Printer role | config.json fields | Buzzer | Content |
|---|---|---|---|---|---|
| `COUNTER_ACCEPT` | `KOT_SLIP` | `KITCHEN_KOT` | `kitchen_kot_ip` + `kitchen_kot_port` | 3 beeps | Items only. No prices, no phone (BD-R22/R23) |
| `ASSIGN_RIDER_DISPATCH` | `ORDER_BILL` | `COUNTER_BILL` | `counter_bill_ip` + `counter_bill_port` | 0 beeps | Tax invoice |
| Kitchen cancel (E25) | `KOT_CANCEL_SLIP` | `KITCHEN_KOT` | kitchen fields | buzzer | "CANCELLED - STOP COOKING!" |

**Isolated pipelines (AT-14).** The agent runs two independent pipelines, one per role (`COUNTER_BILL`, `KITCHEN_KOT`).
A hung or unplugged kitchen printer never delays the bill: the bill keeps printing while the KOT fails and the Counter
gets a RED `KOT_PRINT_ALERT`.

**The one legitimate exception.** A kitchen slip on the **Counter** printer is correct only when it prints the line
`Copy: FALLBACK ON COUNTER - WALK TO KITCHEN` (E26, a Counter-chosen fallback). Any other KOT on the Counter printer,
or any bill on the kitchen printer, means the addresses are swapped (see Part C).

---

## 2. Part A — Verify Right Now Without Physical Printers (Windows Dev PC + `tools/mock-printer`)

Ports used on the dev PC:

| What | Address |
|---|---|
| PostgreSQL 16 (Docker) | `127.0.0.1:5433` (BD-20: native PG holds 5432) |
| api (`pnpm dev:api`) | `http://127.0.0.1:3000`, print hub `ws://127.0.0.1:3000/api/wss/print-agent` |
| web (Vite) | `http://localhost:5173` |
| mock Counter printer | `127.0.0.1:9101` (this guide; the mock's own default is 9100) |
| mock Kitchen printer | `127.0.0.1:9102` (this guide; the mock's own default is 9101) |
| agent loopback page | `http://127.0.0.1:9191` |

Run every command from the repository root in PowerShell. Each numbered step uses its own terminal window where
it says "leave it running".

### Step A1. Build and start the two mock printers (terminal 1, leave it running)

```powershell
pnpm exec tsc -b tools/mock-printer
```

```powershell
node tools/mock-printer/dist/cli.js --counter-port 9101 --kitchen-port 9102
```

Expected first line (one JSON object per line):

```
{"event":"LISTENING","ports":{"COUNTER_BILL":9101,"KITCHEN_KOT":9102}}
```

After this, every paper cut prints one line: `{"event":"SLIP","role":"…","beeps":n,"text":"…"}`.
`role` is the printer that **received** the bytes. That is the routing proof.

### Step A2. Start Postgres, the api and the web app

1. Database (needs Docker Desktop). One-time setup of `.env` files, migrations and seed is in DX §4–5
   (`docs/05_DEVEX_LOCAL_SETUP.md`). On this box the port in `apps/api/.env` (`DATABASE_URL`) and
   `packages/db/.env` (`MIGRATOR_DATABASE_URL`) must be `5433`, not the example's `5432`.

   ```powershell
   pnpm db:up
   ```

   ```powershell
   pnpm db:migrate
   ```

   ```powershell
   pnpm db:seed
   ```

   Do **not** run `pnpm db:reset` without the owner's OK: it wipes the dev database volume.
2. api (terminal 2, leave it running):

   ```powershell
   pnpm dev:api
   ```

3. web (terminal 3, leave it running):

   ```powershell
   pnpm --filter @bvr/web dev
   ```

### Step A3. Mint a device token in Admin

1. Open `http://localhost:5173/staff/login` and sign in as the seeded ADMIN account (mobile and dev PIN: see DX §5.3,
   `docs/05_DEVEX_LOCAL_SETUP.md`). Finish any PIN-change or second step the page asks for.
2. Go to `http://localhost:5173/admin/staff` and choose the sub-tab **Print-Agent Machine Tokens (#78/#79)**.
3. Keep the label `ST-13 Counter Print-Agent` (or type your own) and click **+ Mint Token (#78)**.
4. Click **Copy Token**. The token is shown **once only**: the server keeps only its SHA-256.

The token is 43 characters of `A-Z a-z 0-9 - _`. The agent accepts 32–256 characters of `A-Z a-z 0-9 . _ ~ -`.

**How the agent gets the token.** There are two ways, and the agent picks by what config.json holds:

| Where | Field | Allowed when |
|---|---|---|
| Dev PC | `dev_plaintext_token` | Only with a loopback `ws://` `wss_url` (`127.0.0.1`, `::1` or `localhost`). Anything else is refused at start (RT-10). |
| Counter PC | `device_api_token_dpapi_b64` | Always. Made with `--protect-token` (Part B, step B3). Decrypts only for the Windows user who made it. |

On the dev PC use `dev_plaintext_token`. The loopback page then shows `(dev token)` next to the version, and
**Rotate token** answers "This agent uses a development token: edit config.json instead."

### Step A4. Build and start the Go Print Agent (terminal 4, leave it running)

Build into a dev folder outside the repo. The agent also writes its `printed_job_ids.json` (the 1,000-entry
de-duplication ring) next to the config file.

```powershell
$dev = Join-Path $env:TEMP 'bvr-agent-dev'; New-Item -ItemType Directory -Force $dev | Out-Null
```

```powershell
go -C apps/print-agent build -o "$env:TEMP\bvr-agent-dev\nagaraju-print-agent.exe" ./cmd/agent
```

Write `config.json`. Paste your minted token in place of the placeholder. The file must be **ASCII or UTF-8 without a
BOM**. Windows PowerShell 5.1 `-Encoding utf8` adds a BOM that the strict JSON reader rejects, so use `ascii`:

```powershell
@'
{
  "wss_url": "ws://127.0.0.1:3000/api/wss/print-agent",
  "counter_bill_ip": "127.0.0.1",
  "counter_bill_port": 9101,
  "kitchen_kot_ip": "127.0.0.1",
  "kitchen_kot_port": 9102,
  "device_api_token_dpapi_b64": "",
  "dev_plaintext_token": "PASTE_THE_MINTED_TOKEN_HERE_xxxxxxxxxxxxxxxx",
  "update_manifest_url": "",
  "agent_ed25519_public_key": ""
}
'@ | Set-Content -Encoding ascii "$env:TEMP\bvr-agent-dev\config.json"
```

config.json is strict: an unknown key, trailing data or a bad value is an error that names the field and never
echoes the token. Check it, then start the agent:

```powershell
& "$env:TEMP\bvr-agent-dev\nagaraju-print-agent.exe" --config "$env:TEMP\bvr-agent-dev\config.json" --check-config
```

Expected: `config OK`.

```powershell
& "$env:TEMP\bvr-agent-dev\nagaraju-print-agent.exe" --config "$env:TEMP\bvr-agent-dev\config.json"
```

Expected log lines (slog text format), among others:

```
level=WARN msg="config.json is readable by other users; fine for dev, not for the Counter PC" ...
level=INFO msg="loopback page" url=http://127.0.0.1:9191
level=INFO msg="print hub connected"
```

The WARN is expected on a dev PC. On the Counter PC (DPAPI token) the same condition is fatal (Part B, step B4).

All agent flags:

| Flag | Default | Meaning |
|---|---|---|
| `--config <path>` | `%ProgramData%\NagarajuPrintAgent\config.json` | config file |
| `--check-config` | off | validate config.json, print `config OK`, exit 0 |
| `--version` | off | print the version, exit 0 |
| `--ui-port <n>` | `9191` | loopback page port on 127.0.0.1 (`0` = any free port, `-1` = off) |
| `--protect-token` | off | read one token line from stdin, print its DPAPI blob (Part B) |
| `--self-check`, `--wait-parent-pid <pid>` | off | used by the self-updater only |

Exit codes: `0` stopped cleanly (or `--version` / `--check-config` OK) · `1` bad config or start-up failure ·
`2` bad flags · `3` the server rejected the device token (mint a new one).

### Step A5. Test Print from the loopback page

Open `http://127.0.0.1:9191` (exactly this, or `http://localhost:9191`: any other host name is refused with 403 as a
DNS-rebinding guard). The **Status** section should show `Server: connected` and both printers with their addresses.
Each printer's **State** starts as `OFFLINE` (unknown) and becomes `ONLINE` after the agent's first health check;
the agent checks each printer every 10 s and the page refreshes every 10 s.

1. Click **Test Print (Counter Bill)**. The page says `Test slip printed.` Terminal 1 shows exactly one line with
   `"role":"COUNTER_BILL"` and `"beeps":0`:

   ```
   {"event":"SLIP","role":"COUNTER_BILL","beeps":0,"text":"TEST PRINT\nCOUNTER BILL printer\nNagaraju Print Agent 0.0.0-dev\n…"}
   ```

2. Click **Test Print (Kitchen KOT + Buzzer)**. Terminal 1 shows exactly one line with `"role":"KITCHEN_KOT"` and
   `"beeps":3`:

   ```
   {"event":"SLIP","role":"KITCHEN_KOT","beeps":3,"text":"TEST PRINT\nKITCHEN KOT printer\nNagaraju Print Agent 0.0.0-dev\n…"}
   ```

**Pass:** the name printed on the slip (`COUNTER BILL printer` / `KITCHEN KOT printer`) matches the `role` that
received it. Test prints are made locally by the agent; they never reach the server or the database.

### Step A6. Real order: KOT to Kitchen only, bill to Counter only

The store must be open: the seed schedules lunch 11:30–15:30 IST and dinner 18:30–00:30 IST.

1. Place an order at `http://localhost:5173/`. For COD use the seeded returning (COD-eligible) test customer from DX §5.3
   (it has a saved address). With `WA_ADAPTER=mock`, any WhatsApp code the flow sends can be read at
   `http://127.0.0.1:3000/api/dev/mock-wa` (development only).
2. Sign in to `http://localhost:5173/counter` as the seeded COUNTER account (DX §5.3) and click
   **Accept & Print KOT** on the new order. Terminal 1 shows **one** new line:

   ```
   {"event":"SLIP","role":"KITCHEN_KOT","beeps":3,"text":"…DIRECT DELIVERY KOT…NO PRICES / NO PHONE - DIRECT DELIVERY ONLY…"}
   ```

   Check by eye that `text` holds **no** customer phone number, name or address.
3. On the same order, under **Assign Rider & Print Bill:**, click the chip of the seeded on-duty rider.
   Terminal 1 shows **one** new line:

   ```
   {"event":"SLIP","role":"COUNTER_BILL","beeps":0,"text":"…DIRECT DELIVERY - TAX INVOICE…"}
   ```

**Pass:** exactly two slips in total, in this order: `KITCHEN_KOT` with 3 beeps, then `COUNTER_BILL` with 0 beeps.
No duplicate lines.

**Optional AT-14 check on the dev PC.** On the loopback page, under **Printer addresses**, set **Kitchen KOT** to
`127.0.0.1` port `9109` (nothing listens there) and click **Save address**. Place and accept a new order, then
dispatch it: the bill still prints on `COUNTER_BILL` at once, the KOT fails (`TCP_REFUSED`) and the Counter shows the
KOT print alert. Set the kitchen back to port `9102` afterwards. The change is saved to config.json and takes effect
without a restart.

### Step A7. Optional one-command proof: the automated built-agent E2E

The same checks, automated (BD-97): the real Go binary against the api's print hub and `tools/mock-printer`, three
scenarios (COD KOT then bill; hung kitchen printer, the bill prints in under 3 s and the KOT raises
`KOT_PRINT_ALERT`; restart resend prints each job exactly once). It needs Postgres up (`pnpm db:up`) but not the
api or web servers.

```powershell
go -C apps/print-agent build -o "$env:TEMP\bvr-agent-e2e.exe" ./cmd/agent ; pnpm exec tsc -b tsconfig.build.json ; $env:BVR_PG_PORT = '5433' ; $env:BVR_AGENT_EXE = "$env:TEMP\bvr-agent-e2e.exe" ; pnpm exec vitest run -c vitest.pg16.config.mjs apps/api/test/print-agent.e2e.pg16.test.ts
```

Expected: `3 passed`. Without `BVR_AGENT_EXE` the suite is skipped, not passed. `pnpm verify:slice3` runs the same
test as its "E2E: built Go print agent" step.

---

## 3. Part B — Connect & Verify Real LAN Thermal Printers (Restaurant Install Day)

Placeholders used below: Counter printer `192.168.1.50`, Kitchen printer `192.168.1.51`, Counter PC Windows user
`CounterUser`, server `wss://api.example.com/api/wss/print-agent`. Replace them with the real values **on the PC
only**, never in Git.

### Step B1. Prerequisites

- [ ] Two ESC/POS thermal printers with Ethernet (raw TCP port **9100**), each with its own cable to the restaurant
      router or switch.
- [ ] Both printers on the **same subnet** as the Counter PC (for example all on `192.168.1.x/24`).
- [ ] A **DHCP static reservation** on the router for each printer (by MAC address), so the IPs never change after a
      power cut. The agent accepts only IPv4 on loopback or private LAN (`10/8`, `172.16/12`, `192.168/16`), RT-05.
- [ ] The Counter PC can reach both printers:

  ```powershell
  Test-NetConnection 192.168.1.50 -Port 9100
  ```

  ```powershell
  Test-NetConnection 192.168.1.51 -Port 9100
  ```

  Both must show `TcpTestSucceeded : True`.
- [ ] A label on each printer box: **COUNTER BILL** and **KITCHEN KOT**.
- [ ] The agent exe copied to a folder the Counter user can write (the self-updater replaces the exe in place). The
      installer and the Task Scheduler auto-start are Slice 4 items.

### Step B2. Lock down the config folder (RT-10), as an administrator

The agent's config folder is `%ProgramData%\NagarajuPrintAgent`. By default every local user can read
`%ProgramData%`. With a DPAPI token the agent **refuses to start** if `Everyone`, `Authenticated Users` or
`BUILTIN\Users` can read config.json.

Run in an **administrator** PowerShell. Replace `CounterUser` with the Counter PC's Windows user:

```powershell
$dir = Join-Path $env:ProgramData 'NagarajuPrintAgent'; New-Item -ItemType Directory -Force $dir | Out-Null
```

```powershell
icacls "$env:ProgramData\NagarajuPrintAgent" /inheritance:r /grant:r "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" "CounterUser:(OI)(CI)M"
```

This leaves only SYSTEM, Administrators and the Counter user on the folder, and every file created in it inherits
that. The agent rewrites config.json atomically (temp file in the same folder, then rename) when you save a printer
address or rotate the token, so the folder-level grant keeps the ACL correct after each change.

### Step B3. Protect the production token with `--protect-token` (Windows DPAPI)

Run as **the Counter Windows user** (not another admin account): a DPAPI blob opens only for the Windows user who made
it.

1. In Admin (`/admin/staff` → **Print-Agent Machine Tokens (#78/#79)**), mint a token labelled for this PC and click
   **Copy Token**.
2. Turn the clipboard into a DPAPI blob without typing the token into the shell history:

   ```powershell
   Get-Clipboard | & .\nagaraju-print-agent.exe --protect-token
   ```

   It prints one Base64 line (the blob). A malformed token prints
   `the token must be 32-256 characters of A-Z a-z 0-9 . _ ~ -` and exits 1.
3. Clear the clipboard:

   ```powershell
   Set-Clipboard -Value ' '
   ```

4. Write `%ProgramData%\NagarajuPrintAgent\config.json` (as the Counter user, ASCII, no BOM). Put the blob in
   `device_api_token_dpapi_b64` and leave `dev_plaintext_token` empty (a plaintext token is refused with a `wss://`
   URL):

   ```json
   {
     "wss_url": "wss://api.example.com/api/wss/print-agent",
     "counter_bill_ip": "192.168.1.50",
     "counter_bill_port": 9100,
     "kitchen_kot_ip": "192.168.1.51",
     "kitchen_kot_port": 9100,
     "device_api_token_dpapi_b64": "PASTE_THE_BASE64_BLOB_HERE",
     "dev_plaintext_token": "",
     "update_manifest_url": "",
     "agent_ed25519_public_key": ""
   }
   ```

   For a signed release build (Slice 4.8, BD-118) set `update_manifest_url` to
   `https://github.com/wtfear/BVR/releases/latest/download/latest.json` and leave `agent_ed25519_public_key` empty:
   the release key is built into `agent.exe`. Empty `update_manifest_url` means self-update is off (dev builds).

### Step B4. Verify the ACL (RT-10) and start the agent

```powershell
icacls "$env:ProgramData\NagarajuPrintAgent\config.json"
```

**Pass:** the list shows only `NT AUTHORITY\SYSTEM`, `BUILTIN\Administrators` and the Counter user (each marked
`(I)`, inherited). **Fail:** any line with `Everyone`, `BUILTIN\Users` or `NT AUTHORITY\Authenticated Users`. Fix it
with step B2, then reset the file to inherit from the folder:

```powershell
icacls "$env:ProgramData\NagarajuPrintAgent\config.json" /reset
```

Then, as the Counter user:

```powershell
.\nagaraju-print-agent.exe --check-config
```

```powershell
.\nagaraju-print-agent.exe
```

The default `--config` is `%ProgramData%\NagarajuPrintAgent\config.json`. A wrong ACL stops the agent with
`refusing to start: acl: <SID> can read the file; run the commissioning icacls step (RT-10)`.
Expected instead: `msg="print hub connected"`.

### Step B5. Find the printer IPs with the bounded LAN scan

Use this if you do not know the printers' IPs yet, or to confirm the reservations.

1. Open `http://127.0.0.1:9191` on the Counter PC.
2. If the config still has guessed addresses, first save one address in the right subnet (for example **Kitchen KOT**
   `192.168.1.51` port `9100`, **Save address**): the scan covers the `/24` subnets of the two configured printer
   addresses (at most two subnets, private or loopback only).
3. Click **Scan the LAN for printers**. It asks every host in those subnets for printer status (DLE EOT) on port
   `9100`, 32 at a time, for up to a minute. Each answer is listed as `IP (status)`, for example
   `192.168.1.50 (ONLINE)`. Status can be `ONLINE`, `PAPER_OUT`, `COVER_OPEN` or `OFFLINE`.
4. The scan does **not** tell you which printer is which. Step B6 does.

### Step B6. Be 100% sure Counter and Kitchen are not swapped

On `http://127.0.0.1:9191`, with someone standing at each printer:

1. Under **Printer addresses**, choose **Counter Bill**, enter the Counter printer's IP, port `9100`, **Save address**.
   Repeat with **Kitchen KOT** and the Kitchen printer's IP.
2. Click **Test Print (Counter Bill)**.
   - [ ] Paper comes out of the box labelled **COUNTER BILL**, and the slip reads `COUNTER BILL printer`.
   - [ ] **No** beep.
   - [ ] Nothing comes out of the kitchen printer.
3. Click **Test Print (Kitchen KOT + Buzzer)**.
   - [ ] Paper comes out of the box labelled **KITCHEN KOT**, and the slip reads `KITCHEN KOT printer`.
   - [ ] **Three** beeps.
   - [ ] Nothing comes out of the counter printer.
4. Run one real order end to end, as in Part A step A6: **Accept & Print KOT** prints only in the kitchen (3 beeps, no
   phone number on the slip). The rider chip under **Assign Rider & Print Bill:** prints only at the counter
   (`DIRECT DELIVERY - TAX INVOICE`).
5. Power-cycle both printers and the router, wait two minutes, and repeat steps 2 and 3. This proves the DHCP
   reservations hold.

**Pass:** all boxes ticked. If paper comes out of the wrong box, swap the two addresses on the page and repeat from
step 2.

### Step B7. Manual drills M1–M3 (SLICE_3_EXIT_CHECKLIST §2)

Record date, tester and result for each drill. A drill passes only when every line passes.

**M1. Counter alert pill over Petpooja (BD-96)**

| # | Do | Pass when |
|---|---|---|
| M1.1 | Open Petpooja full screen, start the agent, no pending orders | No pill is shown (hidden at zero) |
| M1.2 | Place a test order, do not accept it | The pill appears top-right, above Petpooja |
| M1.3 | Keep typing in Petpooja while the pill appears and updates | The pill **never** takes the keyboard focus; no keystroke is lost |
| M1.4 | Stand 2 m from the screen | AMBER and RED pill text is readable |
| M1.5 | Accept and finish the order | The pill hides again |

**M2. Chime, 20 s KOT alarm, Windows mute detection (BD-96)**

| # | Do | Pass when |
|---|---|---|
| M2.1 | Place a new order | A soft chime plays once |
| M2.2 | Make a KOT fail (M3 below, or point Kitchen KOT at an unused address) and accept an order | The loud alarm plays, and repeats about every 20 s while the KOT stays unprinted |
| M2.3 | Get the KOT printed (fix the printer) | The alarm stops |
| M2.4 | With the pill showing, mute Windows sound | Within about 15 s the pill adds `SOUND MUTED`, and the Counter's printer health shows the agent's audio as muted (`audioMuted`) |
| M2.5 | Unmute and set Windows volume below 70 % | The pill shows `VOLUME n%` instead |
| M2.6 | Set the volume back to 70 % or more | The warning goes |

The mute and volume warnings are shown only while the pill is visible (there is something pending).

**M3. AT-14 on real printers: pull the kitchen LAN cable mid-shift**

| # | Do | Pass when |
|---|---|---|
| M3.1 | During a test session, unplug the **kitchen** printer's network cable | Within about 20 s the 9191 page shows the Kitchen KOT printer not `ONLINE` |
| M3.2 | Accept a test order (**Accept & Print KOT**) | The KOT does not print. The Counter shows the KOT print alert and the pill turns **RED** with the alarm (M2.2) |
| M3.3 | Dispatch the same order (rider chip) | The **bill prints on the counter printer at once**, not delayed by the kitchen failure |
| M3.4 | Plug the kitchen cable back in, wait for `ONLINE` on the 9191 page, then **Test Print (Kitchen KOT + Buzzer)** | The kitchen printer prints and beeps 3 times |

---

## 4. Part C — Troubleshooting Quick Reference

| Symptom | Likely cause | Fix |
|---|---|---|
| Bills print in the kitchen and KOTs at the counter | `counter_bill_ip` and `kitchen_kot_ip` swapped | On `http://127.0.0.1:9191` swap the two addresses (**Save address**), then redo Part B step B6. A KOT at the counter is correct only if it says `Copy: FALLBACK ON COUNTER - WALK TO KITCHEN` (E26). |
| Agent exits with code `3`; log `device token rejected; pair the agent again` | The token was revoked or rotated in Admin, or minted on another server | Mint a new token in Admin, then either **Rotate token** on the 9191 page (the agent tries it with the server first and saves it encrypted only if accepted) or redo step B3. Revoke the old token in Admin. |
| `refusing to start: acl: <SID> can read the file; run the commissioning icacls step (RT-10)` | config.json readable by Everyone, Users or Authenticated Users | Part B step B2, then `icacls …\config.json /reset`, then check with step B4. |
| `device token: … run --protect-token as the Counter user` | The DPAPI blob was made by another Windows user, or on another PC | Run step B3 again **as the Counter Windows user** on this PC. |
| `config: dev_plaintext_token is allowed only with a loopback ws:// wss_url; use the DPAPI token` | A plaintext token with a remote `wss://` server | Empty `dev_plaintext_token`; use `device_api_token_dpapi_b64` (step B3). |
| `config: …` error at start, or `--check-config` fails | Typo, unknown key, BOM, or an IP outside the private LAN | Read the field named in the error. Save the file as ASCII (no BOM). IPs must be `10.x`, `172.16–31.x` or `192.168.x`. |
| Pill shows `SOUND MUTED` or `VOLUME n%` | Windows is muted, or the volume is below 70 % | Unmute and raise the volume on the Counter PC. The warning clears within about 15 s. |
| Pill RED, alarm every 20 s, Counter shows a KOT print alert | Kitchen printer hung, offline, out of paper or cover open | Check the kitchen printer (power, paper, cover, cable). The 9191 page shows its state. Once it is `ONLINE`, use **Test Print (Kitchen KOT + Buzzer)**, then deal with the alerted KOT on the Counter. Bills keep printing meanwhile (AT-14). |
| Pill says `Print agent cannot reach the server` | No hub connection for 30 s or more (Internet down, server down, wrong `wss_url`) | Check the Internet connection and `wss_url`. The agent reconnects by itself with back-off. |
| Test Print says `Not printed: TCP_REFUSED` or `Not printed: TIMEOUT` | Wrong IP or port, printer off, or something blocking outbound TCP `9100` | `Test-NetConnection <printer-ip> -Port 9100`. Windows Firewall allows outbound by default; check any third-party security software for a rule blocking port 9100. Check the DHCP reservation. |
| `http://127.0.0.1:9191` does not open | Agent not running, port 9191 taken (log `loopback page not started`), or `--ui-port -1` | Loopback traffic is not filtered by Windows Firewall. Find what holds the port: `Get-NetTCPConnection -LocalPort 9191`. Printing works without the page. |
| The 9191 page returns 403 | Opened by another name (for example the PC's LAN IP or host name) | Use exactly `http://127.0.0.1:9191` or `http://localhost:9191` on the Counter PC itself. |
| A slip printed twice | Should not happen: the agent keeps the last 1,000 printed job IDs in `printed_job_ids.json` | Do not delete that file while the agent runs. Report it with the agent log. |
