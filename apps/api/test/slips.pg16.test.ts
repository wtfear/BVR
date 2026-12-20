// Slips as the executor queues them (Slice 2.9, BD-59, BD-74): real renderer, real rows. Base64 ESC/POS in
// print_jobs (C1:L452), zero customer data on kitchen slips (NFR §6.4), and a note or name never blocks an order.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { AuthHarness, COUNTER, RIDER } from './support/authHarness.js';
import { LUNCH, dispatch, placedOrder, runCmd, type Placed } from './support/checkoutFlow.js';

const h = new AuthHarness();
let counter = '';
beforeAll(async () => {
  await h.setup();
  h.clock = LUNCH;
  counter = (await h.staffRow(COUNTER)).id;
  await h.q(`UPDATE store_settings SET value_json = value_json || '{"gstin":"36ABCDE1234F1Z5","fssai_number":"13624000000000"}' WHERE key = 'merchant_legal'`);
}, 120_000);
afterAll(async () => { await h.teardown(); });

const job = async (order: string, type: string) => (await h.q<{ payload_escpos: string; printer_role: string }>(
  'SELECT payload_escpos, printer_role FROM print_jobs WHERE order_id = $1 AND job_type = $2', [order, type])).rows[0]!;
const slip = async (order: string, type: string) => {
  const { payload_escpos: p } = await job(order, type);
  expect(p).toMatch(/^[A-Za-z0-9+/]+=*$/);
  const raw = Buffer.from(p, 'base64').toString('latin1');
  expect(raw.startsWith('\x1B@')).toBe(true);
  return raw;
};
const accept = (order: string) => runCmd(h, { machine: 'order', id: order, event: 'COUNTER_ACCEPT', actor: 'COUNTER', actorId: counter });
const cancel = (order: string, reason: string) => runCmd(h, { machine: 'order', id: order, event: 'COUNTER_CANCEL_OVERRIDE', actor: 'COUNTER', actorId: counter, facts: { reason, verbalKitchenStopConfirmed: true } });
const note = (order: string, text: string | null) => h.q('UPDATE orders SET special_instructions = $2 WHERE id = $1', [order, text]);
const dishNote = (order: string, text: string) => h.q(`UPDATE orders SET items_snapshot_json = jsonb_set(items_snapshot_json, '{0,note}', to_jsonb($2::text)) WHERE id = $1`, [order, text]);
const noPii = (raw: string, p: Placed) => { for (const s of [p.phone.slice(3), 'LAKSHMI', 'PRAKASHAM', 'SBI']) expect(raw.toUpperCase()).not.toContain(s); };

