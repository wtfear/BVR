# Staff apps and short links: set up and test

The one page for the Admin, Delivery, Counter and Kitchen apps (BD-131). Other guides point here.

## Which link is for whom

| Person | Short link (send this) | Full link (always works) | How they get in | App name |
|---|---|---|---|---|
| Owner | `admin.bangaruvakili.in` | https://order.bangaruvakili.in/admin | Mobile + PIN + WhatsApp code | BV Admin |
| Rider | `delivery.bangaruvakili.in` | https://order.bangaruvakili.in/delivery | Mobile + PIN | BV Delivery |
| Counter backup phone (the Counter PC uses its own shortcut) | `counter.bangaruvakili.in` | https://order.bangaruvakili.in/counter | 8-character pairing code | BV Counter |
| Kitchen tablet (optional) | `kot.bangaruvakili.in` | https://order.bangaruvakili.in/kot | 8-character pairing code | BV Kitchen |
| Customer | `order.bangaruvakili.in` | https://order.bangaruvakili.in | Nothing | not for staff |

- The spelling is **delivery**, not "delivary".
- The kitchen works with the KOT **printer**. The Kitchen tablet is needed only if Admin → **Shop & hours** → **Shop details** →
  **Kitchen** is set to **Kitchen screen**.
- The old links `/staff/login` and `/pair` still work, but they have no Install button.

## Order of work

| Step | Who | Needs |
|---|---|---|
| 1. Cloudflare: 4 redirect rules | Owner | nothing (the 4 DNS names exist since 2026-12-16) |
| 2. Put the new version live | Claude pushes, owner approves the deploy | owner's OK |
| 3. Create the logins | Owner, in Admin | step 2 |
| 4. Install on each device | Each person | steps 1 to 3 |
| 5. Tests | Owner | step 4 |

**Do not install any app before step 2.** The old version installs the customer menu instead.

## Step 1. Cloudflare: four redirect rules (about 5 minutes)

Until this is done the short links show Cloudflare error **522**. That is expected.

1. Open https://dash.cloudflare.com → **bangaruvakili.in** → **Rules** → **Overview**.
2. **Create rule** → **Redirect Rule**.
3. Choose **Wildcard pattern** and fill in row 1 of this table:

   | Rule name | Request URL | Target URL |
   |---|---|---|
   | `admin app` | `http*://admin.bangaruvakili.in/*` | `https://order.bangaruvakili.in/admin` |
   | `delivery app` | `http*://delivery.bangaruvakili.in/*` | `https://order.bangaruvakili.in/delivery` |
   | `counter app` | `http*://counter.bangaruvakili.in/*` | `https://order.bangaruvakili.in/counter` |
   | `kitchen app` | `http*://kot.bangaruvakili.in/*` | `https://order.bangaruvakili.in/kot` |

4. **Status code: 302**. **Preserve query string: off**. Click **Deploy**.
5. Repeat for rows 2, 3 and 4.

Do **not**:
- make one rule with `*.bangaruvakili.in`: it would also catch `order.` and stop customers from ordering;
- change the DNS records `admin`, `delivery`, `counter`, `kot`. They point to `192.0.2.1`, a placeholder, on purpose.

✅ Type each short link in a browser. The address changes to `order.bangaruvakili.in/…`.

## Step 2. Put the new version live

Claude pushes after your OK. GitHub tests it, then waits for you: https://github.com/wtfear/BVR/actions → the newest
**deploy-prod** run → **Review deployments** → tick **production** → **Approve and deploy**. (Signed in to
GitHub as `wtfearb`. No such button means the run is still testing, or it went through without waiting.)

✅ https://order.bangaruvakili.in/delivery/login shows a box **Install Bangaru Vakili Delivery**.

## Step 3. Create the logins (in Admin)

- **Rider:** **Staff & devices** → **People** → **Add staff** → name, mobile, job **Rider**, a first 6-digit PIN. Tell
  the rider the PIN in person. The app makes them choose their own at the first sign-in.
