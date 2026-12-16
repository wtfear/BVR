# Connect the Restaurant Printers: Step by Step

For: the owner, on install day at the restaurant. Written 2026-12-16, rewritten the same day to say where each step is
done. Every detail and every error message is in [PRINTER_SETUP_AND_VERIFICATION.md](PRINTER_SETUP_AND_VERIFICATION.md)
(Part B and Part C).

**Values in this guide are examples.** `192.168.1.50`, `192.168.1.51` and `CounterUser` must be replaced with the real
values **on the Counter PC only**. Never put a printer token in Git, a chat, WhatsApp or a screenshot.

---

## The three places: what happens where

| Place | What it is | What you do there |
|---|---|---|
| **Your PC** (the development PC, at home) | The only machine with the BVR source code | **Part A only:** build `nagaraju-print-agent.exe` and copy it with `install-agent.ps1` to a USB stick. Nothing else |
| **Counter PC** (at the restaurant) | A Windows 10/11 PC. **No source code, no Go, no Node, no Git.** It only gets two files from the USB stick | Router check, installing the print agent, the printer token, test prints, the Counter screen in the browser |
| **Admin** (any phone, tablet or laptop) | A browser at https://order.bangaruvakili.in/staff/login | Menu, staff, store hours, pairing codes. Works from anywhere, no install |

The Counter PC never needs the code. The website runs on the server; the Counter PC opens it in a browser like any
customer. The only program installed on it is `agent.exe`, which talks to the printers on the shop network and to
the server over the internet.

**One exception to "Admin from any device":** the printer token (Step 6) must be copied **in the browser on the
Counter PC**, because **Copy Token** puts it on the clipboard of the device you click it on, and Step 7 reads it from
the Counter PC's clipboard. If you copy it on your phone, it stays on your phone.

## The order (do it in this order)

| # | Step | Where | Who signs in to Windows |
|---|---|---|---|
| A | Build the agent, fill the USB stick | **Your PC**, before going to the restaurant | you |
| 0 | Prepare the Counter PC (Windows users, network, browser) | Counter PC | the owner's administrator account |
| 1 | Connect the printers | Printers + router | - |
| 2 | Find each printer's IP | Printers | - |
| 3 | Fix the printer IPs on the router and check them | Counter PC (or any device on the shop Wi-Fi) | any |
| 4 | Copy the two files from the USB stick | Counter PC | any |
| 5 | Install the agent (administrator) | Counter PC | the owner's administrator account |
| 6 | Mint and copy the printer token | **Browser on the Counter PC** | **CounterUser** |
| 7 | Save the token and the printer IPs | Counter PC, right after Step 6 | **CounterUser** |
| 8 | Start the agent, test print both printers | Counter PC | **CounterUser** |
| 9 | Pair the Counter screen | Admin (phone) + browser on the Counter PC | **CounterUser** |
| 10 | Autologon + BIOS power-on | Counter PC | the owner's administrator account |
| 11 | One real order end to end | Phone + Counter PC | **CounterUser** |
| 12 | Power-cut drill | Whole shop | nobody (it must sign in by itself) |

**Printers first, then the Counter PC.** The printers must be on the network with fixed IPs (Steps 1-3) before the
agent is set up, because Step 7 writes those IPs into the agent's settings. If you do not know the IPs yet, Step 8 can
scan for them, but finishing Steps 1-3 first saves time.

---

## What you need

| Item | Notes |
|---|---|
| 2 thermal printers with an **Ethernet (LAN) port** | ESC/POS, 80 mm. One for the **counter bill**, one for the **kitchen KOT** |
| 2 LAN cables + a free port on the router (or a small switch) | Printers must be on the same network as the Counter PC |
| The Counter PC | Requirements below |
| Router admin login | Usually printed under the router. To fix the printers' IP addresses |
| Admin login (mobile + PIN) | For https://order.bangaruvakili.in/staff/login |
| A USB stick | To carry two files from your PC to the Counter PC |

**Counter PC requirements**

| Need | Why |
|---|---|
| Windows 10 or 11, **64-bit** | `agent.exe` is a 64-bit Windows program |
| Internet (wired LAN to the same router as the printers is best) | The agent and the Counter screen talk to the server |
| On the **same router / network** as both printers | The agent prints straight to the printers' IPs |
| Microsoft Edge or Google Chrome | The Counter screen is a web page |
| Speakers on (not muted) | New-order alarm on the Counter screen |
| Two Windows accounts: the owner's **administrator** account and a normal **CounterUser** account, both with a password | Installing needs administrator; the counter works as a normal user (Step 0) |
| Windows PowerShell | Built in to Windows; nothing to install |

