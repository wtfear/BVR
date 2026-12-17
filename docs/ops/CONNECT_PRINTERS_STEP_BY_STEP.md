# Connect the Restaurant Printers: Step by Step

For: the owner, on install day at the restaurant. Written 2026-12-16; reordered the same day so the Counter PC is
set up first. Every detail and every error message is in
[PRINTER_SETUP_AND_VERIFICATION.md](PRINTER_SETUP_AND_VERIFICATION.md) (Part B and Part C).

**Start only after [COUNTER_SETUP_STEP_BY_STEP.md](COUNTER_SETUP_STEP_BY_STEP.md) is finished**: CounterUser exists,
the Counter screen is paired, Autologon works.

**Petpooja keeps its own printers.** This guide is only for the **2 new** printers of our app. Change nothing in Petpooja,
do not add the new printers to Windows, and never type the address of a Petpooja printer here. `CounterUser` means the
Windows login Petpooja uses (counter guide Step 1).

**Values in this guide are examples.** `192.168.1.50`, `192.168.1.51` and `CounterUser` must be replaced with the real
values **on the Counter PC only**. Never put a printer token in Git, a chat, WhatsApp or a screenshot.

**The "printer token" is called the print key in Admin** since the plain-words update (BD-132). If your screen shows an
old button name, see *Names on the screen* at the top of the counter guide.

---

## The three places: what happens where

| Place | What it is | What you do there |
|---|---|---|
| **Your PC** (the development PC, at home) | The only machine with the BVR source code | **Part A only:** build the USB folder. Nothing else |
| **Counter PC** (at the restaurant) | Windows 10/11. **No source code, no Go, no Node, no Git.** It only gets the files from the USB stick | Router check, installing the print agent, the printer token, test prints |
| **Admin** (your phone) | https://order.bangaruvakili.in/admin | Everything except the printer token |

The only program installed on the Counter PC is `agent.exe`. It talks to the printers on the shop network and to the
server over the internet.

**The printer token is the one Admin task done on the Counter PC** (Step 6), because **Copy key** puts it on the
clipboard of the device you click it on, and Step 7 reads it from the Counter PC's clipboard. Do it in a **private
window** (InPrivate / Incognito): an Admin sign-in in the normal window would replace the Counter screen's pairing.
Admin works on one device at a time, so your phone's Admin is signed out meanwhile; sign in again on the phone after.

## The order

| # | Step | Where | Windows account |
|---|---|---|---|
| A | Build the USB folder | **Your PC**, before going to the restaurant | you |
| 1 | Connect the printers | Printers + router | - |
| 2 | Find each printer's IP | Printers | - |
| 3 | Fix the printer IPs on the router and check them | Counter PC (or any device on the shop Wi-Fi) | any |
| 4 | Copy the USB folder | Counter PC | any |
| 5 | Install the agent | Counter PC | the owner's **administrator** account |
| 6 | Make and copy the print key | **Private browser window on the Counter PC** | **CounterUser** |
| 7 | Save the token and the printer IPs | Counter PC, right after Step 6 | **CounterUser** |
| 8 | Start the agent, test print both printers | Counter PC | **CounterUser** |
| 9 | One real order end to end | Phone + Counter screen | **CounterUser** |
| 10 | Power-cut drill | Whole shop | nobody (it must sign in by itself) |

What the two printers do:

| Printer | Prints | When | Beeps |
|---|---|---|---|
| **Counter Bill** | The customer bill (tax invoice) | Counter presses a rider under **Give to a rider (the bill prints)** | No |
| **Kitchen KOT** | The kitchen order ticket (items only, no customer phone) | Counter accepts the order (**Accept and print**) | 3 beeps |

## What you need

