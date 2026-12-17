/* global window -- the page.waitForFunction callback runs in Chromium */
// Slice 4.10: the two ways a customer pays, menu to tracker, in Chromium against the built API with the mock adapters.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BASE, cashfreeWebhook, chromium, query, stubThirdParties, whatsappCode } from './support/browser.mjs';
import { lowContrast, unnamed } from './support/a11y.mjs';

let browser;
beforeAll(async () => { browser = await chromium.launch(); });
afterAll(async () => { await browser?.close(); });

const path = (r) => new URL(r.url()).pathname;

/** Menu → cart → details with consent → the payment step. */
async function toPayment(phone) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, permissions: ['geolocation'], geolocation: { latitude: 17.0575, longitude: 79.2684 }, // the seeded zone's centre
  });
  await stubThirdParties(context);
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('response', (r) => { if (path(r).startsWith('/api/') && r.status() >= 500) errors.push(`${r.status()} ${path(r)}`); });

  await page.goto(`${BASE}/`);
  await page.getByRole('button', { name: 'Accept recommended' }).click();
  await page.locator('article', { hasText: 'Chicken Dum Biryani' }).getByRole('button', { name: 'ADD +' }).click();
  await page.getByRole('button', { name: 'View Cart →' }).click();
  await page.locator('#cust-name').fill('E2E Customer');
  await page.locator('#cust-phone').fill(phone);
  await page.locator('#addr-house').fill('4-2-118');
  await page.locator('#addr-street').fill('Ramagiri Main Road');
  await page.locator('#addr-landmark').fill('Opposite SBI');
  const next = page.getByRole('button', { name: 'Continue to Payment →' });
  expect(await next.isDisabled(), 'no consent, no order (DPDP)').toBe(true);
  await page.locator('section[aria-label="DPDP Act consent"] input').check();
  // The seeded zone takes no address without a GPS pin (allow_manual_verify = false): the page must ask for the pin,
  // not tell a customer who may live next door that they are outside the delivery area.
  await next.click();
  await page.getByRole('alert').getByText('tap “Use My GPS Pin”').waitFor(); // it also pops up, because the box is above the screen (BD-132)
  await page.getByRole('button', { name: 'Use My GPS Pin (Optional)' }).click();
  await page.getByRole('button', { name: /17\.0575, 79\.2684/ }).waitFor();
  await next.click();
  await page.getByText('Step 2 of 2').waitFor().catch(async (e) => { throw new Error(`no payment step: ${await page.locator('body').innerText()}`, { cause: e }); });
  return { context, page, errors };
}

const orderRow = async (id) => (await query(`SELECT o.status, o.payment_mode, o.total_paise, (SELECT count(*)::int FROM orders p WHERE p.checkout_session_id = o.checkout_session_id) AS n FROM orders o WHERE o.id = $1`, [id]))[0];

