# Set Up the Counter PC: Step by Step

For: the owner, on install day at the restaurant. Written 2026-12-16.
**Do this guide first.** Connect the printers afterwards with
[CONNECT_PRINTERS_STEP_BY_STEP.md](CONNECT_PRINTERS_STEP_BY_STEP.md).

**Three rules that avoid confusion:**

1. **On the Counter PC use the Edge shortcut (Step 5). Do not click Install app.** The shortcut starts by itself after a
   restart. The **Install app** button on the pairing page is for phones and tablets (Step 8).
2. **Only the Counter signs in on the Counter PC's normal Edge.** Admin stays on your phone.
3. **Petpooja and our app run in the same Windows login.** Windows shows one login at a time, so two logins would hide one
   of the two apps.

**`CounterUser` in this guide means the Windows login where Petpooja opens.** Step 1 shows how to find its name.
`Counter PC 1` is an example too. Use your real names. Never put a PIN, WhatsApp code, recovery code,
pairing code or print key in Git, a chat, WhatsApp or a screenshot.

## Petpooja and our app on one PC

| | Petpooja (dine-in) | Our app (website orders) |
|---|---|---|
| Opens as | Its own program, as today | Its own window, **Nagaraju Counter** |
| Printers | The printers it uses today. **Change nothing** | **2 new printers of its own**, with a network (LAN) port |
| How it prints | As today | Our print program sends straight to the 2 new printers' network addresses. It does not use the Windows printer list, so do not add the new printers to Windows or to Petpooja |
| Bills | Dine-in bills | Website order bills. Do not type website orders into Petpooja as well |

- Change between the two with **Alt+Tab** or the taskbar. Keep both open all day.
- After the printer guide, a small alert shows on top of Petpooja when a website order is waiting, with a sound.
- Put bright tape on our kitchen printer, so the cooks never mix the two kinds of slips.
- Not yet tested on a real PC with Petpooja: Step 7 and the printer guide test it on install day. Do them at a quiet
  time, not during service.

**Names on the screen.** This guide uses the new plain words (the update of December 2026, BD-132). If your screen still
shows an old name, it is the same thing:

| Where | Old name | New name |
|---|---|---|
| Admin | Staff & Devices → **Staff PIN Accounts** | Staff & devices → **People** |
| Admin | **Paired Terminals** | **Counter and kitchen screens** |
| Admin | **+ Add Terminal (A-17)**, **8-Char Code (A-19)**, **Revoke (A-20)** | **Add screen**, **Get code**, **Remove** |
| Admin | **Print-Agent Machine Tokens** → **Mint Token**, **Copy Token** | **Print program** → **Make a key**, **Copy key** |
| Pairing page | **Pair Terminal Device** → **Pair & Launch Terminal** | **Connect this screen** → **Connect** |
| Counter | Settlements, Menu OOS, History | **Rider cash**, **Menu**, **Past orders** |
| Counter | **Accept & Print KOT**, **Assign Rider & Print Bill** | **Accept and print**, **Give to a rider (the bill prints)** |
| Counter | Printer **OFFLINE** / **ONLINE** | **Not connected** / **Ready** |

---

## Everything you need (read this list first)

### 1. Hardware

| Item | Requirement | How to check |
|---|---|---|
| Counter PC | Windows 10 or 11, **64-bit** | Settings → System → **About** → *System type* says **64-bit operating system** |
| Network | A **LAN cable** from the Counter PC to the restaurant router (Wi-Fi works but a cable is more reliable) | The menu at https://order.bangaruvakili.in loads |
| Router | The same router the printers will use later | - |
| Speakers | Built-in or external, working (the print agent plays the new-order chime and alarms through them) | Play any sound |
| Power | Mains; a **UPS** (inverter battery) for the PC and router is strongly recommended | - |
| Backup internet | A phone with mobile data that can share a **hotspot** (if the shop internet fails) | Turn the hotspot on and connect the PC once |
| Backup phone (recommended) | Any smartphone with a browser, kept at the counter | Step 8 |
| Your phone | With WhatsApp on the Admin mobile number | You can sign in to Admin |

### 2. Software on the Counter PC

| Software | Install? | Where it comes from | Used in |
|---|---|---|---|
| Windows 10/11 64-bit | Already there | - | everything |
| **Microsoft Edge** | Already in Windows. **Use Edge for the Counter** (not Chrome): the Counter app shortcut in Step 5 opens Edge | Microsoft | Steps 3-5 (the Counter app) |
| **Windows PowerShell** | Already in Windows, nothing to install | Microsoft | printer guide only |
| **Sysinternals Autologon** | **Download** (one small zip, no installer) | Microsoft: https://learn.microsoft.com/sysinternals/downloads/autologon | Step 6 |
| `nagaraju-print-agent.exe` + `install-agent.ps1` | **Copy** from the USB stick (not used in this guide) | Your PC (`build-usb.ps1`) | printer guide Steps 4-7 |