- **Counter or Kitchen device:** **Staff & devices** → **Counter and kitchen screens** → a name, used as
  **Counter** or **Kitchen screen** → **Add screen** → **Get code**. The code works once, for 10 minutes.

(Your screen shows other names? See *Names on the screen* in
[COUNTER_SETUP_STEP_BY_STEP.md](COUNTER_SETUP_STEP_BY_STEP.md).)

## Step 4. Install on each device

Open the short link **before** signing in, because the Install box is on the sign-in page.

| Device | Do this |
|---|---|
| Android, Chrome | Tap **Install app** → **Install** |
| Windows, Edge or Chrome | Click **Install app** → **Install** |
| iPhone, Safari | **Share** → **Add to Home Screen** → **Add** |
| No button, only a sentence | Normal. Wait half a minute and tap the page once, or use the browser menu (⋮) → **Install app** |

Then open the app **from its icon** and sign in or pair there.

- **Tell riders:** with no signal, keep the app **open**. A delivery can be finished and is sent later. If the app is closed
  and opened with no signal, it cannot show the deliveries until the signal is back.

- **Counter PC:** follow [COUNTER_SETUP_STEP_BY_STEP.md](COUNTER_SETUP_STEP_BY_STEP.md) instead and do **not** click Install
  app there. Its Step 5 shortcut also starts the Counter by itself after a restart.
- **One staff login per browser.** Signing in to Admin in the Counter's browser replaces the Counter. Use another device,
  or a private window.
- Do not install the customer menu on staff devices.

## Step 5. Tests

Keep the store **paused** while testing. None of these tests places an order or takes money.

| # | Do this | Must happen | OK |
|---|---|---|---|
| 1 | Type each of the 4 short links | Each opens its own sign-in or pairing page on `order.bangaruvakili.in` | [ ] |
| 2 | Rider's phone: install from `delivery.` | A **green scooter** icon named BV Delivery | [ ] |
| 3 | Open that icon and sign in as the rider | Asks for a new PIN, then shows deliveries. **No address bar at any point** | [ ] |
| 4 | Close the app and open the icon again | Opens on deliveries, still signed in | [ ] |
| 5 | In the rider's Chrome open `admin.bangaruvakili.in` | **This page is for the Admin**. No admin page opens | [ ] |
| 6 | Rider app open on deliveries: turn on airplane mode, **do not close it** | A yellow offline bar; the deliveries stay on screen | [ ] |
| 7 | Now close the app and open it, still in airplane mode | The Delivery app opens with an error and a **Retry** button, not the customer menu. Airplane mode off → **Retry** → deliveries | [ ] |
| 8 | Owner's phone: install from `admin.` and sign in | A **dark shield** icon named BV Admin; opens the dashboard | [ ] |
| 9 | Backup phone: install from `counter.` and pair | A **brown receipt** icon named BV Counter; opens the board | [ ] |
| 10 | Any other phone: open `order.bangaruvakili.in` | The customer menu, with no staff Install box | [ ] |
| 11 | Admin → **Staff & devices** → **Remove** a **test** rider, then use their app | Back to the sign-in page | [ ] |

## If something goes wrong

| You see | Do this |
|---|---|
| Error 522 on a short link | Its redirect rule is missing or not deployed (Step 1) |
| "Too many redirects" on `order.` | A rule catches `order.` too. Delete any rule with `*.bangaruvakili.in` |
| The icon opens the customer menu | It was installed before Step 2 or from the customer page. Remove it, then install from the short link |
| An address bar inside the app | Remove the app and install it again from the short link |
| No Install box | You are already signed in, already inside the app, or on an old link. Open `/delivery/login`, `/admin/login`, `/counter/pair` or `/kot/pair` |
| Admin or the rider was signed out | The same account signed in on another device. One device at a time |

## To undo

Delete the four redirect rules in Cloudflare. The full links and the installed apps keep working.
