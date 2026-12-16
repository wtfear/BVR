# Set Up the Counter PC: Step by Step

For: the owner, on install day at the restaurant. Written 2026-12-16.
**Do this guide first.** Connect the printers afterwards with
[CONNECT_PRINTERS_STEP_BY_STEP.md](CONNECT_PRINTERS_STEP_BY_STEP.md).

`CounterUser` and `Counter PC 1` are examples; use your own names. Never put a PIN, WhatsApp code, recovery code,
pairing code or printer token in Git, a chat, WhatsApp or a screenshot.

---

## Before install day (from home)

| # | Check | Where | Done |
|---|---|---|---|
| 1 | The website is live: https://order.bangaruvakili.in opens the menu | any browser | [ ] |
| 2 | The **first Admin** exists (deploy guide `FIRST_DEPLOY_SETUP.md` Part 8d) | server | [ ] |
| 3 | You can sign in to Admin on **your phone**: https://order.bangaruvakili.in/staff/login → mobile + PIN → the 6-digit **WhatsApp code** | phone | [ ] |
| 4 | The 10 **recovery codes** are written on paper and kept safe (they replace the WhatsApp code if WhatsApp fails) | paper | [ ] |
| 5 | Store hours, menu and delivery zones are filled in Admin (needed for the first real order) | phone | [ ] |
| 6 | At least one rider account exists (Admin → **Staff** → **Staff PIN Accounts**), for "Assign Rider" | phone | [ ] |
| 7 | USB folder built on your PC (only needed for the printers, but make it now): `infra\counter\build-usb.ps1` | your PC | [ ] |

