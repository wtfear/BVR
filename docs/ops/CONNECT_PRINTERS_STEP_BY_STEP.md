# Connect the Restaurant Printers: Step by Step

For: the owner, on install day at the restaurant. Written 2026-12-16.
This is the short, ordered checklist. Every detail and every error message is in
[PRINTER_SETUP_AND_VERIFICATION.md](PRINTER_SETUP_AND_VERIFICATION.md) (Part B and Part C).

**Values in this guide are examples.** `192.168.1.50`, `192.168.1.51` and `CounterUser` must be replaced with the real
values **on the Counter PC only**. Never put a printer token in Git, a chat or a screenshot.

---

## What you need

| Item | Notes |
|---|---|
| 2 thermal printers with an **Ethernet (LAN) port** | ESC/POS, 80 mm. One for the **counter bill**, one for the **kitchen KOT** |
| 2 LAN cables + a free port on the router (or a small switch) | Printers must be on the same network as the Counter PC |
| The Counter PC (Windows 10/11) | With a normal Windows user for the counter, for example `CounterUser` |
| Router admin login | To fix the printers' IP addresses |
| Admin login for https://order.bangaruvakili.in/admin | To create the printer token |
| The print agent program `nagaraju-print-agent.exe` | Step 4 says how to get it |

What the two printers do:

| Printer | Prints | When | Beeps |
|---|---|---|---|
| **Counter Bill** | The customer bill (tax invoice) | Counter assigns a rider (**Assign Rider & Print Bill**) | No |
| **Kitchen KOT** | The kitchen order ticket (items only, no customer phone) | Counter accepts the order (**Accept & Print KOT**) | 3 beeps |

---

## Step 1. Connect the printers to the network

1. Plug each printer into the router (or switch) with a LAN cable and switch it on.
2. Load paper in both.
3. Stick a label on each: **COUNTER BILL** and **KITCHEN KOT**. Keep the kitchen one in the kitchen.

## Step 2. Find each printer's IP address

Print the printer's **self-test page**. On most thermal printers: switch it off, hold the **FEED** button, switch it on,
and let go after it starts printing. The page shows the IP address (for example `192.168.1.50`).

Write down:

- Counter Bill printer IP: `______________`
- Kitchen KOT printer IP: `______________`

If the self-test page shows no IP, skip to Step 8 later: the agent can scan the network.

## Step 3. Fix the IP addresses on the router (so they never change)

After a power cut a router may give a printer a different address, and printing would stop.

1. Open the router's admin page (often `http://192.168.1.1` or `http://192.168.0.1`; it is printed under the router).
2. Find **DHCP** → **Address Reservation** (also called **Static Lease** or **IP & MAC Binding**).
3. Add both printers (choose them from the connected-devices list) with their current IPs. Save.

The printer IPs must start with `192.168.`, `10.` or `172.16.`–`172.31.`; the agent refuses any other address.

Check from the Counter PC that both printers answer (PowerShell, one at a time):

```powershell
Test-NetConnection 192.168.1.50 -Port 9100
```

```powershell
Test-NetConnection 192.168.1.51 -Port 9100
```

Both must show `TcpTestSucceeded : True`. If not: check the cable, the power, and the IP.

## Step 4. Copy the agent and the install script to the Counter PC

You need two files on a USB stick:

- `nagaraju-print-agent.exe`, the print agent. **Until signed releases are set up (Slice 4.8)**, build it on the
  development PC in the BVR folder:

  ```powershell
  go -C apps/print-agent build -o "$env:USERPROFILE\Desktop\nagaraju-print-agent.exe" ./cmd/agent
  ```

- `install-agent.ps1`, from the BVR folder `infra\counter\install-agent.ps1`.

On the Counter PC copy both into one folder, for example `C:\Setup`.

## Step 5. Install (administrator, once)

Open **PowerShell as administrator** (Start → type PowerShell → right-click → **Run as administrator**). Replace
`CounterUser` with the counter's Windows user name:

```powershell
cd C:\Setup
```

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\install-agent.ps1 -Machine -CounterUser CounterUser -AgentExe .\nagaraju-print-agent.exe
```

It does, and prints a line for each:

- `C:\NagarajuPrintAgent\agent.exe`, in a folder only Windows, administrators and the counter user can use (the
  counter user may change it so the agent can update itself).
- The settings folder `C:\ProgramData\NagarajuPrintAgent`, locked the same way (RT-10).
- A Windows Defender exclusion for `C:\NagarajuPrintAgent` (the self-update downloads and runs the new agent there).
- The scheduled task **Nagaraju Print Agent**: starts the agent when the counter user signs in, on their screen
  (the alert pill and alarm need it), and restarts it within a minute if it ever stops with an error.

It ends with `Installed print agent … for CounterUser.` Running it again is safe. Close the administrator PowerShell.

## Step 6. Create the printer token in Admin

1. Sign in at https://order.bangaruvakili.in/admin and open **Staff** (`/admin/staff`).
2. Find **Print-Agent Machine Tokens (#78/#79)**.
3. In **Print-Agent Host Label** type a name for this PC, for example `Counter PC 1`. Click **Mint Token (#78)**.
4. Click **Copy Token**. The token is shown **only once**. Do not paste it anywhere; the next step reads it from the
   clipboard.

## Step 7. Save the token and the printer addresses (as the counter user)

Sign in to Windows **as the counter user** and open a normal PowerShell (not administrator). The token is encrypted
for this Windows user only, so this step must be done as the counter user. Use the two IPs from Step 2:

```powershell
cd C:\Setup
```

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\install-agent.ps1 -User -CounterBillIp 192.168.1.50 -KitchenKotIp 192.168.1.51
```

It reads the token from the clipboard, encrypts it, **clears the clipboard**, writes
`C:\ProgramData\NagarajuPrintAgent\config.json`, and checks it (`config OK`). The token is never shown on screen.
Running it again needs `-Force` (it will not overwrite a working config by accident).

Copy-paste mistakes it catches: an empty clipboard, a token that is not a printer token, a printer IP that is not on
the local network, and the same address for both printers.

## Step 8. Start the agent and test both printers

1. Sign out of Windows and sign in again as the counter user. The agent starts by itself (a console window opens;
   leave it open, minimised). After a few seconds its log shows `print hub connected`.
2. On the Counter PC open **http://127.0.0.1:9191** (exactly this address).
3. If you did not find the IPs in Step 2: click **Scan the LAN for printers**, wait up to a minute, and note the IPs
   it lists. Then under the printer addresses choose **Counter Bill** or **Kitchen KOT**, type the IP, port `9100`,
   and click **Save address** for each.
4. With one person standing at each printer:
   - Click **Test Print (Counter Bill)**. Paper must come out of the **COUNTER BILL** printer only, with no beep.
   - Click **Test Print (Kitchen KOT + Buzzer)**. Paper must come out of the **KITCHEN KOT** printer only, with
     **3 beeps**.
5. Wrong printer? The two addresses are swapped: swap them on the 9191 page (**Save address**) and test again.

Only one agent runs at a time: if you start `agent.exe` by hand while it is already running, the second copy logs
`another print agent is already running for this config; exiting` and closes (BD-119).

## Step 9. Sign in automatically after a power cut (Autologon, RT-06)

After a power cut the PC must reach the counter user's desktop with nobody at the keyboard, or the agent never starts.
Microsoft's **Sysinternals Autologon** does this and stores the password encrypted (not in plain text).

1. Download Autologon from Microsoft: https://learn.microsoft.com/sysinternals/downloads/autologon
2. Run `Autologon64.exe` as administrator. Enter the counter user's name, `.` as the domain (a local account) and
   their Windows password. Click **Enable**.