**Do NOT install on the Counter PC:** Go, Node.js, pnpm, Git, Docker, the BVR source code, printer drivers (the
agent prints over the network without any driver), or remote-control apps (AnyDesk, TeamViewer and similar: anyone
who gets in controls the counter). If one is already there for Petpooja support, set it to ask before every connection,
and open it only while you are on the phone with them. Nothing else is needed.

### 3. Files to copy

| File | From | To (on the Counter PC) | When |
|---|---|---|---|
| The whole `counter-usb` folder: `nagaraju-print-agent.exe`, `install-agent.ps1`, `SHA256SUMS.txt`, `README.txt` | USB stick (made on your PC by `infra\counter\build-usb.ps1`) | `C:\Setup` | Printer guide Step 4 (you may copy it today already) |
| `AutoLogon.zip` (unzip it) | Microsoft download page above (or download it on your PC and bring it on the same USB stick) | `C:\Setup\Autologon` | Step 6 |

This guide copies no other files. Nothing from the BVR folder except the `counter-usb` folder ever goes to the
restaurant.

### 4. What you run, step by step

| Step | You run / open | Signed in to Windows as |
|---|---|---|
| 1 | Settings → Accounts (find the login Petpooja uses) | the login Petpooja uses |
| 2 | Settings → Windows Update; Settings → System → Power | administrator |
| 3 | Edge first-run questions, speakers | CounterUser |
| 4 | Admin on your phone; https://order.bangaruvakili.in/counter/pair on the Counter PC | CounterUser |
| 5 | The **Nagaraju Counter** app shortcut (Edge app mode), copied into `shell:startup` | CounterUser |
| 6 | `C:\Setup\Autologon\Autologon64.exe` (right-click → **Run as administrator**); the BIOS menu | administrator |
| 7 | Restart, touch nothing: the Counter app must open by itself | (signs in by itself) |
| 8 | `counter.bangaruvakili.in` on the backup phone: install, then pair | - |

No command line is used in this guide. PowerShell commands come only in the printer guide.

### 5. Accounts, passwords and codes to have ready

| What | Who has it | Used in |
|---|---|---|
| Counter PC **administrator** account + password | you | Steps 1, 2, 6 |
| The Windows name and password of the login **Petpooja** uses (**CounterUser** in this guide; Step 1 shows how to find it) | you or the counter staff | Steps 1, 6 |
| Admin **mobile + PIN** and the phone that receives the **WhatsApp code** | you | Steps 4, 8 |
| Admin **recovery codes** (on paper) | you | if WhatsApp fails |
| Restaurant Wi-Fi / router password | restaurant | Step 2 (and printer guide Step 3) |

Never type these into a chat or photograph them.

---

## Before install day (from home)

| # | Check | Where | Done |
|---|---|---|---|
| 1 | The website is live: https://order.bangaruvakili.in opens the menu | any browser | [ ] |
| 2 | The **first Admin** exists (deploy guide `FIRST_DEPLOY_SETUP.md` Part 8d) | server | [ ] |
| 3 | You can sign in to Admin on **your phone**: https://order.bangaruvakili.in/admin → mobile + PIN → the 6-digit **WhatsApp code** | phone | [ ] |
| 4 | The 10 **recovery codes** are written on paper and kept safe (they replace the WhatsApp code if WhatsApp fails) | paper | [ ] |
| 5 | Shop hours, menu and delivery area are filled in Admin (needed for the first real order) | phone | [ ] |
| 6 | At least one rider account exists (Admin → **Staff & devices** → **People** → **Add staff**), so an order can be given to a rider | phone | [ ] |
| 7 | The staff apps version is live: https://order.bangaruvakili.in/counter/pair shows **Connect this screen** (not "404"). If not, do [STAFF_APPS_STEP_BY_STEP.md](STAFF_APPS_STEP_BY_STEP.md) Step 2 first | any browser | [ ] |
| 8 | USB folder built on your PC (only needed for the printers, but make it now): `infra\counter\build-usb.ps1` | your PC | [ ] |

Item 8, on your PC in the BVR folder:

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
| **Your phone** | Admin in the browser | Pairing codes, menu, staff, store hours. You can install it as the **BV Admin** app from `admin.bangaruvakili.in` |