Item 7, on your PC in the BVR folder:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File infra\counter\build-usb.ps1
```

It makes `dist\counter-usb\` with `nagaraju-print-agent.exe`, `install-agent.ps1`, `SHA256SUMS.txt` and `README.txt`.
Copy that whole folder onto the USB stick.

## Good to know before you start

| Place | What it is | What you do there |
|---|---|---|
| **Your PC** | The only machine with the source code | Build the USB folder. Nothing else |
| **Counter PC** | Windows 10/11, **no source code, no Go/Node/Git** | Windows accounts, browser, the Counter screen, later the print agent |
| **Your phone** | Admin in the browser | Pairing codes, menu, staff, store hours. No install |

- **The Counter screen is a web page** (`/counter`). Nothing is installed for it. The browser is "paired" once
  with a one-time code from Admin and stays signed in (it is signed out only after **30 days without use**, or if
  you revoke it in Admin).
- **Admin works on one device at a time.** Signing in to Admin on another device signs the previous one out
  (`SESSION_REPLACED`). Just sign in again on your phone afterwards.
- **Never sign in to Admin in the Counter's normal browser window.** The Counter screen and Admin keep their
  sign-in in the same browser cookies, so an Admin sign-in there replaces the Counter's pairing. When Admin is
  needed on the Counter PC (only for the printer token), use a **private window** (Edge: `Ctrl+Shift+N`
  InPrivate; Chrome: `Ctrl+Shift+N` Incognito).

**Counter PC requirements**

| Need | Why |
|---|---|
| Windows 10 or 11, **64-bit** | The print agent is a 64-bit program |
| Internet, ideally a **LAN cable** to the restaurant router | The Counter screen and the print agent talk to the server |
| On the **same router** as the printers will be | The agent prints straight to the printers |
| Microsoft Edge or Google Chrome | The Counter screen |
| Speakers on, volume up | New-order alarm |
| Mains power (a UPS is better) | Power cuts are covered by Step 6 and the printer guide's drill |

---

## Step 1. Windows accounts

**Where:** Counter PC, signed in with the **owner's administrator account**.

1. Make sure the administrator account has a **password** (Settings → Accounts → Sign-in options).
2. Create the counter account: Settings → Accounts → Other users → **Add account** →
   *I don't have this person's sign-in information* → *Add a user without a Microsoft account* →
   name `CounterUser`, a password (you need it again in Step 6).
3. Leave `CounterUser` a **Standard user** (not administrator): anyone at the counter uses this desktop.

## Step 2. Network, updates, power

**Where:** Counter PC, **administrator** account.

1. Connect the PC to the restaurant router (cable is best). Open https://order.bangaruvakili.in: the menu must load.
2. Settings → Windows Update: install everything pending and restart now. Then set **Active hours** to the
   restaurant's opening hours, so Windows never restarts during service.
3. Settings → System → Power: **Sleep = Never** when plugged in (the screen may turn off; the PC must not sleep).

## Step 3. Browser, as CounterUser

**Where:** Counter PC, signed in as **CounterUser**.

1. Sign out of the administrator account and sign in as **CounterUser**.
2. Open Edge (or Chrome). Settings → **On startup** → **Open tabs from the previous session**
   (Chrome: **Continue where you left off**), so the Counter screen comes back after a restart.
3. Turn the volume up and check the speakers play sound.

## Step 4. Pair the Counter screen

**Where:** your **phone** (Admin) and the **Counter PC** (CounterUser, normal browser window).

1. **On your phone**, in Admin: **Staff** (`/admin/staff`) → tab **Paired Terminals** →
   **Terminal Name** `Counter PC 1`, **Role** `COUNTER` → **+ Add Terminal (A-17)**. The terminal appears in the
   list as **Unpaired**.
2. In that row click **8-Char Code (A-19)**. An 8-character **pairing code** appears (**Copy Code** next to it).
   It works **once**, for **10 minutes**, and burns after 5 wrong tries. Have the Counter PC ready before you click.
3. **On the Counter PC**, open https://order.bangaruvakili.in/pair, type the code, optionally a
   **Terminal Label**, and click **Pair & Launch Terminal**. The Counter screen opens.
4. Right-click the tab → **Pin**. Click the padlock left of the address → **Site permissions** → **Sound: Allow**.
5. In Admin on your phone, **Paired Terminals** now shows `Counter PC 1` as **Paired** with a recent **Last Seen**.

The code expired or was mistyped 5 times? Click **8-Char Code (A-19)** again in the same row
(each new code cancels the previous one) and try again.

## Step 5. Check the Counter screen

**Where:** Counter PC, CounterUser.

1. The main board (`/counter`) loads without errors.
2. **Menu** (`/counter/menu`), **History** (`/counter/history`) and **Settlements** (`/counter/settlements`) open.
3. Do **not** place and accept a real order yet: **Accept & Print KOT** needs the kitchen printer. The first real
   order is done at the end of the printer guide.

## Step 6. Start by itself after a power cut (Autologon + BIOS)

**Where:** Counter PC, **administrator** account.

After a power cut the PC must reach CounterUser's desktop with nobody at the keyboard (later the print agent starts
there). Microsoft's **Sysinternals Autologon** does this and stores the password encrypted (not in plain text).

1. Download Autologon from Microsoft: https://learn.microsoft.com/sysinternals/downloads/autologon
2. Run `Autologon64.exe` as administrator. Enter `CounterUser`, `.` as the domain (a local account) and its
   password. Click **Enable**.
3. Restart the PC and enter the **BIOS/UEFI** (often `F2`, `Del` or `F10` while it starts; the key is shown briefly).
   Set **Restore on AC power loss** (also **AC Back** or **After Power Failure**) to **Power On**. Save and exit.

## Step 7. Restart test

1. Restart the PC and **do not touch** the keyboard or mouse.
2. It must sign in as **CounterUser** by itself, open the browser, and show the Counter screen **still paired**
   (no `/pair` page).

If it stops at the sign-in screen, redo Step 6. If the browser opens without the Counter tab, redo Step 3.2.
If it shows `/pair`, redo Step 4.

## Step 8. Backup counter on a phone (recommended)

If the Counter PC fails during service, the counter can continue on a phone (BD-64: Admin from any device, plus a
pre-paired backup phone).

1. Repeat Step 4 with **Terminal Name** `Counter backup phone`, **Role** `COUNTER`, typing the code at `/pair` on
   the backup phone.
2. Keep that phone charged at the counter. Use it once a month so its pairing does not expire (30 days without use).

---

## Checklist

- [ ] Admin works on your phone, recovery codes on paper (before install day)
- [ ] Administrator account has a password; `CounterUser` is a Standard user with a password (Step 1)
- [ ] Updates done, active hours set, sleep off (Step 2)
- [ ] Browser reopens previous tabs; sound works (Step 3)
- [ ] Counter screen paired, tab pinned, sound allowed; Admin shows it in **Paired Terminals** (Step 4)
- [ ] Counter pages open (Step 5)
- [ ] Autologon on, BIOS power-on set (Step 6)
- [ ] Restart test passed with nobody at the keyboard (Step 7)
- [ ] Backup phone paired (Step 8, recommended)

**Next:** [CONNECT_PRINTERS_STEP_BY_STEP.md](CONNECT_PRINTERS_STEP_BY_STEP.md).

## If something goes wrong

| What you see | What to do |
|---|---|
| Admin asks for a WhatsApp code that never arrives | Wait 30 s and tap **Resend WhatsApp OTP**, or type one recovery code from paper instead |
| Your phone's Admin suddenly shows the sign-in page | You signed in to Admin on another device (one device at a time). Sign in again |
| `/pair` says the code is wrong or expired | Codes last 10 minutes and burn after 5 wrong tries. Click **8-Char Code (A-19)** again in **Paired Terminals** |
| The Counter screen jumps to `/pair` | Its pairing ended (30 days without use, **Revoke (A-20)**, a new code for it, or an Admin sign-in in the same browser window). Pair again (Step 4) |
| No sound on a new order | Tab muted or site sound blocked: padlock → **Sound: Allow**; check the volume |
| PC stops at the Windows sign-in screen after a restart | Redo Autologon (Step 6) |
| PC stays off after power returns | BIOS power-on setting (Step 6.3) |
