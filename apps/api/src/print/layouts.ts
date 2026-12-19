// The four frozen slips (NFR §6.1-6.4; styling C2:L659-L662; decisions BD-74). Text, columns and indents are the
// document's; the renderer only fills values in. It never throws for odd data: a slip that cannot be drawn would
// block the order it belongs to.
import { MAX_PRINT_PAYLOAD, roundHalfUp, toThermalAscii, type BillView, type KotJobType, type KotView, type SlipRenderer } from '@bvr/fsm';
import { COLUMNS, EscPos, wrap } from './escpos.js';

const TITLE = 30; // characters between the stars of the KOT header
const LEFT = 29; // where the second column of the header rows starts
const t = toThermalAscii;
const centre = (s: string) => ' '.repeat(Math.max(0, Math.floor((COLUMNS - s.length) / 2))) + s;
/** The document's own indent for a fixed line; a longer value is wrapped and centred instead. */
const at = (indent: number, s: string) => (indent + s.length <= COLUMNS ? [' '.repeat(indent) + s] : wrap(s, COLUMNS).map(centre));
const centred = (s: string) => wrap(t(s), COLUMNS).map(centre);
const pair = (l: string, r: string) => (l.length < LEFT && LEFT + r.length <= COLUMNS ? [l.padEnd(LEFT) + r] : [...wrap(l, COLUMNS), ...wrap(r, COLUMNS)]);
/** "Label    : value", continuation lines under the value. */
const field = (label: string, value: string) => wrap(value, COLUMNS - label.length).map((l, i) => (i === 0 ? label : ' '.repeat(label.length)) + l);