- **The Counter screen is a web page** (`/counter`) that we run **like an app** (Step 5): its own window, opened by
  itself at sign-in, no address bar. Edge is "paired" once with a one-time code from Admin and stays signed in (it is
  signed out only after **30 days without use**, or if you remove it in Admin).
- **The sound comes from the print agent**, not the page: the new-order chime, the unprinted-KOT alarm and the
  always-on-top alert pill start working once the printer guide installs the agent.
- **Admin works on one device at a time.** Signing in to Admin on another device signs the previous one out
  (`SESSION_REPLACED`). Just sign in again on your phone afterwards.
- **Never sign in to Admin in the Counter's normal browser window.** The Counter screen and Admin keep their
  sign-in in the same browser cookies, so an Admin sign-in there replaces the Counter's pairing. When Admin is
  needed on the Counter PC (only for the print key), use an Edge **InPrivate window** (`Ctrl+Shift+N`).

---

## Step 1. Find the Windows login that Petpooja uses

**Where:** Counter PC. Switch it on and sign in the way the counter staff do every day.

1. Open **Petpooja**. If it opens and works, this is the right login. Close nothing.
2. Find the login's real name. Start → type `PowerShell` → open it, and run:

   ```powershell
   whoami
   ```

   It answers like `counter-pc\ravi`. The part **after** the `\` is the name: here `ravi`. Write it down:
   `______________`. **Wherever this guide says `CounterUser`, use that name.**
3. Settings → **Accounts** → **Your info**. Look under the name and write down what you see:

   | You see | What it means |
   |---|---|
   | **Local account** | Good. Go on |
   | An **email address** | A Microsoft account. Everything works, but **stop before Step 6** and ask: the automatic sign-in needs other details |
   | **Administrator** | Works. But then anyone at the counter can change this PC, so use it only for Petpooja and the Counter |
   | No word *Administrator* | Safer. For the steps marked *administrator* you need the name and password of an administrator login on this PC |

4. **Password.** Does Windows ask for a password when the PC starts? Write it down safely: Step 6 needs it. If it asks for
   nothing, set one: Settings → Accounts → **Sign-in options** → **Password** → **Add**. A short PIN is not the
   password; Step 6 needs the password.

**Only if the PC has no Petpooja yet:** make a new login. Settings → Accounts → Other users → **Add account** →
*I don't have this person's sign-in information* → *Add a user without a Microsoft account* → name `CounterUser` and a
password. Then install Petpooja and our app both in that login.

## Step 2. Network, updates, power

**Where:** Counter PC, **administrator** account.

1. Connect the PC to the restaurant router (cable is best). Open https://order.bangaruvakili.in: the menu must load.
2. Settings → Windows Update: install everything pending and restart now. Then set **Active hours** to the
   restaurant's opening hours, so Windows never restarts during service.
3. Settings → System → Power: **Sleep = Never** when plugged in (the screen may turn off; the PC must not sleep).

## Step 3. Browser, as CounterUser

**Where:** Counter PC, signed in as **CounterUser**.

1. If you used the administrator login in Step 2, sign out and sign in as **CounterUser** (the Petpooja login).
2. Open **Microsoft Edge** and finish its first-run questions (no sign-in to a Microsoft account is needed).
3. Turn the volume up and check the speakers play sound.

## Step 4. Pair the Counter screen

**Where:** your **phone** (Admin) and the **Counter PC** (CounterUser, normal Edge window).

1. **On your phone**, in Admin: **Staff & devices** (`/admin/staff`) → **Counter and kitchen screens** →
   **Name** `Counter PC 1`, **Used as** `Counter` → **Add screen**. It appears in the list with the note
   **Needs a code**.
2. In that row press **Get code**. An 8-character **code** appears (with a **Copy code** button).
   It works **once**, for **10 minutes**, and burns after 5 wrong tries. Have the Counter PC ready before you click.
3. **On the Counter PC**, in Edge open https://order.bangaruvakili.in/counter/pair, type the code, optionally a
   **Name of this screen**, and press **Connect**. The Counter screen opens.
   Ignore the **Install app** box under it on this PC: Step 5 does that job.
4. In Admin on your phone, the list now shows `Counter PC 1` as **Connected**, with the time it was **Last used**.

The code expired or was mistyped 5 times? Press **Get code** again in the same row
(each new code cancels the previous one) and try again.

## Step 5. Run the Counter like an app, and check it

**Where:** Counter PC, signed in as **CounterUser**. **Before you start:** Steps 1 to 4 are done, and Edge shows the
Counter screen (not the pairing page).

Like a restaurant billing program (for example PetPooja), the Counter must open by itself when the PC starts, in its
own window, and stay up all day. It is a web page, so we use Edge's **app mode**: its own window and taskbar icon, no
address bar or tabs, opened straight on the Counter screen, with the same pairing as Step 4.

1. **Create the Counter app shortcut.** Right-click the desktop → **New** → **Shortcut**. In *Type the location of
   the item* paste exactly:

   ```
   "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" --app=https://order.bangaruvakili.in/counter --start-maximized
   ```

   Click **Next**, name it `Nagaraju Counter`, **Finish**. (If Windows says the file is not found: Start → type
   Edge → right-click → **Open file location** → right-click Edge → **Properties** → use that *Target* path.)
2. Close the normal Edge window. Double-click **Nagaraju Counter**: the Counter opens in its own window, without an
   address bar, already paired. Right-click its taskbar icon → **Pin to taskbar**.
3. **Open it at every sign-in.** Press `Win+R`, type `shell:startup`, press Enter, and copy the **Nagaraju Counter**
   shortcut into the folder that opens.
4. **Stop Edge putting it to sleep.** Edge → Settings → **System and performance**: turn **off**
   *Save resources with sleeping tabs* and *Efficiency mode*.
5. **Stop Windows interrupting.** Settings → Personalization → Lock screen → **Screen saver: None**.
   Settings → System → Notifications → **Additional settings**: turn off the tips and suggestions.
6. **Check the Counter pages.** Open each page once from the top menu. Each must open without a red error:

   | Page | What you must see |
   |---|---|
   | **Orders** | Three lists: New orders, In the kitchen, Out for delivery |
   | **Rider cash** | Your riders and the cash to collect, or no riders yet |
   | **Menu** | Your dishes, each with an on/off switch |
   | **Refunds** (new in the update) | "No refunds to do", or refunds waiting |
   | **Past orders** | Today's orders, or none |

7. **Check the top of the screen:**
   - The shop shows **Open** or **Closed**, the same as in Admin on your phone.
   - Both printers show **Not connected**. That is right until the printer guide is done.
   - There is a **bell** (new in the update). New orders and problems pop up for a few seconds and stay in the bell's list.
8. Do **not** place and accept a real order yet: **Accept and print** needs the kitchen
   printer. The first real order is at the end of the printer guide.

**Is Step 5 finished?** Close the Counter window, sign out of Windows and sign in again as CounterUser. The Counter must
open by itself, in its own window, without asking for a code. If it does, go to Step 6.

**The update needs nothing from you on this PC.** When the new version goes live, close the Counter window and open it
again once. The pairing stays.

**Already clicked Install app on this PC?** No harm: that app (**BV Counter**) opens the same Counter. Remove it so there
is only one Counter window: Edge → `edge://apps` → **BV Counter** → **Uninstall**. Do not tick *clear data*, or you must
pair again.