describe('KOT_SLIP', () => {
  // BD-144 (owner): the kitchen slip is food only; the order note stays with the Counter
  it('holds the order, the area and the dishes with their notes, and nothing about the customer or the order note', async () => {
    const p = await placedOrder(h);
    await note(p.order, 'Ring the bell twice');
    await dishNote(p.order, 'extra masala');
    const r = await accept(p.order);
    const raw = await slip(p.order, 'KOT_SLIP');
    const code = (await h.q<{ c: string }>('SELECT display_code AS c FROM orders WHERE id = $1', [p.order])).rows[0]!.c;
    for (const s of [code, 'RAMAGIRI', 'CHICKEN DUM BIRYANI (EXTRA MASALA)', '>>> [FULL] <<<', 'ORIGINAL KOT']) expect(raw).toContain(s);
    expect(raw.toUpperCase()).not.toMatch(/RING THE BELL|SPECIAL NOTE/);
    noPii(raw, p);
    expect(raw).not.toMatch(/\d\.\d\d/); // zero prices
    expect(r.alerts.map((a) => a.what)).not.toContain('KOT_NOTE_WITHHELD');
  });

  it.each([
    ['the phone', (p: Placed) => `call ${p.phone.slice(3, 8)} ${p.phone.slice(8)}`], ['the phone broken up by words', (p: Placed) => `${p.phone.slice(3, 8)} and then ${p.phone.slice(8)}`], ['the name', () => 'for lakshmi devi'], ['the landmark', () => 'come to SBI main branch'],
    ['the name at the end of a word too long for one line', () => `${'x'.repeat(44)}lakshmi devi`],
  ])('a dish note with %s is withheld, the order still goes to the kitchen and the Counter is told', async (_w, text) => {
    const p = await placedOrder(h);
    await dishNote(p.order, text(p));
    const r = await accept(p.order);
    expect(r.status).toBe('KOT_PREPARING');
    const raw = await slip(p.order, 'KOT_SLIP');
    expect(raw).toContain('NOTE WITHHELD - ASK COUNTER');
    noPii(raw, p);
    expect(r.alerts).toContainEqual({ target: 'COUNTER', what: 'KOT_NOTE_WITHHELD', orderId: p.order });
  });

  // BD-143/BD-144: a note for one dish prints in brackets beside it, and is screened (BD-59)
  it('a dish note prints beside its dish on the kitchen slip and the bill', async () => {
    const p = await placedOrder(h);
    await dishNote(p.order, 'extra masala');
    expect((await accept(p.order)).alerts.map((a) => a.what)).not.toContain('KOT_NOTE_WITHHELD');
    expect(await slip(p.order, 'KOT_SLIP')).toContain(' 1   CHICKEN DUM BIRYANI (EXTRA MASALA)');
    const q = await placedOrder(h); // the bill is printed at dispatch
    await dishNote(q.order, 'extra masala');
    await dispatch(h, q.order, RIDER, COUNTER);
    expect(await slip(q.order, 'ORDER_BILL')).toContain('Chicken Dum Biryani [Full] (extra');
  });
  it('a dish note naming the customer is withheld with every note, the order still goes and the Counter is told', async () => {
    const p = await placedOrder(h);
    await dishNote(p.order, 'for lakshmi devi');
    await note(p.order, 'less spicy');
    const r = await accept(p.order);
    expect(r.status).toBe('KOT_PREPARING');
    const raw = await slip(p.order, 'KOT_SLIP');
    expect(raw).toContain('NOTE WITHHELD - ASK COUNTER');
    expect(raw.toUpperCase()).not.toMatch(/\(FOR |LESS SPICY/);
    noPii(raw, p);
    expect(r.alerts).toContainEqual({ target: 'COUNTER', what: 'KOT_NOTE_WITHHELD', orderId: p.order });
  });

  // Mutation run 2026-12-20 (Stryker): two dishes, only the second note names the customer; a blank note is ignored
  it('one naming dish note among plain ones withholds them all; a note of spaces is no note', async () => {
    const p = await placedOrder(h);
    const notes = (first: string, second: string) => h.q(`UPDATE orders SET items_snapshot_json = jsonb_set(items_snapshot_json, '{0,note}', to_jsonb($2::text))
      || jsonb_build_array((items_snapshot_json->0) || jsonb_build_object('name', 'Butter Naan', 'variant_label', 'Standard', 'note', $3::text)) WHERE id = $1`, [p.order, first, second]);
    await notes('extra masala', 'for lakshmi devi');
    const r = await accept(p.order);
    const raw = await slip(p.order, 'KOT_SLIP');
    expect(raw).toContain('NOTE WITHHELD - ASK COUNTER');
    expect(raw.toUpperCase()).not.toContain('EXTRA MASALA');
    expect(r.alerts).toContainEqual({ target: 'COUNTER', what: 'KOT_NOTE_WITHHELD', orderId: p.order });
    const q = await placedOrder(h);
    await dishNote(q.order, '   ');
    const r2 = await accept(q.order);
    expect(await slip(q.order, 'KOT_SLIP')).not.toContain('WITHHELD');
    expect(r2.alerts ?? []).not.toContainEqual(expect.objectContaining({ what: 'KOT_NOTE_WITHHELD' }));
  });
  it('a customer whose name or house number is on every slip anyway never blocks the order', async () => {
    for (const set of [`customer_name = 'Biryani'`, `customer_name = 'Direct Delivery'`, `customer_name = 'Special Note'`,
      `delivery_address_json = delivery_address_json || jsonb_build_object('house_no', right(display_code, 3))`]) {
      const p = await placedOrder(h);
      await h.q(`UPDATE orders SET ${set} WHERE id = $1`, [p.order]);
      await dishNote(p.order, 'no onion');
      expect((await accept(p.order)).status, set).toBe('KOT_PREPARING');
      expect(await slip(p.order, 'KOT_SLIP'), set).toContain('(NO ONION)');
    }
  });
});

describe('ORDER_BILL', () => {
  // BD-144 (owner): the customer's name and masked phone only; no address, note or rider (the rider app has them)
  it('prints the frozen money, the merchant identity and the customer with a masked phone; no address, note or rider', async () => {
    const p = await placedOrder(h);
    await note(p.order, 'Ring the bell twice');
    await dispatch(h, p.order, RIDER, COUNTER);
    const raw = await slip(p.order, 'ORDER_BILL');
    const o = (await h.q<{ total_paise: number; cgst_paise: number }>('SELECT total_paise, cgst_paise FROM orders WHERE id = $1', [p.order])).rows[0]!;
    const rs = (n: number) => `${Math.trunc(n / 100)}.${String(n % 100).padStart(2, '0')}`;
    for (const s of ['DIRECT DELIVERY - TAX INVOICE', 'GSTIN: 36ABCDE1234F1Z5', 'FSSAI Lic: 13624000000000', 'SAC : 996331', 'PREPAID UPI - DO NOT COLLECT',
      'Customer : Lakshmi Devi (+91 ', 'XXXXX)', `RS. ${rs(o.total_paise)}`, rs(o.cgst_paise), 'CGST @ 2.5%', 'Support: localhost:5173']) expect(raw).toContain(s);
    const rider = (await h.q<{ name: string }>('SELECT name FROM staff_users WHERE phone_e164 = $1', [RIDER])).rows[0]!.name;
    expect(raw).not.toContain(rider.split(' ')[0]!);
    for (const s of [p.phone.slice(-5), 'Prakasham', 'SBI', '"4-2"', 'H.No']) expect(raw).not.toContain(s);
    expect(raw).not.toMatch(/Address {2}:|Landmark :|Rider :|Ring the bell/);
    expect((await job(p.order, 'ORDER_BILL')).printer_role).toBe('COUNTER_BILL');
  });

  // Stryker 2026-12-20 (BD-152): each dish line carries its own frozen price, and a bill never warns the Counter about a
  // withheld note (only a kitchen slip can withhold one)
  it('each dish prints with its own price, and printing the bill raises no note warning', async () => {
    const p = await placedOrder(h);
    await dishNote(p.order, 'Extra masala');
    const rider = (await h.staffRow(RIDER)).id;
    await h.q('UPDATE staff_users SET is_on_duty = true WHERE id = $1', [rider]);
    await accept(p.order);
    const r = await runCmd(h, { machine: 'order', id: p.order, event: 'ASSIGN_RIDER_DISPATCH', actor: 'COUNTER', actorId: counter, data: { riderId: rider } });
    expect(r.status).toBe('DISPATCHED');
    expect(r.alerts ?? []).not.toContainEqual(expect.objectContaining({ what: 'KOT_NOTE_WITHHELD' }));
    const raw = await slip(p.order, 'ORDER_BILL');
    const items = (await h.q<{ items: Array<{ qty: number; line_total_paise: number }> }>('SELECT items_snapshot_json AS items FROM orders WHERE id = $1', [p.order])).rows[0]!.items;
    const rs = (n: number) => `${Math.trunc(n / 100)}.${String(n % 100).padStart(2, '0')}`;
    // eslint-disable-next-line no-control-regex -- the printer codes are what is stripped
    const visible = (l: string) => l.replace(/\x1D![\s\S]|\x1BE[\s\S]/g, ''); // drop the bold / big-letter codes
    const dishLines = raw.split('\n').map(visible).filter((l) => /^ ?\d+ {2}\S/.test(l));
    expect(items.length).toBeGreaterThan(0);
    items.forEach((it, k) => {
      expect(it.line_total_paise).toBeGreaterThan(0);
      expect(dishLines[k]).toMatch(new RegExp(`${rs(it.line_total_paise).replace('.', '\\.')}\\s*$`));
    });
  });
});

describe('KOT_CANCEL_SLIP', () => {
  const printed = async () => {
    const p = await placedOrder(h);
    await accept(p.order);
    await h.q(`UPDATE print_jobs SET status = 'PRINTED', printed_at = now() WHERE order_id = $1`, [p.order]);
    return p;
  };
  it('names the dishes and the reason', async () => {
    const p = await printed();
    await cancel(p.order, 'Out of chicken');
    const raw = await slip(p.order, 'KOT_CANCEL_SLIP');
    for (const s of ['CANCELLED - STOP COOKING!', 'CHICKEN DUM BIRYANI [FULL]', 'Reason: Out of chicken', 'Verbal Counter Stop Confirmed: YES']) expect(raw).toContain(s);
  });
  it('a reason that names the customer prints ASK COUNTER; the cancel goes through', async () => {
    const p = await printed();
    expect((await cancel(p.order, `Lakshmi Devi called from ${p.phone}`)).status).toBe('CANCELLED_BY_COUNTER');
    const raw = await slip(p.order, 'KOT_CANCEL_SLIP');
    expect(raw).toContain('Reason: ASK COUNTER');
    noPii(raw, p);
  });
  // Stryker 2026-12-20 (BD-146): a Counter cancel needs a reason (REASON_REQUIRED), so a blank one never reaches the
  // kitchen slip; nothing is printed and the order stays as it was
  it('a cancel with no reason, or only spaces, is refused and prints nothing', async () => {
    const a = await printed();
    await expect(runCmd(h, { machine: 'order', id: a.order, event: 'COUNTER_CANCEL_OVERRIDE', actor: 'COUNTER', actorId: counter, facts: { verbalKitchenStopConfirmed: true } })).rejects.toThrow('REASON_REQUIRED');
    await expect(cancel(a.order, '   ')).rejects.toThrow('REASON_REQUIRED');
    expect((await h.q(`SELECT 1 FROM print_jobs WHERE order_id = $1 AND job_type = 'KOT_CANCEL_SLIP'`, [a.order])).rows).toHaveLength(0);
    expect((await h.q<{ status: string }>('SELECT status FROM orders WHERE id = $1', [a.order])).rows[0]!.status).not.toBe('CANCELLED_BY_COUNTER');
  });
});