| Item | Notes |
|---|---|
| The Counter PC, set up with the counter guide | On the same router as the printers |
| 2 thermal printers with an **Ethernet (LAN) port** | ESC/POS, 80 mm. One for the **counter bill**, one for the **kitchen KOT** |
| 2 LAN cables + a free port on the router (or a small switch) | |
| Router admin login | Usually printed under the router |
| Your phone with Admin | To place the test order and sign in again afterwards |
| A USB stick with the USB folder (Part A) | |

---

## Part A. On your PC, before going to the restaurant

The **only** part done on the development PC, because only it has the source code and Go. In the BVR folder:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File infra\counter\build-usb.ps1
```

It builds `dist\counter-usb\` with:

| File | What it is |
|---|---|
| `nagaraju-print-agent.exe` | The print agent (64-bit Windows; no install of anything else needed) |
| `install-agent.ps1` | The Counter PC installer (Steps 5 and 7) |
| `SHA256SUMS.txt` | To check the copy on the Counter PC |
| `README.txt` | Which guide to follow |

Copy the whole `counter-usb` folder onto the USB stick. Nothing else from the BVR folder goes to the restaurant.

(Once signed releases are set up (BD-118), `agent.exe` can instead be downloaded from
https://github.com/wtfear/BVR/releases/latest and renamed `nagaraju-print-agent.exe`.)

---

## Part B. At the restaurant

## Step 1. Connect the printers to the network

1. Plug each printer into the router (or switch) with a LAN cable and switch it on.
2. Load paper in both.
3. Stick a label on each: **COUNTER BILL** and **KITCHEN KOT**. Keep the kitchen one in the kitchen, with bright tape on
   it, so nobody mixes its slips with Petpooja's.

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
3. Add both **new** printers (choose them from the connected-devices list) with their current IPs. Save. If Petpooja has
   network printers too, no two printers may have the same IP.

The printer IPs must start with `192.168.`, `10.` or `172.16.`–`172.31.`; the agent refuses any other address.

**Check on the Counter PC** that both printers answer (Start → type PowerShell → open it; one line at a time):

```powershell
Test-NetConnection 192.168.1.50 -Port 9100
```

```powershell
Test-NetConnection 192.168.1.51 -Port 9100
```

Both must show `TcpTestSucceeded : True`. If not: check the cable, the power, and the IP. Do not go on until both pass.

**Then check that each printer answers a status question.** The agent asks it before every slip and does not print
without an answer. With paper in and the cover closed, run this once per printer (change the IP). It prints nothing:

```powershell
$c=New-Object Net.Sockets.TcpClient('192.168.1.50',9100); $s=$c.GetStream(); $s.ReadTimeout=4000; $s.Write([byte[]](16,4,2,16,4,4),0,6); $s.ReadByte(); $s.ReadByte(); $c.Close()
```

`18` and `18` means ready. A higher number usually means paper out or cover open: fix it and run it again. An error
means this printer does not work with our agent: stop here and ask before Step 5.

## Step 4. Copy the USB folder to the Counter PC

Copy the **contents** of `counter-usb` from the USB stick into a new folder `C:\Setup`. Check the agent arrived
intact (the hash must equal the first line of `SHA256SUMS.txt`):

```powershell
Get-FileHash C:\Setup\nagaraju-print-agent.exe
```

## Step 5. Install the agent (administrator, once)

**Where:** Counter PC, signed in to Windows with the **owner's administrator account**.

Open **PowerShell as administrator** (Start → type PowerShell → right-click → **Run as administrator**). Replace
`CounterUser` with the login name from counter guide Step 1 (in "double quotes" if it has a space):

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
  (the alert pill and alarm need it), and checks every minute that it is running. If it crashed or was closed, it is
  started again within about a minute (BD-137).

It ends with `Installed print agent … for CounterUser.` Running it again is safe. Close the window and **sign out**.

## Step 6. Make and copy the printer token (private window on the Counter PC)

**Where:** the **Counter PC**, signed in to Windows as **CounterUser**. Not your phone (see "The three places").

1. Sign in to Windows as **CounterUser** (Autologon may do it for you). The agent window may open and close about once
   a minute because it has no settings yet; that is expected until Step 7. Leave the Counter screen tab alone.
2. Open a **private window**: Edge `Ctrl+Shift+N` (InPrivate) or Chrome `Ctrl+Shift+N` (Incognito).
3. In the private window: https://order.bangaruvakili.in/admin → Admin mobile + PIN → WhatsApp code.
4. Go to **Staff & devices** (`/admin/staff`) → **Print program**.
5. In **Name of the PC** type a name for this PC, for example `Counter PC 1`. Press **Make a key**.
6. Press **Copy key**. The key (this is the printer token) is shown **only once**. Do not paste it anywhere. Go straight to Step 7 (copying
   anything else in between replaces it on the clipboard).

## Step 7. Save the token and the printer IPs

**Where:** the same Counter PC, still **CounterUser**, right after Step 6.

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

Then **close the private window** (that signs Admin out of the Counter PC) and sign in to Admin again on your phone.

## Step 8. Start the agent and test both printers

**Where:** Counter PC, **CounterUser**.

1. Sign out of Windows and sign in again as **CounterUser**. The agent starts by itself (a console window opens;
   leave it open, minimised). After a few seconds its log shows `print hub connected`.
2. In the browser on the Counter PC open **http://127.0.0.1:9191** (exactly this address) in a new tab.

   This page is served by `agent.exe` itself, on the Counter PC. It needs no source code and no internet, and it is
   **the same in production**: `127.0.0.1` always means "this PC". It opens only on the Counter PC (other devices
   cannot reach it, on purpose), and only while the agent is running.
3. If you did not find the IPs in Step 2: click **Scan the LAN for printers**, wait up to a minute, and note the IPs
   it lists. **The list can also show Petpooja's network printers: do not choose those.** Compare with the self-test page
   (Step 2), or switch our printer off and scan again to see which one is missing. Then under the printer addresses choose **Counter Bill** or **Kitchen KOT**, type the IP, port `9100`,
   and click **Save address** for each.
4. With one person standing at each printer:
   - Click **Test Print (Counter Bill)**. Paper must come out of the **COUNTER BILL** printer only, with no beep.
   - Click **Test Print (Kitchen KOT + Buzzer)**. Paper must come out of the **KITCHEN KOT** printer only, with
     **3 beeps**.
5. Wrong printer? The two addresses are swapped: swap them on the 9191 page (**Save address**) and test again.
6. **Restart test.** Close the agent's window and touch nothing. Within 2 minutes it must open again by itself, and
   both test prints must work again. If it does not come back, the PC has an older installer: build a new USB folder
   and redo Step 5.

Only one agent runs at a time: if you start `agent.exe` by hand while it is already running, the second copy logs
`another print agent is already running for this config; exiting` and closes (BD-119).

## Step 9. One real order end to end

1. Place a test order (cash on delivery is easiest) from your phone at https://order.bangaruvakili.in.
2. On the Counter screen press **Accept and print**: the KOT prints in the **kitchen** with 3 beeps and **no**
   customer phone or address.
3. Press a rider under **Give to a rider (the bill prints)**: the bill prints at the **counter**, headed
   `DIRECT DELIVERY - TAX INVOICE`.

## Step 10. Power-cut drill (AT-06, RT-06)

Do this with the store closed and one test order ready on a phone.

1. Note the time. Switch off the **mains** to the Counter PC, both printers and the router together (pull the plugs or
   use the switchboard), as a real power cut would.
2. Wait one minute, then switch the power back on. **Do not touch the keyboard or mouse.**
3. Write down when each of these happens:
   - [ ] The PC switches itself on (BIOS setting, counter guide Step 6).
   - [ ] Windows signs CounterUser in by itself (Autologon).
   - [ ] The agent window opens and shows `print hub connected`.
   - [ ] The Counter screen comes back, still paired.
   - [ ] On http://127.0.0.1:9191 both printers show `ONLINE`.
4. Place the test order and accept it on the Counter: the KOT prints in the kitchen (3 beeps), then assign a rider:
   the bill prints at the counter.

**Pass:** printing works again within a few minutes of power returning (router and PC boot time), with nobody signing
in. Record the date, the times above and who did it in `docs/plans/SLICE_3_EXIT_CHECKLIST.md` drill **M5**.
If the PC stays off or stops at the sign-in screen, redo counter guide Step 6.

---

## Final checklist

- [ ] Counter guide finished (Counter screen paired, Autologon on)
- [ ] Part A: USB folder built on your PC
- [ ] Both printers labelled, on LAN, with reserved IPs (Step 3)
- [ ] `Test-NetConnection … -Port 9100` succeeds for both, on the Counter PC
- [ ] Agent hash matches `SHA256SUMS.txt` (Step 4)
- [ ] Installer `-Machine` (administrator) and `-User` (CounterUser) both finished; the log shows `print hub connected`
- [ ] Private window closed; Admin signed in again on your phone (Step 7)
- [ ] Counter test print: counter printer only, no beep
- [ ] Kitchen test print: kitchen printer only, 3 beeps
- [ ] Agent window closed on purpose: it opened again by itself within 2 minutes (Step 8)
- [ ] A real order prints the KOT in the kitchen and the bill at the counter (Step 9)
- [ ] Petpooja still prints on its own printers, and nothing of ours comes out there
- [ ] Power-cut drill passed with nobody at the keyboard (Step 10, drill M5)

## If something goes wrong

| What you see | What to do |
|---|---|
| `TcpTestSucceeded : False` | Printer off, cable loose, or wrong IP. Print the self-test page again |
| `Run -Machine in an administrator PowerShell.` | Step 5 was run in a normal window. Right-click PowerShell → **Run as administrator** |
| `No token: in Admin click Copy Token first.` | (The button is now called **Copy key**.) The clipboard was empty or the token was copied on another device. Redo Step 6 **on the Counter PC**, then Step 7 |
| `agent.exe --protect-token refused the token` | Something else was copied after **Copy key**. Make a new key (Step 6) and run Step 7 at once |
| `… exists. Add -Force to replace it.` | Settings already saved. To change them, add `-Force` at the end of the Step 7 command |
| The Counter screen jumped to the pairing page | Admin was signed in in the normal window instead of a private one. Pair again (counter guide Step 4) |
| `refusing to start: acl: …` | Redo Step 5 as administrator |
| `device token: … run --protect-token as the Counter user` | Step 7 was done as another Windows user. Redo Steps 6 and 7 signed in as CounterUser |
| Agent stops with `device token rejected; pair the agent again` | The key was removed in Admin or is from another server. Make a new one (Step 6) and redo Step 7 with `-Force` |
| http://127.0.0.1:9191 does not open | The agent is not running. Wait 2 minutes: Windows starts it again by itself. Still closed? Sign out and in as CounterUser, or check its window for an error |
| `The agent is running from …` in Step 5 | Closing its window is not enough, it starts again within a minute. Sign CounterUser out of Windows, then run Step 5 again |
| 9191 page shows 403 | Use exactly http://127.0.0.1:9191 on the Counter PC itself |
| Our slip comes out of a Petpooja printer | Its address was saved by mistake. Put the right address on http://127.0.0.1:9191 |
| Bill prints in the kitchen / KOT at the counter | Addresses swapped. Swap them on http://127.0.0.1:9191 |
| Counter shows a red alert that a kitchen slip did not print | Kitchen printer out of paper, cover open or off. Fix it, then **Test Print (Kitchen KOT + Buzzer)**. Bills keep printing meanwhile |

More causes and fixes: [PRINTER_SETUP_AND_VERIFICATION.md](PRINTER_SETUP_AND_VERIFICATION.md), Part C.
