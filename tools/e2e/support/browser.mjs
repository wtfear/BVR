// Shared by the E2E files: Chromium, the API origin, and stand-ins for the two third-party scripts (Slice 4.10).
import { createHmac, randomInt, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

// playwright is an apps/web devDependency (BD-90 c); resolve it from there (pnpm keeps packages strict).
export const { chromium } = createRequire(new URL('../../../apps/web/package.json', import.meta.url))('playwright');
const pg = createRequire(new URL('../../../packages/db/package.json', import.meta.url))('pg');

export const BASE = process.env.E2E_BASE_URL;
if (!BASE) throw new Error('E2E_BASE_URL is not set: run `pnpm verify:slice3` (it starts the API and the web preview)');

const js = (body) => ({ status: 200, contentType: 'text/javascript', body });

/** Cloudflare's widget answers at once; Cashfree's checkout records the session it was given and, as the real one does
 * while it redirects, never resolves. */
export async function stubThirdParties(context) {
  await context.route('https://challenges.cloudflare.com/**', (r) => r.fulfill(js(
    "window.turnstile = { render: (_el, o) => { setTimeout(() => o.callback('e2e-turnstile-token'), 0); return 'w1'; }, reset() {}, remove() {} };")));
  await context.route('https://sdk.cashfree.com/**', (r) => r.fulfill(js(
    'window.Cashfree = () => ({ checkout: (o) => { window.__paymentSessionId = o.paymentSessionId; return new Promise(() => {}); } });')));
}

/** The newest mock WhatsApp code sent to this number since `since` (A-24, development only). */
export async function whatsappCode(phone, since = 0) {
  for (let i = 0; i < 50; i++) {
    const { messages } = await (await fetch(`${BASE}/api/dev/mock-wa`)).json();
    const m = messages.find((x) => x.to === `+91${phone}` && x.template === 'returning_cod_otp' && Date.parse(x.at) >= since);
    if (m) return m.params[0];
    await new Promise((ok) => setTimeout(ok, 100));
  }
  throw new Error('no WhatsApp code arrived within 5 s');
}

/** A webhook signed as Cashfree signs it (BD-69): HMAC-SHA256(client secret, timestamp + raw body). */
export function cashfreeWebhook(payload, secret = process.env.E2E_CASHFREE_SECRET) {
  const raw = JSON.stringify(payload);
  const ts = String(Date.now());
  return fetch(`${BASE}/api/webhooks/cashfree`, { method: 'POST', body: raw, headers: {
    'content-type': 'application/json', 'x-webhook-timestamp': ts, 'x-webhook-signature': createHmac('sha256', secret).update(ts + raw).digest('base64') } });
}

/** One query on the run's throwaway database. */
export async function query(text, values) {
  const c = new pg.Client({ connectionString: process.env.E2E_ADMIN_DATABASE_URL });
  await c.connect();
  try { return (await c.query(text, values)).rows; } finally { await c.end(); }
}

/** A paid order in ORDER_PLACED, made through the public API as the checkout page would. Returns { id, version }. */
export async function placePrepaidOrder(phone) {
  const call = async (method, path, body, headers = {}) => {
    const r = await fetch(`${BASE}/api${path}`, { method, headers: { 'content-type': 'application/json', origin: BASE, ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
    if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
    return r.json();
  };
  const menu = await call('GET', '/menu');
  const item = menu.categories.flatMap((c) => c.items).find((i) => i.name === 'Chicken Dum Biryani');
  const { session_id: sid, menu_version } = await call('POST', '/checkout/sessions', {});
  await call('PATCH', `/checkout/sessions/${sid}/cart`, { items: [{ variant_id: item.variants[0].id, qty: 2 }], special_instructions: 'Less spicy' });
  await call('POST', `/checkout/sessions/${sid}/details`, { customer_name: 'E2E Customer', phone, dpdp_consent: true, dpdp_consent_version: 'v1.0',
    address: { label: 'Home', house_no: '4-2-118', colony_or_street: 'Ramagiri Main Road', landmark: 'Opposite SBI', area_tag: 'Ramagiri', lat: 17.0575, lng: 79.2684 } });
  const paid = await call('POST', `/checkout/sessions/${sid}/prepaid`, { menu_version }, { 'idempotency-key': randomUUID() });
  const [{ amount_paise }] = await query('SELECT amount_paise FROM payment_attempts WHERE id = $1', [paid.attempt_id]);
  const hook = await cashfreeWebhook({ type: 'PAYMENT_SUCCESS_WEBHOOK', data: { order: { order_id: paid.gateway_order_id }, payment: {
    cf_payment_id: `e2e-${paid.attempt_id.slice(-12)}`, payment_amount: amount_paise / 100, bank_reference: '412345678901', payment_group: 'upi' } } });
  if (!hook.ok) throw new Error(`webhook ${hook.status}`);
  return (await query('SELECT id, version FROM orders WHERE checkout_session_id = $1', [sid]))[0];
}

/**
 * Signs a seeded Admin or rider in through the real pages: dev PIN (DX:L223), an Admin's WhatsApp code, then the forced
 * change of the seeded PIN (a new one each time: the run's database is thrown away).
 */
export async function staffPage(browser, phone, home, viewport) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  await page.goto(`${BASE}/staff/login`);
  await page.locator('#staff-phone').fill(phone);
  await page.locator('#staff-pin').fill('123456');
  await page.getByRole('button', { name: 'Sign In' }).click();
  if (home === '/admin') {
    await page.locator('#admin-otp').fill(await whatsappCode(phone));
    await page.getByRole('button', { name: 'Verify & Open Admin Console' }).click();
  }
  await page.locator('#cur-pin').fill('123456');
  const pin = `27${randomInt(1000, 9999)}`;
  await page.locator('#new-pin').fill(pin);
  await page.locator('#confirm-pin').fill(pin);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((u) => u.pathname === home);
  return { context, page };
}

/** Pairs a Counter browser as on install day: the Admin makes a one-time code for a device, the terminal types it at /pair. */
export async function counterPage(browser, adminPage, viewport) {
  const code = await adminPage.evaluate(async () => {
    const post = async (path, body) => (await fetch(`/api/admin/devices${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    const { id } = await post('', { name: 'E2E Counter', role: 'COUNTER' });
    return (await post(`/${id}/pairing-code`, {})).code;
  });
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  await page.goto(`${BASE}/pair`);
  await page.getByLabel(/code/i).first().fill(code);
  await page.getByRole('button', { name: 'Pair & Launch Terminal' }).click();
  await page.waitForURL((u) => u.pathname === '/counter');
  return { context, page };
}