**Where the sound comes from.** The Counter page itself is silent, also with the bell and the pop-ups. The **new-order chime**, the loud
**unprinted-KOT alarm** and the always-on-top **alert pill** come from the **print agent** on this PC, installed by
the printer guide. Until then, watch the screen for new orders.

**What no app can cover: the internet.** Online orders arrive over the internet, so the Counter (like any
online-order system) needs it. Keep the router on the UPS, and keep a phone with mobile data ready as a hotspot: if
the shop internet fails, connect the Counter PC to the hotspot and carry on. The agent's pill shows when the link to
the server is down.

## Step 6. Start by itself after a power cut (Autologon + BIOS)

**Where:** Counter PC, **administrator** account.

After a power cut the PC must reach CounterUser's desktop with nobody at the keyboard (later the print agent starts
there). Microsoft's **Sysinternals Autologon** does this and stores the password encrypted (not in plain text).

1. Download **AutoLogon.zip** from Microsoft: https://learn.microsoft.com/sysinternals/downloads/autologon and
   unzip it to `C:\Setup\Autologon` (right-click → **Extract All**).
2. Right-click `C:\Setup\Autologon\Autologon64.exe` → **Run as administrator** and accept the licence. Enter `CounterUser`, `.` as the domain (a local account) and its
   password. Click **Enable**.
3. Restart the PC and enter the **BIOS/UEFI** (often `F2`, `Del` or `F10` while it starts; the key is shown briefly).
   Set **Restore on AC power loss** (also **AC Back** or **After Power Failure**) to **Power On**. Save and exit.

## Step 7. Restart test