function rupees(paise: number): string {
  const a = Math.abs(paise);
  return `${paise < 0 ? '-' : ''}${Math.trunc(a / 100)}.${String(a % 100).padStart(2, '0')}`;
}
const amount = (label: string, value: string) => label.padEnd(COLUMNS - value.length) + value;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const IST = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
function ist(ms: number): { day: string; month: string; time: string } {
  const p = Object.fromEntries(IST.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { day: p.day!, month: MONTHS[Number(p.month) - 1]!, time: `${p.hour}:${p.minute}` };
}

const phoneText = (e164: string) => { const m = /^\+91(\d{5})(\d{5})$/.exec(e164); return m ? `+91 ${m[1]} ${m[2]}` : t(e164); };
/** Only the first five digits, as the frozen sample prints it: paper slips get lost; the rider's app has the number. */
const phoneMasked = (e164: string) => { const m = /^\+91(\d{5})\d{5}$/.exec(e164); return m ? `+91 ${m[1]} XXXXX` : 'XXXXX'; };
/** A single-portion item prints without its variant on every slip (PRD:L123, BD-R26). */
const isStandard = (variant: string) => variant === '' || /^standard$/i.test(variant);

/** The rate text ("5", "2.5") if the live rate explains this order's frozen tax, else null (the rate was changed since). */
function frozenRate(v: BillView): number | null {
  if (v.gstRateBps === null) return null;
  const gst = v.cgstPaise + v.sgstPaise;
  const expected = v.gstMode === 'INCLUSIVE' ? roundHalfUp((v.taxableValuePaise + gst) * v.gstRateBps, 10_000 + v.gstRateBps) : roundHalfUp(v.taxableValuePaise * v.gstRateBps, 10_000);
  return expected === gst ? v.gstRateBps : null;
}
const percent = (bps: number) => String(bps / 100);

function bill(v: BillView, supportHost: string): string {
  const taxInvoice = v.gstMode === 'INCLUSIVE' || v.gstMode === 'EXCLUSIVE';
  const m = v.merchant;
  const c = v.template ?? {};
  const header = t(c.header_name ?? m.name);
  const p = new EscPos();
  p.rule('=').lines(centred(header.toUpperCase()), { bold: true, tall: true }); // BD-142: the name in big letters
  // a tax invoice names the supplier, whatever the shop calls itself in the header
  if (t(m.legalName) !== '' && t(m.legalName).toLowerCase() !== header.toLowerCase()) p.lines(centred(m.legalName));
  p.lines(centred(c.address_line ?? m.addressLine)).lines(centred(c.phone_line ?? `Phone: ${phoneText(m.phone)}`));
  // Layout A always carries the GSTIN; Layout B only COMPOSITION, and only when set (NFR:L188)
  const gstin = t(m.gstin);
  if (taxInvoice || (v.gstMode === 'COMPOSITION' && gstin !== '')) p.lines(at(10, `GSTIN: ${gstin || 'NOT SET'}`));
  p.lines(at(9, `FSSAI Lic: ${t(m.fssai) || 'NOT SET'}`)).rule('-');
  p.line(' '.repeat(10) + (taxInvoice ? 'DIRECT DELIVERY - TAX INVOICE' : 'DIRECT DELIVERY - BILL OF SUPPLY'), { bold: true });
  if (v.gstMode === 'COMPOSITION') p.lines(centred('Composition Taxable Person - Not Eligible to Collect Tax on Supplies'));
  p.rule('-');

  const d = ist(v.orderedAtMs);
  p.lines(pair(`Order : ${t(v.displayCode)}`, `Date: ${d.day}-${d.month} ${d.time}`));
  p.lines(pair(`Area  : ${t(v.areaTag).toUpperCase()}`, `SAC : ${t(v.sacCode)}`), { bold: true });
  if (v.riderFirstName !== null) p.lines(field('Rider : ', t(v.riderFirstName)));
  p.rule('-').rule('*');
  const box = (s: string) => `*       ${s}`.padEnd(COLUMNS - 1) + '*';
  if (v.paymentMode === 'COD' && v.codPaid === true) p.line(box('COD - PAID - DO NOT COLLECT'), { bold: true, invert: true });
  else if (v.paymentMode === 'COD') p.line(box(`COD - COLLECT RS. ${rupees(v.totalPaise)}`), { bold: true, invert: true }).line(box('(OR DOORSTEP CASHFREE QR)'), { invert: true });
  else p.line(box('PREPAID UPI - DO NOT COLLECT'), { bold: true, invert: true });
  p.rule('*').rule('-');

  // BD-143 (owner): the dishes and the money first, the customer block after the grand total
  p.line(amount('QTY ITEM', 'AMOUNT')).rule('-');
  for (const i of v.items) {
    const price = rupees(i.totalPaise);
    const name = wrap(`${t(i.name)}${isStandard(t(i.variant)) ? '' : ` [${t(i.variant)}]`}`, COLUMNS - 4 - price.length - 1);
    p.line(amount(`${String(i.qty).padStart(2)}  ${name[0]}`, price), { bold: true, tall: true }); // BD-142: dishes in big letters
    for (const rest of name.slice(1)) p.line(`    ${rest}`, { bold: true, tall: true });
    p.lines(dishNote(i.note, 4)); // BD-143
  }
  p.rule('-').line(amount('Item Subtotal', rupees(v.subtotalPaise)));
  if (v.packagingFeePaise > 0) p.line(amount('Packaging Fee', rupees(v.packagingFeePaise)));
  p.line(amount('Delivery Fee', rupees(v.deliveryFeePaise)));
  let total = 'GRAND TOTAL';
  if (taxInvoice) {
    const rate = frozenRate(v);
    const half = rate === null ? '' : ` @ ${percent(rate / 2)}%`;
    p.rule('-').line(amount('Taxable Value', rupees(v.taxableValuePaise))).line(amount(`CGST${half}`, rupees(v.cgstPaise)))
      .line(amount(`SGST${half}`, rupees(v.sgstPaise))).line(amount('Round Off', rupees(v.roundOffPaise)));
    total += rate === null ? ' (Incl. GST)' : ` (Incl. ${percent(rate)}% GST)`;
  }
  p.rule('=').line(amount(total, `RS. ${rupees(v.totalPaise)}`), { bold: true }).rule('=');

  const house = t(v.houseNo);
  p.lines(field('Customer : ', `${t(v.customerName)} (${phoneMasked(v.customerPhone)})`));
  // BD-138 f: an address given as a map pin may have no words; print only what was typed, never "H.No , "
  const words = [house === '' ? '' : `${/^h\.?\s?no\b/i.test(house) ? '' : 'H.No '}${house}`, t(v.colonyOrStreet)].filter((w) => w !== '');
  p.lines(field('Address  : ', words.length > 0 ? words.join(', ') : 'Map pin - see rider app'));
  if (c.show_landmark !== false && t(v.landmark) !== '') p.lines(field('Landmark : ', t(v.landmark)));
  const note = v.note === null || c.show_note === false ? '' : t(v.note);
  if (note !== '') p.lines(field('Note     : ', note));
  p.rule('-');
  if (c.footer_lines) for (const l of c.footer_lines) p.lines(centred(l));
  else p.lines(at(7, 'Thank you for ordering direct!'));
  p.lines(at(4, `Support: ${t(c.support_url ?? supportHost)}`));
  if (c.qr_url) p.rule('-').lines(centred('Scan to join our WhatsApp channel')).qr(c.qr_url); // BD-142
  // BD-142: extra copies travel in the same job, so they print or fail together; a reprint is always one. A very long
  // order prints fewer copies rather than a job too big to queue (MAX_PRINT_PAYLOAD), which would print nothing.
  const one = p.cut();
  return one.repeat(Math.max(1, Math.min(v.reprint ? 1 : (c.copies ?? 1), Math.floor(MAX_PRINT_PAYLOAD / one.length))));
}

const upper = (s: string) => t(s).toUpperCase();
/** BD-143: a dish's own note, under the dish, indented; continuation lines line up under the words. */
function dishNote(note: string | null | undefined, indent: number): string[] {
  const n = note == null ? '' : t(note);
  if (n === '') return [];
  return wrap(n, COLUMNS - indent - 6).map((s, k) => `${' '.repeat(indent)}${k === 0 ? 'Note: ' : '      '}${s}`);
}

function kot(type: KotJobType, v: KotView): string {
  const p = new EscPos();
  const cancel = type === 'KOT_CANCEL_SLIP';
  const loud = { bold: true, invert: true, tall: true };
  const stop = '***       CANCELLED - STOP COOKING!          ***';
  const order = pair(`Order : ${t(v.displayCode)}`, `Time: ${ist(v.atMs).time} IST`);
  const fallback = 'Copy: FALLBACK ON COUNTER - WALK TO KITCHEN';
  const itemName = (name: string) => upper(name) || '(UNNAMED ITEM)';

  if (cancel) {
    p.rule('=').rule('*').line(stop, loud).rule('*').rule('=').lines(order);
    if (v.copy === 'FALLBACK') p.line(fallback, { bold: true });
    p.lines(field('Reason: ', v.reason === null ? 'NOT GIVEN' : t(v.reason) || 'NOT GIVEN')).line('Verbal Counter Stop Confirmed: YES').rule('-');
    p.line('DO NOT COOK / DO NOT PACK THESE ITEMS:', { bold: true });
    for (const i of v.items) {
      const l = wrap(`${itemName(i.name)}${isStandard(t(i.variant)) ? '' : ` [${upper(i.variant)}]`}`, COLUMNS - 5);
      p.lines(l.map((s, n) => (n === 0 ? `${String(i.qty).padStart(2)}   ${s}` : `     ${s}`)), { bold: true, tall: true });
    }
    return p.rule('=').line(stop, loud).rule('=').buzz(5, 3).cut();
  }

  const c = v.template ?? {};
  const title = upper(c.title ?? '').slice(0, TITLE) || 'DIRECT DELIVERY KOT';
  p.rule('=').line(`*******    ${title.padEnd(TITLE)}*******`, loud).rule('=').lines(order);
  const area = `Area  : ${upper(v.areaTag)}`;
  if (v.copy === 'FALLBACK') p.lines(wrap(area, COLUMNS), { bold: true }).line(fallback, { bold: true });
  else p.lines(pair(area, `Copy: ${v.copy === 'REPRINT' ? 'REPRINT KOT' : 'ORIGINAL KOT'}`), { bold: true });
  p.rule('-').line('QTY  ITEM & PORTION VARIANT').rule('-');
  for (const i of v.items) {
    p.lines(wrap(itemName(i.name), COLUMNS - 5).map((s, n) => (n === 0 ? `${String(i.qty).padStart(2)}   ${s}` : `     ${s}`)), { bold: true, tall: true });
    if (!isStandard(t(i.variant))) p.line(`     >>> [${upper(i.variant)}] <<<`, { bold: true });
    p.lines(dishNote(i.note, 5), { bold: true }); // BD-143
  }
  p.rule('-');
  const note = v.note === null ? '' : t(v.note);
  if (note !== '') {
    const edge = `+${'-'.repeat(COLUMNS - 2)}+`;
    const row = (s: string) => `| ${s}`.padEnd(COLUMNS - 1) + '|';
    p.line(edge).line(row('SPECIAL NOTE:'), { bold: true }).lines(wrap(note, COLUMNS - 4).map(row), { bold: true }).line(edge);
  }
  p.rule('=').lines(centred(c.footer_line ?? 'NO PRICES / NO PHONE - DIRECT DELIVERY ONLY')).rule('=').buzz(c.buzzer?.beeps ?? 3, c.buzzer?.length ?? 2);
  // extra copies travel in the same job, so they print or fail together; a reprint is always one
  return p.cut().repeat(type === 'KOT_SLIP' ? (c.copies ?? 1) : 1);
}

export function createSlipRenderer(o: { supportHost: string }): SlipRenderer {
  return { bill: (v) => bill(v, o.supportHost), kot };
}