What the two printers do:

| Printer | Prints | When | Beeps |
|---|---|---|---|
| **Counter Bill** | The customer bill (tax invoice) | Counter assigns a rider (**Assign Rider & Print Bill**) | No |
| **Kitchen KOT** | The kitchen order ticket (items only, no customer phone) | Counter accepts the order (**Accept & Print KOT**) | 3 beeps |

---

## Part A. On your PC, before going to the restaurant

This is the **only** part done on the development PC, because only it has the source code and Go.

1. Open PowerShell in the BVR folder and build the agent:

   ```powershell
   go -C apps/print-agent build -o "$env:USERPROFILE\Desktop\nagaraju-print-agent.exe" ./cmd/agent
   ```

   (Once signed releases are set up (BD-118), you can instead download `agent.exe` from
   https://github.com/wtfear/BVR/releases/latest and rename it `nagaraju-print-agent.exe`.)

2. Check it runs (prints a version):

   ```powershell
   & "$env:USERPROFILE\Desktop\nagaraju-print-agent.exe" --version
   ```

3. Copy these two files onto the USB stick:
   - `nagaraju-print-agent.exe` from your Desktop
   - `install-agent.ps1` from the BVR folder `infra\counter\install-agent.ps1`

Nothing else from the BVR folder goes to the restaurant.

---

## Part B. At the restaurant

## Step 0. Prepare the Counter PC

Signed in to Windows with the **owner's administrator account**:

1. **Create the counter account** (skip if it exists): Settings → Accounts → Other users → **Add account** →
   *I don't have this person's sign-in information* → *Add a user without a Microsoft account* → name `CounterUser`,
   a password you will remember (Autologon needs it in Step 10). Leave it a **standard user**, not administrator:
   anyone at the counter can use this desktop.
2. Connect the PC to the restaurant router (cable is best) and check a website opens.
3. Windows Update: install pending updates now and restart, so it does not restart in the middle of service.

## Step 1. Connect the printers to the network

1. Plug each printer into the router (or switch) with a LAN cable and switch it on.
2. Load paper in both.
3. Stick a label on each: **COUNTER BILL** and **KITCHEN KOT**. Keep the kitchen one in the kitchen.

## Step 2. Find each printer's IP address

At the printer: print its **self-test page**. On most thermal printers: switch it off, hold the **FEED** button,
switch it on, and let go after it starts printing. The page shows the IP address (for example `192.168.1.50`).

Write down:

- Counter Bill printer IP: `______________`
- Kitchen KOT printer IP: `______________`

If the self-test page shows no IP, skip to Step 8 later: the agent's page can scan the network.

## Step 3. Fix the IP addresses on the router (so they never change)

**Where:** at the restaurant, on the **Counter PC** (or a phone or laptop connected to the **restaurant's** Wi-Fi).
The router's admin page only opens from inside the restaurant's network, so this cannot be done from your PC at
home.

Why: after a power cut the router may give a printer a different address, and printing would stop.

1. In the browser open the router's admin page (often `http://192.168.1.1` or `http://192.168.0.1`; it is printed
   under the router) and sign in with the router password.
2. Find **DHCP** → **Address Reservation** (also called **Static Lease** or **IP & MAC Binding**).
3. Add both printers (choose them from the connected-devices list) with their current IPs. Save.

The printer IPs must start with `192.168.`, `10.` or `172.16.`–`172.31.`; the agent refuses any other address.

**Check on the Counter PC** that both printers answer (Start → type PowerShell → open it; one line at a time):

```powershell
Test-NetConnection 192.168.1.50 -Port 9100
```

```powershell
Test-NetConnection 192.168.1.51 -Port 9100
```

Both must show `TcpTestSucceeded : True`. If not: check the cable, the power, and the IP. Do not go on until both pass.

## Step 4. Copy the two files to the Counter PC

Plug in the USB stick and copy `nagaraju-print-agent.exe` and `install-agent.ps1` into a new folder `C:\Setup`.

## Step 5. Install the agent (administrator, once)

**Where:** Counter PC, signed in to Windows with the **owner's administrator account**.

Open **PowerShell as administrator** (Start → type PowerShell → right-click → **Run as administrator**). Replace
`CounterUser` if you chose another name:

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

It ends with `Installed print agent … for CounterUser.` Running it again is safe. Close the window and **sign out**
of Windows.

## Step 6. Mint and copy the printer token (in the browser on the Counter PC)

**Where:** the **Counter PC**, signed in to Windows as **CounterUser**. Not your phone (see "The three places").

1. Sign in to Windows as **CounterUser**. (The agent window may open and close about once a minute because it has no
   settings yet; that is expected until Step 7.)
2. Open Edge or Chrome → https://order.bangaruvakili.in/staff/login → sign in with the **Admin** mobile + PIN.
3. Go to **Staff** (`/admin/staff`) → tab **Print-Agent Machine Tokens (#78/#79)**.
4. In **Print-Agent Host Label** type a name for this PC, for example `Counter PC 1`. Click **Mint Token (#78)**.
5. Click **Copy Token**. The token is shown **only once**. Do not paste it anywhere. Go straight to Step 7 (do not
   copy anything else in between: that would replace it on the clipboard).

## Step 7. Save the token and the printer IPs

**Where:** the same Counter PC, still signed in as **CounterUser**, right after Step 6.

Open a normal PowerShell (Start → type PowerShell → open it; **not** as administrator). The token is encrypted for
this Windows user only, which is why Steps 6 and 7 are done as CounterUser. Use the two IPs from Step 2:

```powershell
cd C:\Setup
```

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\install-agent.ps1 -User -CounterBillIp 192.168.1.50 -KitchenKotIp 192.168.1.51
```

It reads the token from the clipboard, encrypts it, **clears the clipboard**, writes
`C:\ProgramData\NagarajuPrintAgent\config.json`, and checks it (`config OK`). The token is never shown on screen.
Running it again needs `-Force` (it will not overwrite a working config by accident).

Mistakes it catches: an empty clipboard, a token that is not a printer token, a printer IP that is not on the local
network, and the same address for both printers.

Then, in the browser, **sign out of Admin** (the Admin login should not stay on the counter's browser).

## Step 8. Start the agent and test both printers

**Where:** Counter PC, signed in as **CounterUser**.

1. Sign out of Windows and sign in again as **CounterUser**. The agent starts by itself (a console window opens;
   leave it open, minimised). After a few seconds its log shows `print hub connected`.
2. In the browser on the Counter PC open **http://127.0.0.1:9191** (exactly this address).

   This page is served by `agent.exe` itself, on the Counter PC. It needs no source code and no internet, and it is
   **the same in production**: `127.0.0.1` always means "this PC". It opens only on the Counter PC (from any other
   device it is refused on purpose), and only while the agent is running.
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

## Step 9. Pair the Counter screen

**Where:** Admin on your phone, then the browser on the Counter PC (signed in as **CounterUser**).

The Counter screen (`/counter`, where orders arrive) is a web page. It needs no install, only a one-time pairing so
the server knows this browser is the counter.

1. **On your phone**, in Admin: **Staff** (`/admin/staff`) → tab **Paired Terminals** → **Terminal Name**
   `Counter PC 1`, **Role** `COUNTER` → **+ Add Terminal (A-17)**. An 8-character code is shown (single use).
2. **On the Counter PC**, in Edge or Chrome open https://order.bangaruvakili.in/pair, type the code, optionally a
   **Terminal Label**, and click **Pair & Launch Terminal**. The Counter screen opens.
3. Pin the tab (right-click the tab → **Pin**) and allow sound for the site, so the new-order alarm is heard.

## Step 10. Sign in automatically after a power cut (Autologon, RT-06)

**Where:** Counter PC, signed in with the **owner's administrator account**.

After a power cut the PC must reach the counter user's desktop with nobody at the keyboard, or the agent never starts.
Microsoft's **Sysinternals Autologon** does this and stores the password encrypted (not in plain text).

1. Download Autologon from Microsoft: https://learn.microsoft.com/sysinternals/downloads/autologon
2. Run `Autologon64.exe` as administrator. Enter `CounterUser`, `.` as the domain (a local account) and its Windows
   password. Click **Enable**.
3. In the PC's BIOS/UEFI set **Restore on AC power loss** (also called **AC Back** or **After Power Failure**) to
   **Power On**, so the PC switches itself on when power returns. The menu name differs by maker.
4. Restart the PC. It must sign in as CounterUser by itself, and the agent window must open.
5. In the browser (as CounterUser) set Edge/Chrome to **continue where you left off** (Settings → On startup), so the
   Counter tab comes back after a restart.

## Step 11. One real order end to end

1. Place a test order (cash on delivery is easiest) from a phone at https://order.bangaruvakili.in.
2. On the Counter screen click **Accept & Print KOT**: the KOT prints in the **kitchen** with 3 beeps and **no**
   customer phone or address.
3. Click a rider under **Assign Rider & Print Bill**: the bill prints at the **counter**, headed
   `DIRECT DELIVERY - TAX INVOICE`.

## Step 12. Power-cut drill (AT-06, RT-06)

Do this with the store closed and one test order ready on a phone.

1. Note the time. Switch off the **mains** to the Counter PC, both printers and the router together (pull the plugs or
   use the switchboard), as a real power cut would.
2. Wait one minute, then switch the power back on. **Do not touch the keyboard or mouse.**
3. Write down when each of these happens:
   - [ ] The PC switches itself on (BIOS setting from Step 10).
   - [ ] Windows signs CounterUser in by itself (Autologon).
   - [ ] The agent window opens and shows `print hub connected`.
   - [ ] On http://127.0.0.1:9191 both printers show `ONLINE`.
4. Place the test order and accept it on the Counter: the KOT prints in the kitchen (3 beeps), then assign a rider:
   the bill prints at the counter.

**Pass:** printing works again within a few minutes of power returning (router and PC boot time), with nobody signing
in. Record the date, the times above and who did it in `docs/plans/SLICE_3_EXIT_CHECKLIST.md` drill **M5**.
If the PC stays off, fix the BIOS setting; if it stops at the sign-in screen, redo Autologon (Step 10).

---

## Final checklist

- [ ] Part A: `nagaraju-print-agent.exe` and `install-agent.ps1` on the USB stick (your PC)
- [ ] CounterUser exists as a standard account with a password (Step 0)
- [ ] Both printers labelled, on LAN, with reserved IPs (Step 3)
- [ ] `Test-NetConnection … -Port 9100` succeeds for both, on the Counter PC
- [ ] Installer `-Machine` (administrator) and `-User` (CounterUser) both finished; the log shows `print hub connected`
- [ ] Signed out of Admin in the Counter PC's browser (Step 7)
- [ ] Counter test print: counter printer only, no beep
- [ ] Kitchen test print: kitchen printer only, 3 beeps
- [ ] Agent starts by itself after signing in again (Step 8)
- [ ] Counter screen paired and its tab pinned, sound allowed (Step 9)
- [ ] Autologon and the BIOS power-on setting are done (Step 10)
- [ ] A real order prints the KOT in the kitchen and the bill at the counter (Step 11)
- [ ] Power-cut drill passed with nobody at the keyboard (Step 12, drill M5)

## If something goes wrong

| What you see | What to do |
|---|---|
| `TcpTestSucceeded : False` | Printer off, cable loose, or wrong IP. Print the self-test page again |
| `Run -Machine in an administrator PowerShell.` | Step 5 was run in a normal window. Right-click PowerShell → **Run as administrator** |
| `No token: in Admin click Copy Token first.` | The clipboard was empty or the token was copied on another device. Redo Step 6 **on the Counter PC**, then Step 7 |
| `agent.exe --protect-token refused the token` | Something else was copied after **Copy Token**. Mint a new token (Step 6) and run Step 7 at once |
| `… exists. Add -Force to replace it.` | Settings already saved. To change them, add `-Force` at the end of the Step 7 command |
| `refusing to start: acl: …` | Redo Step 5 as administrator |
| `device token: … run --protect-token as the Counter user` | Step 7 was done as another Windows user. Redo Steps 6 and 7 signed in as CounterUser |
| Agent stops with `device token rejected; pair the agent again` | The token was revoked or is from another server. Mint a new one (Step 6) and redo Step 7 with `-Force` |
| http://127.0.0.1:9191 does not open | The agent is not running: sign out and in as CounterUser, or check its window for an error |
| 9191 page shows 403 | Use exactly http://127.0.0.1:9191 on the Counter PC itself |
| Bill prints in the kitchen / KOT at the counter | Addresses swapped. Swap them on http://127.0.0.1:9191 |
| Counter shows a red KOT print alert | Kitchen printer out of paper, cover open or off. Fix it, then **Test Print (Kitchen KOT + Buzzer)**. Bills keep printing meanwhile |

More causes and fixes: [PRINTER_SETUP_AND_VERIFICATION.md](PRINTER_SETUP_AND_VERIFICATION.md), Part C.
