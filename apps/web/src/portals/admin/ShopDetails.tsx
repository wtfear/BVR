// Prices, the kitchen, the legal details on every bill and the text on printed slips (#71, #72).
import { useCallback, useEffect, useState, type FormEvent, type InputHTMLAttributes } from 'react';
import { Link } from 'wouter';
import { apiClient } from '../../api/client';
import { friendlyError } from '../../api/friendlyError';
import type { KitchenMode, PrintSlipConfig, StoreSettings } from '../../api/types';
import { btn, Check, Choices, Done, Field, inputClass, Section } from '../../components/staff/ui';
import { ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { useAdmin } from './AdminContext';
import { validatePrintSlipConfig } from './adminUtils';

/** The same value, whatever order the keys are in (the database keeps its own). */
function same(a: unknown, b: unknown): boolean {
  const flat = (v: unknown): string =>
    v !== null && typeof v === 'object' && !Array.isArray(v)
      ? `{${Object.entries(v).filter(([, x]) => x !== undefined).sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, x]) => `${k}:${flat(x)}`).join()}}`
      : JSON.stringify(v);
  return flat(a) === flat(b);
}

/** "98480 12345" or "+91 98480 12345" → +919848012345; anything else goes as typed and the server says no. */
function phoneE164(typed: string): string {
  const digits = typed.replace(/\D/g, '').replace(/^(?:91|0)(?=\d{10}$)/, '');
  return digits.length === 10 ? `+91${digits}` : typed.trim();
}

const rupees = (paise: number | null | undefined) => (paise === null || paise === undefined ? '' : String(paise / 100));
const paiseOf = (typed: string) => Math.round(Number(typed) * 100);

/** Everything on the form is text while it is being typed. Blank slip fields mean the built-in slip (layouts.ts). */
function toDraft(s: Partial<StoreSettings>) {
  const p = s.pricing_defaults;
  const m = s.merchant_legal;
  return {
    kitchen: (s.kitchen_mode?.mode ?? 'PRINTER_KOT') as KitchenMode,
    maxOrder: rupees(p?.max_order_value_paise), maxCash: rupees(p?.max_cod_order_value_paise), cashOrders: String(p?.max_open_cod_orders_per_customer ?? 1),
    gst: s.tax_config ? String(s.tax_config.gst_rate_bps / 100) : '',
    gstMode: (s.tax_config?.gst_mode ?? 'INCLUSIVE') as 'INCLUSIVE' | 'EXCLUSIVE',
    legalName: m?.legal_name ?? '', tradeName: m?.trade_name ?? '', address: m?.address_line ?? '', gstin: m?.gstin ?? '', fssai: m?.fssai_number ?? '', phone: m?.support_phone_e164 ?? '',
    officer: m?.grievance_officer?.name ?? '', officerEmail: m?.grievance_officer?.email ?? '', officerPhone: m?.grievance_officer?.phone_e164 ?? '',
  };
}
function toSlip(c: PrintSlipConfig | undefined) {
  const b = c?.bill;
  const k = c?.kot;
  return {
    header: b?.header_name ?? '', address: b?.address_line ?? '', phone: b?.phone_line ?? '', website: b?.support_url ?? '', footer: b?.footer_lines?.join('\n') ?? '',
    note: b?.show_note ?? true, landmark: b?.show_landmark ?? true, billCopies: String(b?.copies ?? 1), channel: b?.qr_url ?? '',
    title: k?.title ?? '', kitchenFooter: k?.footer_line ?? '', beeps: String(k?.buzzer?.beeps ?? 3), beepLength: String(k?.buzzer?.length ?? 2), copies: String(k?.copies ?? 1),
  };
}
type Draft = ReturnType<typeof toDraft>;
type Slip = ReturnType<typeof toSlip>;

function slipConfig(s: Slip): PrintSlipConfig {
  const text = <K extends string>(key: K, value: string) => (value.trim() ? ({ [key]: value.trim() } as Record<K, string>) : {});
  const footer_lines = s.footer.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return {
    bill: { ...text('header_name', s.header), ...text('address_line', s.address), ...text('phone_line', s.phone), ...text('support_url', s.website), ...(footer_lines.length > 0 ? { footer_lines } : {}), show_note: s.note, show_landmark: s.landmark,
      copies: Number(s.billCopies), ...text('qr_url', s.channel) },
    kot: { ...text('title', s.title), ...text('footer_line', s.kitchenFooter), buzzer: { beeps: Number(s.beeps), length: Number(s.beepLength) }, copies: Number(s.copies) },
  };
}

export function ShopDetails() {
  const { refreshStoreAvailability } = useAdmin();
  /** What the server holds: a save starts from it and sends only the parts that differ. */
  const [saved, setSaved] = useState<Partial<StoreSettings> | null>(null);
  const [draft, setDraft] = useState<Draft>(() => toDraft({}));
  const [slip, setSlip] = useState<Slip>(() => toSlip(undefined));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const { settings } = await apiClient.get<{ settings: Partial<StoreSettings> }>('/admin/settings', { staffAuth: true });
      setSaved(settings);
      setDraft(toDraft(settings));
      setSlip(toSlip(settings.print_slip_config));
      setError(null);
    } catch (err) {
      setError(friendlyError(err).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (!saved) return error ? <ErrorBanner message={error} onRetry={() => void load()} /> : <SkeletonCard lines={6} />;

  const slipProblems = validatePrintSlipConfig(slipConfig(slip));

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setDone(null);
    setError(null);
    if (slipProblems[0]) return setError(slipProblems[0]);
    if (Number(draft.maxCash) > Number(draft.maxOrder)) return setError('The largest cash order cannot be more than the largest online order.');
    // A part is saved whole (settings.ts #72), so each starts from what the server holds; an unchanged part is not sent.
    const now: Partial<StoreSettings> = {
      ...(saved.kitchen_mode ? { kitchen_mode: { ...saved.kitchen_mode, mode: draft.kitchen } } : {}),
      ...(saved.pricing_defaults
        ? {
            pricing_defaults: {
              ...saved.pricing_defaults,
              max_order_value_paise: paiseOf(draft.maxOrder), max_cod_order_value_paise: paiseOf(draft.maxCash), max_open_cod_orders_per_customer: Number(draft.cashOrders),
              // Not shown: the delivery area decides (BD-133). The server refuses it above the largest order.
              default_min_order_value_paise: Math.min(saved.pricing_defaults.default_min_order_value_paise, paiseOf(draft.maxOrder)),
            },
          }
        : {}),
      ...(saved.tax_config ? { tax_config: { ...saved.tax_config, gst_rate_bps: paiseOf(draft.gst), gst_mode: draft.gstMode } } : {}),
      ...(saved.merchant_legal
        ? {
            merchant_legal: {
              legal_name: draft.legalName.trim(), trade_name: draft.tradeName.trim(), address_line: draft.address.trim(),
              gstin: draft.gstin.replace(/\s/g, '').toUpperCase(), fssai_number: draft.fssai.replace(/\s/g, ''), support_phone_e164: phoneE164(draft.phone),
              grievance_officer: { name: draft.officer.trim(), email: draft.officerEmail.trim(), phone_e164: phoneE164(draft.officerPhone) },
            },
          }
        : {}),
    };
    const payload = Object.fromEntries(Object.entries(now).filter(([key, value]) => !same(value, saved[key as keyof StoreSettings]))) as Partial<StoreSettings>;
    if (!same(slip, toSlip(saved.print_slip_config))) payload.print_slip_config = slipConfig(slip);
    if (Object.keys(payload).length === 0) return setDone('Nothing was changed.');
    setBusy(true);
    try {
      await apiClient.put('/admin/settings', payload, { staffAuth: true });
      setSaved({ ...saved, ...payload });
      setDone('Saved. New orders and bills use it from now on.');
      await refreshStoreAvailability();
    } catch (err) {
      setError(friendlyError(err).message);
    } finally {
      setBusy(false);
    }
  };

  type TextKey = Exclude<keyof Draft, 'kitchen'>;
  const box = (key: TextKey, label: string, hint?: string, props: InputHTMLAttributes<HTMLInputElement> = {}) => (
    <Field label={label} {...(hint ? { hint } : {})}>
      <input type="text" {...props} value={draft[key]} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} className={inputClass} />
    </Field>
  );
  const money = { type: 'number', inputMode: 'decimal', min: 0, step: '0.01' } as const;
  type SlipKey = Exclude<keyof Slip, 'note' | 'landmark' | 'footer'>;
  const slipBox = (key: SlipKey, label: string, hint?: string, props: InputHTMLAttributes<HTMLInputElement> = {}) => (
    <Field label={label} {...(hint ? { hint } : {})}>
      <input type="text" {...props} value={slip[key]} onChange={(e) => setSlip({ ...slip, [key]: e.target.value })} className={inputClass} />
    </Field>
  );
  const grid = 'grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4';

  return (
    <form onSubmit={(e) => void save(e)} className="space-y-4">
      <Section title="Order limits" subtitle="For the whole shop.">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {box('maxOrder', 'Largest online order (₹)', 'Up to ₹5,000.', { ...money, min: 1, max: 5000, required: true })}
          {box('maxCash', 'Largest cash order (₹)', 'Bigger orders must be paid online. 0 means no cash orders.', { ...money, max: 5000, required: true })}
          {box('cashOrders', 'Cash orders at one time', 'For each customer, not yet delivered. 1 is safest.', { type: 'number', inputMode: 'numeric', min: 1, max: 10, step: 1, required: true })}
        </div>
        <p className="mt-3 text-sm">
          Smallest order, delivery charge and free delivery are set in{' '}
          <Link href="/admin/zones" className="font-bold text-burnt-brown underline">Delivery area</Link>.
        </p>
      </Section>

      <Section title="Kitchen" subtitle="How the kitchen gets a new order.">
        <Choices label="How the kitchen gets orders" options={[['PRINTER_KOT', 'Printed slip'], ['KDS', 'Kitchen screen']] as const} value={draft.kitchen} onChange={(kitchen) => setDraft({ ...draft, kitchen })} />
      </Section>

      <Section title="GST" subtitle="Changes new orders only. Orders already placed keep their GST.">
        {/* BD-140 (owner 2026-12-19): GST inside the menu price, or added on top */}
        <Choices label="GST on menu prices" options={[['INCLUSIVE', 'Inside the menu price'], ['EXCLUSIVE', 'Added on top']] as const} value={draft.gstMode} onChange={(gstMode) => setDraft({ ...draft, gstMode })} />
        <p className="mt-2 text-sm">
          {draft.gstMode === 'EXCLUSIVE'
            ? `Customers pay ${draft.gst || '0'}% more than the menu price. The bill shows it as CGST and SGST.`
            : 'The menu price already includes GST. The bill shows the GST inside it.'}
        </p>
      </Section>

      <Section title="Business details" subtitle="Printed on every bill and shown on the website.">
        <div className={grid}>
          {box('tradeName', 'Shop name', undefined, { maxLength: 48, required: true })}
          {box('legalName', 'Registered business name', 'As on your GST certificate.', { maxLength: 80, required: true })}
          {box('gstin', 'GST number (GSTIN)', '15 characters.')}
          {box('gst', 'GST rate (%)', draft.gstMode === 'EXCLUSIVE' ? 'Added on top of your prices.' : 'Already inside your prices.', { type: 'number', min: 0, max: 28, step: '0.01', required: true })}
          {box('fssai', 'Food licence number (FSSAI)', '14 digits.', { inputMode: 'numeric' })}
          {box('phone', 'Phone for customers', undefined, { type: 'tel', required: true })}
          <div className="sm:col-span-2">{box('address', 'Address', undefined, { maxLength: 160, required: true })}</div>
        </div>
        <h3 className="mt-4 mb-2 font-sans text-sm font-bold">Person who answers complaints</h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {box('officer', 'Name', undefined, { maxLength: 80, required: true })}
          {box('officerEmail', 'Email', undefined, { type: 'email', required: true })}
          {box('officerPhone', 'Phone for complaints', undefined, { type: 'tel', required: true })}
        </div>
      </Section>

      <details className="rounded-[12px] border border-antique-gold/35 bg-crisp-white p-4 shadow-[var(--shadow-warm)]">
        <summary className="flex min-h-11 cursor-pointer items-center font-brand text-lg font-bold">Text on printed slips</summary>
        <p className="pb-3 text-[13px] text-muted-ink">Only if you want to change it. English letters only: the printers cannot print Telugu. Empty boxes use the usual text.</p>
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <div className="space-y-3">
            <h3 className="font-sans text-sm font-bold">Customer bill</h3>
            {slipBox('header', 'Name at the top', undefined, { maxLength: 48 })}
            {slipBox('address', 'Address line', undefined, { maxLength: 96 })}
            {slipBox('phone', 'Phone line', undefined, { maxLength: 48 })}
            {slipBox('website', 'Website', undefined, { maxLength: 80 })}
            <Field label="Lines at the bottom" hint="Up to 4 lines, 48 letters each."><textarea rows={3} value={slip.footer} onChange={(e) => setSlip({ ...slip, footer: e.target.value })} className={inputClass} /></Field>
            <div className="flex flex-wrap gap-x-6">
              <Check label="Print the customer’s note" checked={slip.note} onChange={(note) => setSlip({ ...slip, note })} />
              <Check label="Print the landmark" checked={slip.landmark} onChange={(landmark) => setSlip({ ...slip, landmark })} />
            </div>
            {/* BD-142 (owner 2026-12-19): two copies, and the WhatsApp channel as a QR code */}
            {slipBox('billCopies', 'Bill copies', '1 to 3. A reprint is always one.', { type: 'number', min: 1, max: 3, required: true })}
            {slipBox('channel', 'WhatsApp channel link', 'Printed as a QR code at the bottom of the bill. Leave empty for none.', { type: 'url', maxLength: 120 })}
          </div>
          <div className="space-y-3">
            <h3 className="font-sans text-sm font-bold">Kitchen slip</h3>
            {slipBox('title', 'Title', undefined, { maxLength: 30 })}
            {slipBox('kitchenFooter', 'Line at the bottom', undefined, { maxLength: 48 })}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {slipBox('beeps', 'Beeps', '1 to 9', { type: 'number', min: 1, max: 9, required: true })}
              {slipBox('beepLength', 'Beep length', '1 short, 9 long', { type: 'number', min: 1, max: 9, required: true })}
              {slipBox('copies', 'Copies', '1 to 3', { type: 'number', min: 1, max: 3, required: true })}
            </div>
          </div>
        </div>
        {slipProblems.length > 0 ? <ul className="mt-3 space-y-1 pl-5 text-sm font-bold text-non-veg-red">{slipProblems.map((p) => <li key={p}>{p}</li>)}</ul> : null}
      </details>

      {error ? <ErrorBanner message={error} /> : null}
      {done ? <Done>{done}</Done> : null}
      <button type="submit" disabled={busy} className={`${btn.primary} w-full sm:w-auto`}>{busy ? 'Saving…' : 'Save details'}</button>
    </form>
  );
}