3. In the PC's BIOS/UEFI set **Restore on AC power loss** (also called **AC Back** or **After Power Failure**) to
   **Power On**, so the PC switches itself on when power returns. The menu name differs by maker.

Keep the counter user a normal (not administrator) account: anyone at the counter can use the desktop.

## Step 10. One real order end to end

1. Make sure the Counter screen is paired (Admin → `/admin/staff` → pairing code → `/pair` on the Counter PC).
2. Place a test order (cash on delivery is easiest) from a phone.
3. On the Counter screen click **Accept & Print KOT**: the KOT prints in the **kitchen** with 3 beeps and **no**
   customer phone or address.
4. Click a rider under **Assign Rider & Print Bill**: the bill prints at the **counter**, headed
   `DIRECT DELIVERY - TAX INVOICE`.

## Step 11. Power-cut drill (AT-06, RT-06)

Do this with the store closed and one test order ready on a phone.

1. Note the time. Switch off the **mains** to the Counter PC, both printers and the router together (pull the plugs or
   use the switchboard), as a real power cut would.
2. Wait one minute, then switch the power back on. **Do not touch the keyboard or mouse.**
3. Write down when each of these happens:
   - [ ] The PC switches itself on (BIOS setting from Step 9).
   - [ ] Windows signs the counter user in by itself (Autologon).
   - [ ] The agent window opens and shows `print hub connected`.
   - [ ] On http://127.0.0.1:9191 both printers show `ONLINE`.
4. Place the test order and accept it on the Counter: the KOT prints in the kitchen (3 beeps), then assign a rider:
   the bill prints at the counter.

**Pass:** printing works again within a few minutes of power returning (router and PC boot time), with nobody signing
in. Record the date, the times above and who did it in `docs/plans/SLICE_3_EXIT_CHECKLIST.md` drill **M5**.
If the PC stays off, fix the BIOS setting; if it stops at the sign-in screen, redo Autologon (Step 9).

---

## Final checklist

- [ ] Both printers labelled, on LAN, with reserved IPs (Step 3)
- [ ] `Test-NetConnection … -Port 9100` succeeds for both
- [ ] Installer `-Machine` and `-User` both finished; the log shows `print hub connected`
- [ ] Counter test print: counter printer only, no beep
- [ ] Kitchen test print: kitchen printer only, 3 beeps
- [ ] Agent starts by itself after signing in again (Step 8)
- [ ] A real order prints the KOT in the kitchen and the bill at the counter (Step 10)
- [ ] Autologon and the BIOS power-on setting are done (Step 9)
- [ ] Power-cut drill passed with nobody at the keyboard (Step 11, drill M5)

## If something goes wrong

| What you see | What to do |
|---|---|
| `TcpTestSucceeded : False` | Printer off, cable loose, or wrong IP. Print the self-test page again |
| `refusing to start: acl: …` | Redo Step 5 as administrator, then run `icacls "C:\ProgramData\NagarajuPrintAgent\config.json" /reset` |
| `device token: … run --protect-token as the Counter user` | Step 7 was done as another Windows user. Redo Step 7 signed in as the counter user |
| Agent stops with `device token rejected; pair the agent again` | The token was revoked or is from another server. Mint a new one (Step 6) and redo Step 7 |
| `config: …` error | The named field is wrong in `config.json`, or the file was saved with a BOM. Save as ANSI |
| Bill prints in the kitchen / KOT at the counter | Addresses swapped. Swap them on http://127.0.0.1:9191 |
| 9191 page shows 403 | Use exactly http://127.0.0.1:9191 on the Counter PC itself |
| Counter shows a red KOT print alert | Kitchen printer out of paper, cover open or off. Fix it, then **Test Print (Kitchen KOT + Buzzer)**. Bills keep printing meanwhile |

More causes and fixes: [PRINTER_SETUP_AND_VERIFICATION.md](PRINTER_SETUP_AND_VERIFICATION.md), Part C.