1. Restart the PC and **do not touch** the keyboard or mouse.
2. It must sign in as **CounterUser** by itself and open the **Nagaraju Counter** window by itself, showing the
   Counter screen **still paired** (no pairing page).
3. **Petpooja:** open it (or check it opened by itself, if it did before). Both stay open; **Alt+Tab** goes from one to the
   other. Print one bill from Petpooja: it must come out of Petpooja's own printer, as before.
4. Leave it running for an hour: it must still show new data (the board updates live) and never sleep.

If it stops at the sign-in screen, redo Step 6. If the Counter window does not open, redo Step 5.3.
If it shows the pairing page, redo Step 4.

## Step 8. Backup counter on a phone (recommended)

If the Counter PC fails during service, the counter can continue on a phone (BD-64: Admin from any device, plus a
pre-paired backup phone).

1. On the backup phone open `counter.bangaruvakili.in` (or https://order.bangaruvakili.in/counter) in Chrome.
2. Tap **Install app** → **Install**, and open **BV Counter** (brown receipt icon) from the home screen. On an iPhone:
   Safari → **Share** → **Add to Home Screen**.
3. On your own phone, in Admin, do Step 4.1 and 4.2 again with **Name** `Counter backup phone`, **Used as**
   `Counter`. It needs its **own** row and code; the Counter PC's code would unpair the PC.
4. Type the code in the BV Counter app → **Connect**.
5. This phone has **no print agent**, so it makes no sound for a new order. If the Counter PC is off, nothing prints
   either: watch the screen and tell the kitchen the order yourself.
6. Keep that phone charged at the counter. Use it once a month so its pairing does not expire (30 days without use).

---

## Checklist

- [ ] Admin works on your phone, recovery codes on paper (before install day)
- [ ] The login Petpooja uses is known, with its name and password written down safely (Step 1)
- [ ] Updates done, active hours set, sleep off (Step 2)
- [ ] Edge set up; speakers work (Step 3)
- [ ] Counter screen paired; Admin shows it **Connected** (Step 4)
- [ ] **Nagaraju Counter** app shortcut on the taskbar and in `shell:startup`; sleeping tabs and efficiency mode off; Counter pages open (Step 5)
- [ ] Mobile hotspot phone ready as backup internet (Step 5)
- [ ] Autologon on, BIOS power-on set (Step 6)
- [ ] Restart test passed with nobody at the keyboard; Counter app opened by itself (Step 7)
- [ ] Petpooja still opens and prints as before, next to the Counter (Step 7)
- [ ] Only **one** Counter window on the PC (shortcut, not the installed app) (Step 5)
- [ ] Backup phone: BV Counter installed and paired with its own code (Step 8, recommended)

**Next:** [CONNECT_PRINTERS_STEP_BY_STEP.md](CONNECT_PRINTERS_STEP_BY_STEP.md).

## If something goes wrong

| What you see | What to do |
|---|---|
| Admin asks for a WhatsApp code that never arrives | Wait 30 s and tap **Send a new code**, or tap **Backup code** and type one recovery code from paper |
| Your phone's Admin suddenly shows the sign-in page | You signed in to Admin on another device (one device at a time). Sign in again |
| The pairing page says the code is wrong or expired | Codes last 10 minutes and burn after 5 wrong tries. Press **Get code** again in Admin (Step 4) |
| The Counter screen jumps to the pairing page | Its pairing ended (30 days without use, **Remove** in Admin, a new code for it, or an Admin sign-in in the same browser window). Pair again (Step 4) |
| No sound on a new order | The sound comes from the print agent: it works only after the printer guide. Then check the volume and that the agent window is running |
| The pairing address shows "404" | The new version is not live yet. Use https://order.bangaruvakili.in/pair until it is |
| A short link (`counter.bangaruvakili.in`) shows error 522 | Its Cloudflare rule is missing ([STAFF_APPS_STEP_BY_STEP.md](STAFF_APPS_STEP_BY_STEP.md) Step 1). Use the full link |
| The Counter window did not open after sign-in | Check the **Nagaraju Counter** shortcut is in `shell:startup` (Step 5.3); double-click it to open now |
| The Counter window shows the customer menu | It was installed from the customer page, or before BD-131. Remove that app and use the Step 5 shortcut |
| Petpooja is not there after the restart | The PC signed in to another Windows login. Sign in to the one Petpooja uses, and redo Step 6 with that name |
| Shop internet is down | Connect the Counter PC to the mobile hotspot; the Counter carries on |
| PC stops at the Windows sign-in screen after a restart | Redo Autologon (Step 6) |
| PC stays off after power returns | BIOS power-on setting (Step 6.3) |
