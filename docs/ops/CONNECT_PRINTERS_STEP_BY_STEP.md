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

## Step 4. Put the print agent on the Counter PC

The agent is a small program that receives print jobs from the server and sends them to the right printer.

**Until signed releases are set up (Slice 4.8):** build it on the development PC, in the BVR folder:

```powershell
go -C apps/print-agent build -o "$env:USERPROFILE\Desktop\nagaraju-print-agent.exe" ./cmd/agent
```

Copy `nagaraju-print-agent.exe` from the Desktop to the Counter PC with a USB stick.

On the Counter PC, open **PowerShell as administrator** (Start → type PowerShell → right-click → Run as administrator)
and make the program folder. Replace `CounterUser` with the counter's Windows user name:

```powershell
New-Item -ItemType Directory -Force "C:\NagarajuPrintAgent" | Out-Null
```

```powershell
icacls "C:\NagarajuPrintAgent" /inheritance:r /grant:r "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" "CounterUser:(OI)(CI)M"
```

Copy `nagaraju-print-agent.exe` into `C:\NagarajuPrintAgent`.

## Step 5. Lock the settings folder (still in the administrator PowerShell)

The settings file holds the printer token, so only the counter user, administrators and Windows may read it:

```powershell
New-Item -ItemType Directory -Force "$env:ProgramData\NagarajuPrintAgent" | Out-Null
```

```powershell
icacls "$env:ProgramData\NagarajuPrintAgent" /inheritance:r /grant:r "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" "CounterUser:(OI)(CI)M"
```

Close the administrator PowerShell.

## Step 6. Create the printer token in Admin

1. Sign in at https://order.bangaruvakili.in/admin and open **Staff** (`/admin/staff`).
2. Find **Print-Agent Machine Tokens (#78/#79)**.
3. In **Print-Agent Host Label** type a name for this PC, for example `Counter PC 1`. Click **Mint Token (#78)**.
4. Click **Copy Token**. The token is shown **only once**. Do not paste it anywhere except the next step.

## Step 7. Save the token safely and write the settings file

Sign in to Windows **as the counter user** (`CounterUser`) and open a normal PowerShell (not administrator). The token
can only be unlocked by the Windows user who saves it, so this step must be done as the counter user.

1. Turn the copied token into an encrypted blob:

   ```powershell
   Get-Clipboard | & "C:\NagarajuPrintAgent\nagaraju-print-agent.exe" --protect-token
   ```

   It prints one long line. Copy that line (it is encrypted; it is useless on another PC or user).

2. Clear the clipboard:

   ```powershell
   Set-Clipboard -Value ' '
   ```

3. Open Notepad, paste the text below, and fill in the two printer IPs and the long line from step 1:

   ```json
   {
     "wss_url": "wss://order.bangaruvakili.in/api/wss/print-agent",
     "counter_bill_ip": "192.168.1.50",
     "counter_bill_port": 9100,
     "kitchen_kot_ip": "192.168.1.51",
     "kitchen_kot_port": 9100,
     "device_api_token_dpapi_b64": "PASTE_THE_LONG_LINE_HERE",
     "dev_plaintext_token": "",
     "update_manifest_url": "",
     "agent_ed25519_public_key": ""
   }
   ```

4. **File → Save As**: folder `C:\ProgramData\NagarajuPrintAgent`, file name `config.json`, **Save as type: All
   files**, **Encoding: ANSI** (not UTF-8 with BOM). Make sure it is not saved as `config.json.txt`.

5. Check the file:

   ```powershell
   & "C:\NagarajuPrintAgent\nagaraju-print-agent.exe" --check-config
   ```

   It must finish without an error. An error names the field to fix.

## Step 8. Start the agent and test both printers

1. Start it (as the counter user):

   ```powershell
   & "C:\NagarajuPrintAgent\nagaraju-print-agent.exe"
   ```

   Leave the window open. After a few seconds the log shows `print hub connected`.

2. On the Counter PC open **http://127.0.0.1:9191** (exactly this address).
3. If you did not find the IPs in Step 2: click **Scan the LAN for printers**, wait up to a minute, and note the IPs
   it lists. Then under the printer addresses choose **Counter Bill** or **Kitchen KOT**, type the IP, port `9100`,
   and click **Save address** for each.
4. With one person standing at each printer:
   - Click **Test Print (Counter Bill)**. Paper must come out of the **COUNTER BILL** printer only, with no beep.
   - Click **Test Print (Kitchen KOT + Buzzer)**. Paper must come out of the **KITCHEN KOT** printer only, with
     **3 beeps**.
5. Wrong printer? The two addresses are swapped: swap them on the 9191 page (**Save address**) and test again.

## Step 9. Start the agent automatically when the counter user signs in

Open **PowerShell as administrator** again and run these lines one by one (replace `CounterUser`):

```powershell
$a = New-ScheduledTaskAction -Execute "C:\NagarajuPrintAgent\nagaraju-print-agent.exe" -WorkingDirectory "C:\NagarajuPrintAgent"
```

```powershell
$t = New-ScheduledTaskTrigger -AtLogOn -User "CounterUser"
```

```powershell
$p = New-ScheduledTaskPrincipal -UserId "CounterUser" -LogonType Interactive -RunLevel Limited
```

```powershell
$s = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
```

```powershell
Register-ScheduledTask -TaskName "Nagaraju Print Agent" -Action $a -Trigger $t -Principal $p -Settings $s
```

Close the agent window from Step 8, sign out of Windows and sign in again as the counter user. The agent must start by
itself: open http://127.0.0.1:9191 to check. If the agent ever stops, Windows restarts it within a minute.

(The Slice 4.9 install script will do Steps 4, 5 and 9 in one go; until then use these commands.)

## Step 10. One real order end to end

1. Make sure the Counter screen is paired (Admin → `/admin/staff` → pairing code → `/pair` on the Counter PC).
2. Place a test order (cash on delivery is easiest) from a phone.
3. On the Counter screen click **Accept & Print KOT**: the KOT prints in the **kitchen** with 3 beeps and **no**
   customer phone or address.
4. Click a rider under **Assign Rider & Print Bill**: the bill prints at the **counter**, headed
   `DIRECT DELIVERY - TAX INVOICE`.

## Step 11. Power-cut test

Switch off both printers and the router, wait one minute, switch them on, and wait two minutes. Repeat the two test
prints from Step 8. If both still print, the IP reservations hold and setup is done.

---

## Final checklist

- [ ] Both printers labelled, on LAN, with reserved IPs (Step 3)
- [ ] `Test-NetConnection … -Port 9100` succeeds for both
- [ ] `--check-config` passes; the log shows `print hub connected`
- [ ] Counter test print: counter printer only, no beep
- [ ] Kitchen test print: kitchen printer only, 3 beeps
- [ ] Agent starts by itself after signing in again (Step 9)
- [ ] A real order prints the KOT in the kitchen and the bill at the counter (Step 10)
- [ ] Both still print after the power-cut test (Step 11)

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