describe('checkout, menu to tracker', () => {
  it('cash: a returning customer proves the phone by WhatsApp code; a wrong code places nothing, the right one exactly one order', async () => {
    const { context, page, errors } = await toPayment('9848000002');
    const since = Date.now();
    await page.getByRole('button', { name: 'Verify & Continue COD' }).click();
    const code = await (await page.getByLabel('OTP digit 1').waitFor(), whatsappCode('9848000002', since - 1000));

    const before = (await query('SELECT count(*)::int AS n FROM orders'))[0].n;
    await page.getByLabel('OTP digit 1').fill(code === '111111' ? '222222' : '111111');
    const refused = page.waitForResponse((r) => path(r).endsWith('/cod/verify-otp'));
    await page.getByRole('button', { name: 'Verify OTP & Place Order' }).click();
    expect((await refused).status()).toBe(422);
    expect((await query('SELECT count(*)::int AS n FROM orders'))[0].n).toBe(before);

    await page.getByLabel('OTP digit 1').fill(code);
    await page.getByRole('button', { name: 'Verify OTP & Place Order' }).dblclick(); // an impatient customer
    await page.waitForURL(/\/order\/[0-9a-f-]{36}\?t=/);
    await page.getByText('Order received and confirming with kitchen').waitFor();
    const order = await orderRow(new URL(page.url()).pathname.split('/')[2]);
    expect(order).toMatchObject({ status: 'ORDER_PLACED', payment_mode: 'COD', n: 1 });
    expect((await query('SELECT count(*)::int AS n FROM orders'))[0].n).toBe(before + 1);

    await page.goto(`${BASE}/`); // the cart is spent: no second order by going back
    await page.getByText('Chicken Dum Biryani').first().waitFor();
    expect(await page.getByRole('button', { name: 'View Cart →' }).count()).toBe(0);
    // BD-136: the second order starts with the first one's address and map pin; the consent box is empty again.
    await page.locator('article', { hasText: 'Chicken Dum Biryani' }).getByRole('button', { name: 'ADD +' }).click();
    await page.getByRole('button', { name: 'View Cart →' }).click();
    await page.getByText('This is the address from your last order.').waitFor();
    expect(await Promise.all(['#cust-phone', '#addr-house', '#addr-street', '#addr-landmark'].map((id) => page.locator(id).inputValue())))
      .toEqual(['9848000002', '4-2-118', 'Ramagiri Main Road', 'Opposite SBI']);
    expect(await page.locator('section[aria-label="DPDP Act consent"] input').isChecked()).toBe(false);
    await page.locator('section[aria-label="DPDP Act consent"] input').check();
    await page.getByRole('button', { name: 'Continue to Payment →' }).click();
    await page.getByText('Step 2 of 2').waitFor();
    expect(errors).toEqual([]);
    await context.close();
  });

  it('online: a first order must be prepaid; the order exists only after Cashfree confirms, and a repeated webhook adds none', async () => {
    const { context, page, errors } = await toPayment('9848000001');
    await page.getByRole('button', { name: 'Verify & Continue COD' }).click();
    await page.getByText(/first order/i).first().waitFor();
    expect([...await unnamed(page), ...await lowContrast(page, 4.5)], 'payment step, AA').toEqual([]);

    const prepaid = page.waitForResponse((r) => path(r).endsWith('/prepaid'));
    await page.getByRole('button', { name: /^Pay via UPI/ }).click();
    const paid = await (await prepaid).json();
    await page.waitForFunction((s) => window.__paymentSessionId === s, paid.payment_session_id);
    const attempt = (await query('SELECT checkout_session_id AS sid, amount_paise FROM payment_attempts WHERE id = $1', [paid.attempt_id]))[0];

    await page.goto(`${BASE}/order/return?sid=${attempt.sid}&aid=${paid.attempt_id}`); // G1: Cashfree's return_url
    await page.getByText('Confirming your Cashfree UPI payment').waitFor();
    const orders = () => query('SELECT id FROM orders WHERE checkout_session_id = $1', [attempt.sid]);
    expect(await orders(), 'coming back is not proof of payment').toEqual([]);

    const event = { type: 'PAYMENT_SUCCESS_WEBHOOK', data: { order: { order_id: paid.gateway_order_id }, payment: {
      cf_payment_id: 'e2e-1', payment_amount: attempt.amount_paise / 100, bank_reference: '412345678901', payment_group: 'upi' } } };
    expect((await cashfreeWebhook(event, 'not-the-secret')).status).toBe(401);
    expect(await orders()).toEqual([]);
    expect((await cashfreeWebhook(event)).status).toBe(200);
    expect((await cashfreeWebhook(event)).status).toBe(200);

    await page.waitForURL(/\/order\/[0-9a-f-]{36}/, { timeout: 20_000 });
    await page.getByText('Order received and confirming with kitchen').waitFor();
    expect([...await unnamed(page), ...await lowContrast(page, 4.5)], 'tracker, AA').toEqual([]);
    const order = await orderRow(new URL(page.url()).pathname.split('/')[2]);
    expect(order).toMatchObject({ status: 'ORDER_PLACED', payment_mode: 'PREPAID', total_paise: attempt.amount_paise, n: 1 });
    expect(errors).toEqual([]);
    await context.close();
  });
});
