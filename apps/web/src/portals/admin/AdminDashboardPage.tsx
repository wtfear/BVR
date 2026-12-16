import { useCallback, useEffect, useState } from 'react';
import { Link } from 'wouter';
import { apiClient } from '../../api/client';
import type {
  DateOverridesResponse,
  KitchenMode,
  ManualOverrideResponse,
  OverrideMode,
  PrintSlipConfig,
  StoreSchedules,
  StoreSettings,
  StoreShift,
} from '../../api/types';
import { ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { formatNextOpenIst } from '../../i18n/nextOpenTime';
import { useAdmin } from './AdminContext';
import { AdminSectionCard, PendingEndpointNotice } from './AdminUi';
import {
  extractAdminError,
  formatInr,
  formatIstDateTime,
  isPendingEndpointError,
  todayIstDateInput,
  validatePrintSlipConfig,
} from './adminUtils';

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

const NO_LEGAL = { legal_name: '', trade_name: '', address_line: '', gstin: '', fssai_number: '', support_phone: '', grievance_name: '', grievance_email: '', grievance_phone: '' };

/** A shift whose close is at or before its open runs into the next morning (adminStore.ts:L17). */
const crossesMidnight = (s: StoreShift) => s.close_time_ist <= s.open_time_ist;

/** Week order (Monday first), then by opening time, so shifts read Lunch then Dinner. */
function sortShifts(list: StoreShift[]): StoreShift[] {
  const rank = (d: number) => DAY_ORDER.indexOf(d);
  return [...list].sort((a, b) => rank(a.day_of_week) - rank(b.day_of_week) || a.open_time_ist.localeCompare(b.open_time_ist));
}

interface ActiveOverrideRecord {
  id?: string;
  mode: OverrideMode;
  reason?: string;
  expires_at: string;
}

type DateOverrideRow = Pick<DateOverridesResponse['overrides'][number], 'date_ist' | 'is_closed' | 'reason'> & {
  custom_shifts_json?: unknown;
};

const DAY_NAMES: Record<number, string> = {
  1: 'Monday',
  2: 'Tuesday',
  3: 'Wednesday',
  4: 'Thursday',
  5: 'Friday',
  6: 'Saturday',
  0: 'Sunday',
};

const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

/** Launch hours (BD-121), shown only when the API has no shifts yet; nothing is saved until the Admin presses Save. Shift 2 is a spare, off. */
function buildDefaultShifts(): StoreShift[] {
  return DAY_ORDER.flatMap((day) => [
    { day_of_week: day, open_time_ist: '11:30', close_time_ist: '23:00', last_order_cutoff_min: 15, is_active: true },
    { day_of_week: day, open_time_ist: '18:30', close_time_ist: '00:30', last_order_cutoff_min: 15, is_active: false },
  ]);
}

/** Blank = the built-in slip (layouts.ts); the numbers are the ones it uses. */
function defaultSlipDraft(): {
  header_name: string;
  address_line: string;
  phone_line: string;
  support_url: string;
  footer_lines_text: string;
  show_note: boolean;
  show_landmark: boolean;
  kot_title: string;
  kot_footer_line: string;
  kot_beeps: number;
  kot_length: number;
  kot_copies: number;
} {
  return {
    header_name: '',
    address_line: '',
    phone_line: '',
    support_url: '',
    footer_lines_text: '',
    show_note: true,
    show_landmark: true,
    kot_title: '',
    kot_footer_line: '',
    kot_beeps: 3,
    kot_length: 2,
    kot_copies: 1,
  };
}

export function AdminDashboardPage() {
  const { storeAvailability, refreshStoreAvailability } = useAdmin();

  const [subTab, setSubTab] = useState<'overview' | 'shifts' | 'holidays' | 'settings'>('overview');
  const [loading, setLoading] = useState(true);
  const [actionMsg, setActionMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  // Pending route trackers (Slice 2.14-2.15 graceful fallback)
  const [pendingRoutes, setPendingRoutes] = useState<Record<string, boolean>>({});

  // Emergency overrides (#52 / #53 / A-3)
  const [activeOverrides, setActiveOverrides] = useState<ActiveOverrideRecord[]>([]);
  const [overrideReason, setOverrideReason] = useState('Manual counter pause / rush check');
  const [overrideHours, setOverrideHours] = useState(1);

  // Weekly shifts (A-1 / #50)
  const [shifts, setShifts] = useState<StoreShift[]>(buildDefaultShifts);

  // Date overrides (A-2 / #51)
  const [dateOverrides, setDateOverrides] = useState<DateOverrideRow[]>([]);
  const [holidayDateIst, setHolidayDateIst] = useState(() => todayIstDateInput());
  const [holidayClosed, setHolidayClosed] = useState(true);
  const [holidayReason, setHolidayReason] = useState('Festival / Holiday Schedule');
  const [holidayShiftsJson, setHolidayShiftsJson] = useState('');

  // Settings (#71 / #72)
  const [kitchenMode, setKitchenMode] = useState<KitchenMode>('PRINTER_KOT');
  const [movInr, setMovInr] = useState(149);
  const [deliveryFeeInr, setDeliveryFeeInr] = useState(25);
  const [freeDeliveryInr, setFreeDeliveryInr] = useState('399'); // blank = never free
  const [codCapInr, setCodCapInr] = useState(1500);
  const [gstRatePct, setGstRatePct] = useState(5);
  const [legal, setLegal] = useState(NO_LEGAL);
  const [slipDraft, setSlipDraft] = useState(defaultSlipDraft);
  /** What the server holds (#71): a save starts from it and sends only the parts that differ. */
  const [saved, setSaved] = useState<Partial<StoreSettings>>({});
  const [savedSlip, setSavedSlip] = useState(defaultSlipDraft);

  const loadAll = useCallback(async () => {
    setLoading(true);
    const nextPending: Record<string, boolean> = {};

    const results = await Promise.allSettled([
      apiClient.get<ManualOverrideResponse>('/admin/store/overrides', { staffAuth: true }),
      apiClient.get<StoreSchedules>('/admin/store/schedules', { staffAuth: true }),
      apiClient.get<DateOverridesResponse>('/admin/store/date-overrides', { staffAuth: true }),
      apiClient.get<{ settings: Partial<StoreSettings> }>('/admin/settings', { staffAuth: true }),
    ]);

    // A-3 overrides
    const rOver = results[0];
    if (rOver.status === 'fulfilled') {
      // A-3 returns the one override in force, or null (BD-08.11).
      setActiveOverrides(rOver.value.override ? [rOver.value.override] : []);
    } else if (isPendingEndpointError(rOver.reason)) {
      nextPending['A-3'] = true;
    }

    // A-1 schedules
    const rSched = results[1];
    if (rSched.status === 'fulfilled') {
      if (rSched.value.shifts.length > 0) setShifts(sortShifts(rSched.value.shifts));
    } else if (isPendingEndpointError(rSched.reason)) {
      nextPending['A-1'] = true;
    }

    // A-2 date overrides
    const rDate = results[2];
    if (rDate.status === 'fulfilled') {
      setDateOverrides(rDate.value.overrides);
    } else if (isPendingEndpointError(rDate.reason)) {
      nextPending['A-2'] = true;
    }

    // #71 settings
    const rSet = results[3];
    if (rSet.status === 'fulfilled') {
      const bag = rSet.value.settings;
      setSaved(bag);
      if (bag.kitchen_mode?.mode) setKitchenMode(bag.kitchen_mode.mode);

      const pd = bag.pricing_defaults;
      if (pd?.default_min_order_value_paise !== undefined) {
        setMovInr(pd.default_min_order_value_paise / 100);
        setDeliveryFeeInr(pd.default_delivery_fee_paise / 100);
        setFreeDeliveryInr(pd.default_free_delivery_above_paise === null ? '' : String(pd.default_free_delivery_above_paise / 100));
        setCodCapInr(pd.max_cod_order_value_paise / 100);
      }
      if (bag.tax_config?.gst_rate_bps !== undefined) setGstRatePct(bag.tax_config.gst_rate_bps / 100);

      const ml = bag.merchant_legal;
      if (ml) {
        setLegal({
          legal_name: ml.legal_name ?? '',
          trade_name: ml.trade_name ?? '',
          address_line: ml.address_line ?? '',
          gstin: ml.gstin ?? '',
          fssai_number: ml.fssai_number ?? '',
          support_phone: ml.support_phone_e164 ?? '',
          grievance_name: ml.grievance_officer?.name ?? '',
          grievance_email: ml.grievance_officer?.email ?? '',
          grievance_phone: ml.grievance_officer?.phone_e164 ?? '',
        });
      }

      const psc = bag.print_slip_config;
      const d = defaultSlipDraft();
      const slip = {
        header_name: psc?.bill?.header_name ?? d.header_name,
        address_line: psc?.bill?.address_line ?? d.address_line,
        phone_line: psc?.bill?.phone_line ?? d.phone_line,
        support_url: psc?.bill?.support_url ?? d.support_url,
        footer_lines_text: psc?.bill?.footer_lines?.join('\n') ?? d.footer_lines_text,
        show_note: psc?.bill?.show_note ?? d.show_note,
        show_landmark: psc?.bill?.show_landmark ?? d.show_landmark,
        kot_title: psc?.kot?.title ?? d.kot_title,
        kot_footer_line: psc?.kot?.footer_line ?? d.kot_footer_line,
        kot_beeps: psc?.kot?.buzzer?.beeps ?? d.kot_beeps,
        kot_length: psc?.kot?.buzzer?.length ?? d.kot_length,
        kot_copies: psc?.kot?.copies ?? d.kot_copies,
      };
      setSlipDraft(slip);
      setSavedSlip(slip);
    } else if (isPendingEndpointError(rSet.reason)) {
      nextPending['#71'] = true;
    }

    setPendingRoutes(nextPending);
    setLoading(false);
    await refreshStoreAvailability();
  }, [refreshStoreAvailability]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleCreateOverride = async (mode: OverrideMode, hours: number) => {
    const trimmedReason = overrideReason.trim();
    if (trimmedReason.length < 3) {
      setActionMsg({ kind: 'err', text: 'Please enter a brief reason (at least 3 characters).' });
      return;
    }
    const clampedHours = Math.min(12, Math.max(0.25, hours));
    const expiresAt = new Date(Date.now() + clampedHours * 3600_000).toISOString();
    setBusyKey(`override-${mode}`);
    setActionMsg(null);
    try {
      const created = await apiClient.post<ActiveOverrideRecord>(
        '/admin/store/overrides',
        { mode, reason: trimmedReason, expires_at: expiresAt },
        { staffAuth: true },
      );
      setActiveOverrides((prev) => [
        created,
        ...prev.filter((o) => o.id !== created.id),
      ]);
      setActionMsg({
        kind: 'ok',
        text: `${mode} override active until ${formatIstDateTime(created.expires_at)} IST.`,
      });
      await refreshStoreAvailability();
    } catch (err) {
      if (isPendingEndpointError(err)) {
        setPendingRoutes((p) => ({ ...p, '#52': true }));
      }
      setActionMsg({ kind: 'err', text: extractAdminError(err).message });
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteOverride = async (id: string) => {
    setBusyKey(`del-override-${id}`);
    setActionMsg(null);
    try {
      await apiClient.delete(`/admin/store/overrides/${encodeURIComponent(id)}`, {
        staffAuth: true,
      });
      setActiveOverrides((prev) => prev.filter((o) => o.id !== id));
      setActionMsg({ kind: 'ok', text: 'Manual store override cleared.' });
      await refreshStoreAvailability();
    } catch (err) {
      setActionMsg({ kind: 'err', text: extractAdminError(err).message });
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveSchedules = async () => {
    setBusyKey('save-shifts');
    setActionMsg(null);
    try {
      await apiClient.put('/admin/store/schedules', { shifts }, { staffAuth: true });
      setActionMsg({
        kind: 'ok',
        text: '7-day IST split-shift schedule saved.',
      });
      await refreshStoreAvailability();
    } catch (err) {
      if (isPendingEndpointError(err)) {
        setPendingRoutes((p) => ({ ...p, '#50': true }));
      }
      setActionMsg({ kind: 'err', text: extractAdminError(err).message });
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveDateOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!holidayDateIst || holidayReason.trim().length < 2) {
      setActionMsg({ kind: 'err', text: 'Date and holiday reason are required.' });
      return;
    }
    let parsedCustom: unknown = undefined;
    if (!holidayClosed && holidayShiftsJson.trim()) {
      try {
        parsedCustom = JSON.parse(holidayShiftsJson);
      } catch {
        setActionMsg({ kind: 'err', text: 'Custom shifts JSON is invalid JSON.' });
        return;
      }
    }
    setBusyKey('save-holiday');
    setActionMsg(null);
    try {
      await apiClient.put(
        `/admin/store/date-overrides/${encodeURIComponent(holidayDateIst)}`,
        {
          is_closed: holidayClosed,
          reason: holidayReason.trim(),
          ...(parsedCustom !== undefined ? { custom_shifts_json: parsedCustom } : {}),
        },
        { staffAuth: true },
      );
      setDateOverrides((prev) => [
        {
          date_ist: holidayDateIst,
          is_closed: holidayClosed,
          reason: holidayReason.trim(),
          custom_shifts_json: parsedCustom,
        },
        ...prev.filter((d) => d.date_ist !== holidayDateIst),
      ]);
      setActionMsg({
        kind: 'ok',
        text: `Date override saved for ${holidayDateIst}.`,
      });
    } catch (err) {
      if (isPendingEndpointError(err)) {
        setPendingRoutes((p) => ({ ...p, '#51': true }));
      }
      setActionMsg({ kind: 'err', text: extractAdminError(err).message });
    } finally {
      setBusyKey(null);
    }
  };

  const buildPrintSlipConfig = (): PrintSlipConfig => {
    const footerLines = slipDraft.footer_lines_text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    return {
      bill: {
        ...(slipDraft.header_name.trim() ? { header_name: slipDraft.header_name.trim() } : {}),
        ...(slipDraft.address_line.trim() ? { address_line: slipDraft.address_line.trim() } : {}),
        ...(slipDraft.phone_line.trim() ? { phone_line: slipDraft.phone_line.trim() } : {}),
        ...(slipDraft.support_url.trim() ? { support_url: slipDraft.support_url.trim() } : {}),
        ...(footerLines.length > 0 ? { footer_lines: footerLines } : {}),
        show_note: slipDraft.show_note,
        show_landmark: slipDraft.show_landmark,
      },
      kot: {
        ...(slipDraft.kot_title.trim() ? { title: slipDraft.kot_title.trim() } : {}),
        ...(slipDraft.kot_footer_line.trim()
          ? { footer_line: slipDraft.kot_footer_line.trim() }
          : {}),
        buzzer: {
          beeps: Math.trunc(slipDraft.kot_beeps),
          length: Math.trunc(slipDraft.kot_length),
        },
        copies: Math.trunc(slipDraft.kot_copies),
      },
    };
  };

  const slipErrors = validatePrintSlipConfig(buildPrintSlipConfig());

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const firstSlipErr = slipErrors[0];
    if (firstSlipErr) {
      setActionMsg({ kind: 'err', text: firstSlipErr });
      return;
    }
    // A part is saved whole (settings.ts #72), so each starts from what the server holds; an unchanged part is not sent.
    const now: Partial<StoreSettings> = {
      ...(saved.kitchen_mode ? { kitchen_mode: { ...saved.kitchen_mode, mode: kitchenMode } } : {}),
      ...(saved.pricing_defaults
        ? {
            pricing_defaults: {
              ...saved.pricing_defaults,
              default_min_order_value_paise: Math.round(movInr * 100),
              default_delivery_fee_paise: Math.round(deliveryFeeInr * 100),
              default_free_delivery_above_paise: freeDeliveryInr.trim() === '' ? null : Math.round(Number(freeDeliveryInr) * 100),
              max_cod_order_value_paise: Math.round(codCapInr * 100),
            },
          }
        : {}),
      ...(saved.tax_config ? { tax_config: { ...saved.tax_config, gst_rate_bps: Math.round(gstRatePct * 100) } } : {}),
      ...(saved.merchant_legal
        ? {
            merchant_legal: {
              legal_name: legal.legal_name.trim(),
              trade_name: legal.trade_name.trim(),
              address_line: legal.address_line.trim(),
              gstin: legal.gstin.replace(/\s/g, '').toUpperCase(),
              fssai_number: legal.fssai_number.replace(/\s/g, ''),
              support_phone_e164: phoneE164(legal.support_phone),
              grievance_officer: { name: legal.grievance_name.trim(), email: legal.grievance_email.trim(), phone_e164: phoneE164(legal.grievance_phone) },
            },
          }
        : {}),
    };
    const payload = Object.fromEntries(Object.entries(now).filter(([k, v]) => !same(v, saved[k as keyof StoreSettings]))) as Partial<StoreSettings>;
    if (!same(slipDraft, savedSlip)) payload.print_slip_config = buildPrintSlipConfig();
    if (Object.keys(payload).length === 0) {
      setActionMsg({ kind: 'ok', text: 'Nothing has changed, so nothing was saved.' });
      return;
    }
    setBusyKey('save-settings');
    setActionMsg(null);
    try {
      await apiClient.put('/admin/settings', payload, { staffAuth: true });
      setSaved((p) => ({ ...p, ...payload }));
      setSavedSlip(slipDraft);
      setActionMsg({
        kind: 'ok',
        text: 'Settings saved. New orders and bills use them from now on.',
      });
      await refreshStoreAvailability();
    } catch (err) {
      if (isPendingEndpointError(err)) {
        setPendingRoutes((p) => ({ ...p, '#72': true }));
      }
      setActionMsg({ kind: 'err', text: extractAdminError(err).message });
    } finally {
      setBusyKey(null);
    }
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <SkeletonCard lines={4} />
        <SkeletonCard lines={5} />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Top Action Feedback */}
      {actionMsg ? (
        actionMsg.kind === 'err' ? (
          <ErrorBanner message={actionMsg.text} />
        ) : (
          <div
            role="status"
            className="rounded-[10px] border border-veg-green/45 bg-prepaid-soft px-4 py-3 text-sm font-bold text-prepaid-green"
          >
            {actionMsg.text}
          </div>
        )
      ) : null}

      {/* Summary KPI Strip */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-[10px] border border-antique-gold/35 bg-crisp-white p-4 shadow-[var(--shadow-warm)]">
          <p className="m-0 text-[11px] font-bold uppercase tracking-wider text-muted-ink">
            Store Availability
          </p>
          <p className="m-0 mt-1 text-xl font-extrabold text-dark-espresso">
            {storeAvailability?.state ?? 'UNKNOWN'}
          </p>
          <p className="m-0 mt-1 text-xs text-muted-ink tabular-nums">
            {storeAvailability?.next_open_ist
              ? `Next open: ${formatNextOpenIst(storeAvailability.next_open_ist)} IST`
              : storeAvailability?.checkout_allowed
                ? 'Customer checkout enabled'
                : 'Checkout currently paused'}
          </p>
        </div>

        <div className="rounded-[10px] border border-antique-gold/35 bg-crisp-white p-4 shadow-[var(--shadow-warm)]">
          <p className="m-0 text-[11px] font-bold uppercase tracking-wider text-muted-ink">
            Kitchen Routing Mode
          </p>
          <p className="m-0 mt-1 text-xl font-extrabold text-burnt-brown">{kitchenMode}</p>
          <p className="m-0 mt-1 text-xs text-muted-ink tabular-nums">
            KOT SLA: 90s · Max reprint: 15m
          </p>
        </div>

        <div className="rounded-[10px] border border-antique-gold/35 bg-crisp-white p-4 shadow-[var(--shadow-warm)]">
          <p className="m-0 text-[11px] font-bold uppercase tracking-wider text-muted-ink">
            Pricing & COD Guardrails
          </p>
          <p className="m-0 mt-1 text-xl font-extrabold text-dark-espresso tabular-nums">
            MOV {formatInr(movInr * 100)} · COD ≤ {formatInr(codCapInr * 100)}
          </p>
          <p className="m-0 mt-1 text-xs text-muted-ink tabular-nums">
            Fee {formatInr(deliveryFeeInr * 100)} · {freeDeliveryInr.trim() === '' ? 'Never free' : `Free ≥ ${formatInr(Number(freeDeliveryInr) * 100)}`}
          </p>
        </div>

        <div className="rounded-[10px] border border-antique-gold/35 bg-crisp-white p-4 shadow-[var(--shadow-warm)] flex flex-col justify-between">
          <p className="m-0 text-[11px] font-bold uppercase tracking-wider text-muted-ink">
            Quick Operations
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Link
              href="/admin/reports"
              className="rounded-lg bg-burnt-brown px-3 py-1.5 text-xs font-bold text-royal-ivory hover:bg-burnt-brown-hover"
            >
              Daily Ledger & CSV
            </Link>
            <Link
              href="/admin/health"
              className="rounded-lg border border-antique-gold/50 bg-soft-cream px-3 py-1.5 text-xs font-bold text-dark-espresso"
            >
              Health & Codes
            </Link>
          </div>
        </div>
      </div>

      {/* Sub-view Switcher */}
      <div className="flex flex-wrap gap-2 border-b border-antique-gold/30 pb-2">
        {(
          [
            ['overview', 'Emergency Overrides'],
            ['shifts', '7-Day IST Shifts'],
            ['holidays', 'Festival Date Overrides'],
            ['settings', 'Kitchen Mode, Pricing & Slip Config'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setSubTab(id)}
            className={`min-h-10 rounded-lg px-3.5 py-2 text-xs font-bold transition-colors ${
              subTab === id
                ? 'bg-dark-espresso text-champagne-gold'
                : 'border border-antique-gold/40 bg-crisp-white text-dark-espresso hover:bg-soft-cream'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* 1. Emergency Auto-Expiring Overrides */}
      {subTab === 'overview' ? (
        <AdminSectionCard
          title="Emergency Manual Overrides"
          subtitle="All manual closures or force-opens auto-expire in ≤ 12 hours — zero forgotten closures."
        >
          {pendingRoutes['#52'] ? (
            <div className="mb-3">
              <PendingEndpointNotice endpoint="POST /api/admin/store/overrides (#52)" />
            </div>
          ) : null}

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="space-y-3 rounded-lg border border-antique-gold/30 bg-warm-ivory/60 p-4">
              <label className="block text-xs font-bold text-dark-espresso">
                Override Reason (required)
                <input
                  type="text"
                  value={overrideReason}
                  maxLength={140}
                  onChange={(e) => setOverrideReason(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-antique-gold/50 bg-crisp-white px-3 py-2 text-sm text-dark-espresso"
                  placeholder="e.g., Heavy rain in Nalgonda / Private event rush"
                />
              </label>

              <label className="block text-xs font-bold text-dark-espresso">
                Duration Hours (max 12h)
                <input
                  type="number"
                  min={0.5}
                  max={12}
                  step={0.5}
                  value={overrideHours}
                  onChange={(e) => setOverrideHours(Number(e.target.value) || 1)}
                  className="mt-1 w-32 rounded-lg border border-antique-gold/50 bg-crisp-white px-3 py-2 text-sm tabular-nums"
                />
              </label>

              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => void handleCreateOverride('FORCE_CLOSED', 1)}
                  className="min-h-10 rounded-lg bg-non-veg-red px-3.5 py-2 text-xs font-bold text-crisp-white disabled:opacity-60"
                >
                  Pause Store (1h)
                </button>
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => void handleCreateOverride('FORCE_CLOSED', 2)}
                  className="min-h-10 rounded-lg bg-non-veg-red px-3.5 py-2 text-xs font-bold text-crisp-white disabled:opacity-60"
                >
                  Pause Store (2h)
                </button>
                {overrideHours !== 1 && overrideHours !== 2 ? (
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() => void handleCreateOverride('FORCE_CLOSED', overrideHours)}
                    className="min-h-10 rounded-lg border border-non-veg-red bg-danger-soft px-3.5 py-2 text-xs font-bold text-non-veg-red disabled:opacity-60"
                  >
                    Pause Store ({overrideHours}h)
                  </button>
                ) : null}
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => void handleCreateOverride('FORCE_OPEN', overrideHours)}
                  className="min-h-10 rounded-lg bg-veg-green px-3.5 py-2 text-xs font-bold text-crisp-white disabled:opacity-60"
                >
                  Force Open ({overrideHours}h · Bypass Cutoff)
                </button>
              </div>
            </div>

            <div className="space-y-2.5 rounded-lg border border-antique-gold/30 bg-crisp-white p-4">
              <div className="flex items-center justify-between">
                <h3 className="m-0 text-sm font-bold text-dark-espresso">
                  Active Override State
                </h3>
                {pendingRoutes['A-3'] ? (
                  <span className="rounded bg-cod-fill px-2 py-0.5 text-[10px] font-bold text-rust-brown">
                    A-3 list pending sync
                  </span>
                ) : null}
              </div>

              {storeAvailability?.active_override ? (
                <div className="rounded-lg border border-cod-orange/50 bg-cod-fill p-3 text-xs">
                  <p className="m-0 font-extrabold text-rust-brown">
                    Live Store Override: {storeAvailability.active_override.mode}
                  </p>
                  <p className="m-0 mt-0.5 text-muted-ink tabular-nums">
                    Expires at {formatIstDateTime(storeAvailability.active_override.expires_at)} IST
                  </p>
                </div>
              ) : null}

              {activeOverrides.length === 0 ? (
                <p className="m-0 text-xs text-muted-ink">
                  No tracked manual override active — following 7-day IST schedule.
                </p>
              ) : (
                <ul className="m-0 list-none space-y-2 p-0">
                  {activeOverrides.map((ov, idx) => (
                    <li
                      key={ov.id ?? `${ov.mode}-${idx}`}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-antique-gold/30 bg-warm-ivory/60 px-3 py-2 text-xs"
                    >
                      <div>
                        <span className="font-extrabold text-dark-espresso">{ov.mode}</span>
                        {ov.reason ? <span className="ml-2 text-muted-ink">{ov.reason}</span> : null}
                        <p className="m-0 mt-0.5 text-[11px] text-muted-ink tabular-nums">
                          Expires {formatIstDateTime(ov.expires_at)} IST
                        </p>
                      </div>
                      {ov.id ? (
                        <button
                          type="button"
                          disabled={busyKey !== null}
                          onClick={() => void handleDeleteOverride(ov.id!)}
                          className="min-h-8 rounded border border-non-veg-red/50 bg-crisp-white px-2.5 text-xs font-bold text-non-veg-red hover:bg-danger-soft"
                        >
                          Clear Override
                        </button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </AdminSectionCard>
      ) : null}

      {/* 2. Weekly 7-Day Split-Shift Schedules */}
      {subTab === 'shifts' ? (
        <AdminSectionCard
          title="7-Day Split-Shift & Midnight-Crossing Schedule"
          subtitle="Two daily IST service windows per weekday with pre-close order cutoffs."
          right={
            <button
              type="button"
              disabled={busyKey !== null}
              onClick={() => void handleSaveSchedules()}
              className="min-h-10 rounded-lg bg-burnt-brown px-4 py-2 text-xs font-bold text-royal-ivory hover:bg-burnt-brown-hover disabled:opacity-60"
            >
              {busyKey === 'save-shifts' ? 'Saving…' : 'Save 7-Day Schedule'}
            </button>
          }
        >
          {pendingRoutes['A-1'] || pendingRoutes['#50'] ? (
            <div className="mb-3">
              <PendingEndpointNotice endpoint="GET/PUT /api/admin/store/schedules (A-1 / #50)" />
            </div>
          ) : null}

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-antique-gold/40 bg-warm-ivory text-[11px] font-bold uppercase text-muted-ink">
                  <th className="p-2.5">Day</th>
                  <th className="p-2.5">Shift</th>
                  <th className="p-2.5">Open (IST)</th>
                  <th className="p-2.5">Close (IST)</th>
                  <th className="p-2.5">Cutoff (min)</th>
                  <th className="p-2.5">Crosses Midnight</th>
                  <th className="p-2.5">Active</th>
                </tr>
              </thead>
              <tbody>
                {shifts.map((s, idx) => {
                  const shiftNo = shifts.slice(0, idx).filter((x) => x.day_of_week === s.day_of_week).length + 1;
                  return (
                  <tr
                    key={`${s.day_of_week}-${shiftNo}`}
                    className="border-b border-antique-gold/20"
                  >
                    <td className="p-2 font-bold text-dark-espresso">
                      {DAY_NAMES[s.day_of_week] ?? `Day ${s.day_of_week}`}
                    </td>
                    <td className="p-2 tabular-nums">
                      Shift {shiftNo}
                    </td>
                    <td className="p-2">
                      <input
                        type="time"
                        value={s.open_time_ist}
                        onChange={(e) => {
                          const v = e.target.value;
                          setShifts((prev) =>
                            prev.map((row, rIdx) =>
                              rIdx === idx ? { ...row, open_time_ist: v } : row,
                            ),
                          );
                        }}
                        className="rounded border border-antique-gold/40 px-2 py-1 tabular-nums"
                      />
                    </td>
                    <td className="p-2">
                      <input
                        type="time"
                        value={s.close_time_ist}
                        onChange={(e) => {
                          const v = e.target.value;
                          setShifts((prev) =>
                            prev.map((row, rIdx) =>
                              rIdx === idx ? { ...row, close_time_ist: v } : row,
                            ),
                          );
                        }}
                        className="rounded border border-antique-gold/40 px-2 py-1 tabular-nums"
                      />
                    </td>
                    <td className="p-2">
                      <input
                        type="number"
                        min={0}
                        max={120}
                        value={s.last_order_cutoff_min}
                        onChange={(e) => {
                          const v = Math.trunc(Number(e.target.value)) || 0;
                          setShifts((prev) =>
                            prev.map((row, rIdx) =>
                              rIdx === idx ? { ...row, last_order_cutoff_min: v } : row,
                            ),
                          );
                        }}
                        className="w-20 rounded border border-antique-gold/40 px-2 py-1 tabular-nums"
                      />
                    </td>
                    <td className="p-2 font-semibold">
                      {/* Derived, not stored: a close at or before the open runs past 00:00 (adminStore.ts:L17). */}
                      {crossesMidnight(s) ? 'Yes (past 00:00)' : 'No'}
                    </td>
                    <td className="p-2">
                      <label className="inline-flex items-center gap-1.5 font-semibold">
                        <input
                          type="checkbox"
                          checked={s.is_active}
                          onChange={(e) => {
                            const v = e.target.checked;
                            setShifts((prev) =>
                              prev.map((row, rIdx) => (rIdx === idx ? { ...row, is_active: v } : row)),
                            );
                          }}
                        />
                        <span>Open</span>
                      </label>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </AdminSectionCard>
      ) : null}

      {/* 3. Festival / Holiday Date Overrides */}
      {subTab === 'holidays' ? (
        <AdminSectionCard
          title="Festival & Holiday Date Overrides"
          subtitle="Close all day for Sankranti / Ugadi or specify custom date hours."
        >
          {pendingRoutes['A-2'] || pendingRoutes['#51'] ? (
            <div className="mb-3">
              <PendingEndpointNotice endpoint="GET/PUT /api/admin/store/date-overrides (A-2 / #51)" />
            </div>
          ) : null}

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <form onSubmit={(e) => void handleSaveDateOverride(e)} className="space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block text-xs font-bold">
                  Date (IST)
                  <input
                    type="date"
                    required
                    value={holidayDateIst}
                    onChange={(e) => setHolidayDateIst(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-antique-gold/50 px-3 py-2 text-sm tabular-nums"
                  />
                </label>

                <label className="block text-xs font-bold">
                  Status
                  <select
                    value={holidayClosed ? 'CLOSED' : 'CUSTOM'}
                    onChange={(e) => setHolidayClosed(e.target.value === 'CLOSED')}
                    className="mt-1 w-full rounded-lg border border-antique-gold/50 px-3 py-2 text-sm"
                  >
                    <option value="CLOSED">Closed All Day</option>
                    <option value="CUSTOM">Custom Hours JSON</option>
                  </select>
                </label>
              </div>

              <label className="block text-xs font-bold">
                Reason / Festival Name
                <input
                  type="text"
                  required
                  value={holidayReason}
                  onChange={(e) => setHolidayReason(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-antique-gold/50 px-3 py-2 text-sm"
                  placeholder="e.g., Sankranti — Closed All Day"
                />
              </label>

              {!holidayClosed ? (
                <label className="block text-xs font-bold">
                  Custom Shifts JSON (optional)
                  <textarea
                    rows={3}
                    value={holidayShiftsJson}
                    onChange={(e) => setHolidayShiftsJson(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-antique-gold/50 px-3 py-2 font-mono text-xs"
                    placeholder='[{"open_time_ist":"12:00","close_time_ist":"21:00"}]'
                  />
                </label>
              ) : null}

              <button
                type="submit"
                disabled={busyKey !== null}
                className="min-h-10 rounded-lg bg-burnt-brown px-4 py-2 text-xs font-bold text-royal-ivory hover:bg-burnt-brown-hover"
              >
                {busyKey === 'save-holiday' ? 'Saving…' : 'Save Date Override'}
              </button>
            </form>

            <div>
              <h3 className="m-0 text-sm font-bold text-dark-espresso">
                Configured Date Overrides
              </h3>
              {dateOverrides.length === 0 ? (
                <p className="mt-2 text-xs text-muted-ink">No holiday date overrides loaded yet.</p>
              ) : (
                <ul className="m-0 mt-2 list-none space-y-2 p-0">
                  {dateOverrides.map((d) => (
                    <li
                      key={d.date_ist}
                      className="flex items-center justify-between rounded-lg border border-antique-gold/30 bg-warm-ivory/60 px-3 py-2 text-xs"
                    >
                      <div>
                        <span className="font-bold tabular-nums">{d.date_ist}</span>
                        <span className="mx-1.5">—</span>
                        <span>{d.reason}</span>
                      </div>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          d.is_closed
                            ? 'bg-danger-soft text-non-veg-red'
                            : 'bg-prepaid-soft text-prepaid-green'
                        }`}
                      >
                        {d.is_closed ? 'Closed All Day' : 'Custom Shifts'}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </AdminSectionCard>
      ) : null}

      {/* 4. Kitchen Operations Mode, Pricing Defaults & Thermal Print Slip Config */}
      {subTab === 'settings' ? (
        <AdminSectionCard
          title="Kitchen Mode, Pricing Defaults & ESC/POS Slip Config"
          subtitle="Safe mid-shift Kitchen Mode toggle freezes existing orders via kitchen_mode_snapshot."
        >
          {pendingRoutes['#71'] || pendingRoutes['#72'] ? (
            <div className="mb-3">
              <PendingEndpointNotice endpoint="GET/PUT /api/admin/settings (#71 / #72)" />
            </div>
          ) : null}

          <form onSubmit={(e) => void handleSaveSettings(e)} className="space-y-6">
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
              <div className="rounded-lg border border-antique-gold/35 bg-warm-ivory/50 p-4 space-y-3">
                <h3 className="m-0 text-sm font-bold text-dark-espresso">
                  Kitchen Routing Mode
                </h3>
                <div className="space-y-2 text-xs">
                  <label className="flex items-start gap-2 rounded-lg border border-antique-gold/40 bg-crisp-white p-2.5 cursor-pointer">
                    <input
                      type="radio"
                      name="kitchenMode"
                      checked={kitchenMode === 'PRINTER_KOT'}
                      onChange={() => setKitchenMode('PRINTER_KOT')}
                    />
                    <span>
                      <strong className="block">PRINTER_KOT (Day-0 Dual LAN :9100)</strong>
                      <span className="text-muted-ink">3-step public tracker · paper KOT tickets</span>
                    </span>
                  </label>
                  <label className="flex items-start gap-2 rounded-lg border border-antique-gold/40 bg-crisp-white p-2.5 cursor-pointer">
                    <input
                      type="radio"
                      name="kitchenMode"
                      checked={kitchenMode === 'KDS'}
                      onChange={() => setKitchenMode('KDS')}
                    />
                    <span>
                      <strong className="block">KDS (Phase-2 ST-A18 Tablet)</strong>
                      <span className="text-muted-ink">5-step tracker · bilingual kitchen screen</span>
                    </span>
                  </label>
                </div>

                <p className="m-0 text-xs text-muted-ink">
                  Fixed: an unprinted kitchen slip raises the alarm after 90 seconds; a slip can be reprinted for 15 minutes.
                </p>
              </div>

              <div className="rounded-lg border border-antique-gold/35 bg-warm-ivory/50 p-4 space-y-3">
                <h3 className="m-0 text-sm font-bold text-dark-espresso">
                  Pricing & Order Caps (₹)
                </h3>
                <div className="grid grid-cols-2 gap-2.5 text-xs">
                  <label className="block font-bold">
                    Default MOV (₹)
                    <input
                      type="number"
                      min={0}
                      step="any"
                      value={movInr}
                      onChange={(e) => setMovInr(Number(e.target.value) || 0)}
                      className="mt-1 w-full rounded border border-antique-gold/50 bg-crisp-white px-2.5 py-1.5 tabular-nums"
                    />
                  </label>
                  <label className="block font-bold">
                    Delivery Fee (₹)
                    <input
                      type="number"
                      min={0}
                      step="any"
                      value={deliveryFeeInr}
                      onChange={(e) => setDeliveryFeeInr(Number(e.target.value) || 0)}
                      className="mt-1 w-full rounded border border-antique-gold/50 bg-crisp-white px-2.5 py-1.5 tabular-nums"
                    />
                  </label>
                  <label className="block font-bold">
                    Free Delivery ≥ (₹)
                    <input
                      type="number"
                      min={0}
                      step="any"
                      placeholder="Never free"
                      value={freeDeliveryInr}
                      onChange={(e) => setFreeDeliveryInr(e.target.value)}
                      className="mt-1 w-full rounded border border-antique-gold/50 bg-crisp-white px-2.5 py-1.5 tabular-nums"
                    />
                  </label>
                  <label className="block font-bold">
                    COD Cap (₹)
                    <input
                      type="number"
                      min={0}
                      step="any"
                      value={codCapInr}
                      onChange={(e) => setCodCapInr(Number(e.target.value) || 0)}
                      className="mt-1 w-full rounded border border-antique-gold/50 bg-crisp-white px-2.5 py-1.5 tabular-nums"
                    />
                  </label>
                </div>
              </div>

              <div className="rounded-lg border border-antique-gold/35 bg-warm-ivory/50 p-4 space-y-2.5 text-xs">
                <h3 className="m-0 text-sm font-bold text-dark-espresso">
                  Merchant Legal & GST Config
                </h3>
                <label className="block font-bold">
                  Legal Name (as on the GST certificate)
                  <input
                    type="text"
                    value={legal.legal_name}
                    onChange={(e) => setLegal((p) => ({ ...p, legal_name: e.target.value }))}
                    className="mt-1 w-full rounded border border-antique-gold/50 bg-crisp-white px-2.5 py-1.5"
                  />
                </label>
                <label className="block font-bold">
                  Trade Name
                  <input
                    type="text"
                    value={legal.trade_name}
                    onChange={(e) => setLegal((p) => ({ ...p, trade_name: e.target.value }))}
                    className="mt-1 w-full rounded border border-antique-gold/50 bg-crisp-white px-2.5 py-1.5"
                  />
                </label>
                <label className="block font-bold">
                  Address on Bills
                  <input
                    type="text"
                    value={legal.address_line}
                    onChange={(e) => setLegal((p) => ({ ...p, address_line: e.target.value }))}
                    className="mt-1 w-full rounded border border-antique-gold/50 bg-crisp-white px-2.5 py-1.5"
                  />
                </label>
                <label className="block font-bold">
                  GSTIN
                  <input
                    type="text"
                    value={legal.gstin}
                    onChange={(e) => setLegal((p) => ({ ...p, gstin: e.target.value }))}
                    placeholder="15 characters"
                    className="mt-1 w-full rounded border border-antique-gold/50 bg-crisp-white px-2.5 py-1.5"
                  />
                </label>
                <label className="block font-bold">
                  FSSAI License
                  <input
                    type="text"
                    value={legal.fssai_number}
                    onChange={(e) => setLegal((p) => ({ ...p, fssai_number: e.target.value }))}
                    inputMode="numeric"
                    placeholder="14 digits"
                    className="mt-1 w-full rounded border border-antique-gold/50 bg-crisp-white px-2.5 py-1.5"
                  />
                </label>
                <label className="block font-bold">
                  Support Phone
                  <input
                    type="text"
                    value={legal.support_phone}
                    onChange={(e) => setLegal((p) => ({ ...p, support_phone: e.target.value }))}
                    inputMode="tel"
                    className="mt-1 w-full rounded border border-antique-gold/50 bg-crisp-white px-2.5 py-1.5"
                  />
                </label>
                <label className="block font-bold">
                  Grievance Officer
                  <input
                    type="text"
                    value={legal.grievance_name}
                    onChange={(e) => setLegal((p) => ({ ...p, grievance_name: e.target.value }))}
                    className="mt-1 w-full rounded border border-antique-gold/50 bg-crisp-white px-2.5 py-1.5"
                  />
                </label>
                <label className="block font-bold">
                  Grievance Email
                  <input
                    type="text"
                    value={legal.grievance_email}
                    onChange={(e) => setLegal((p) => ({ ...p, grievance_email: e.target.value }))}
                    inputMode="email"
                    className="mt-1 w-full rounded border border-antique-gold/50 bg-crisp-white px-2.5 py-1.5"
                  />
                </label>
                <label className="block font-bold">
                  Grievance Phone
                  <input
                    type="text"
                    value={legal.grievance_phone}
                    onChange={(e) => setLegal((p) => ({ ...p, grievance_phone: e.target.value }))}
                    inputMode="tel"
                    className="mt-1 w-full rounded border border-antique-gold/50 bg-crisp-white px-2.5 py-1.5"
                  />
                </label>
                <label className="block font-bold">
                  GST Rate (%)
                  <input
                    type="number"
                    min={0}
                    max={28}
                    step="any"
                    value={gstRatePct}
                    onChange={(e) => setGstRatePct(Number(e.target.value) || 0)}
                    className="mt-1 w-full rounded border border-antique-gold/50 bg-crisp-white px-2.5 py-1.5 tabular-nums"
                  />
                </label>
                <p className="m-0 text-muted-ink">Menu prices include GST.</p>
              </div>
            </div>

            {/* Print Slip Config (ASCII + Statutory/Price Guardrails) */}
            <div className="rounded-lg border border-antique-gold/40 bg-crisp-white p-4 space-y-4">
              <div>
                <h3 className="m-0 text-sm font-bold text-dark-espresso">
                  Thermal ESC/POS Print Slip Config (`print_slip_config`)
                </h3>
                <p className="m-0 mt-0.5 text-xs text-muted-ink">
                  Leave a line blank to print the built-in slip. Printable English ASCII only (`0x20–0x7E`). Bill lines cannot duplicate statutory GSTIN/FSSAI/payment strings; KOT lines cannot expose prices or phone numbers.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 text-xs">
                <div className="space-y-2.5">
                  <p className="m-0 font-bold uppercase tracking-wider text-burnt-brown">
                    80mm Customer Bill Slip
                  </p>
                  <label className="block font-bold">
                    Header Name (max 48)
                    <input
                      type="text"
                      maxLength={48}
                      value={slipDraft.header_name}
                      onChange={(e) =>
                        setSlipDraft((p) => ({ ...p, header_name: e.target.value }))
                      }
                      className="mt-1 w-full rounded border border-antique-gold/50 px-2.5 py-1.5 font-mono"
                    />
                  </label>
                  <label className="block font-bold">
                    Address Line (max 96)
                    <input
                      type="text"
                      maxLength={96}
                      value={slipDraft.address_line}
                      onChange={(e) =>
                        setSlipDraft((p) => ({ ...p, address_line: e.target.value }))
                      }
                      className="mt-1 w-full rounded border border-antique-gold/50 px-2.5 py-1.5 font-mono"
                    />
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="block font-bold">
                      Phone Line (max 48)
                      <input
                        type="text"
                        maxLength={48}
                        value={slipDraft.phone_line}
                        onChange={(e) =>
                          setSlipDraft((p) => ({ ...p, phone_line: e.target.value }))
                        }
                        className="mt-1 w-full rounded border border-antique-gold/50 px-2.5 py-1.5 font-mono"
                      />
                    </label>
                    <label className="block font-bold">
                      Support URL (max 80)
                      <input
                        type="text"
                        maxLength={80}
                        value={slipDraft.support_url}
                        onChange={(e) =>
                          setSlipDraft((p) => ({ ...p, support_url: e.target.value }))
                        }
                        className="mt-1 w-full rounded border border-antique-gold/50 px-2.5 py-1.5 font-mono"
                      />
                    </label>
                  </div>
                  <label className="block font-bold">
                    Footer Lines (up to 4 lines, 48 chars each)
                    <textarea
                      rows={3}
                      value={slipDraft.footer_lines_text}
                      onChange={(e) =>
                        setSlipDraft((p) => ({ ...p, footer_lines_text: e.target.value }))
                      }
                      className="mt-1 w-full rounded border border-antique-gold/50 px-2.5 py-1.5 font-mono"
                    />
                  </label>
                  <div className="flex flex-wrap gap-4 pt-1">
                    <label className="inline-flex items-center gap-1.5 font-semibold">
                      <input
                        type="checkbox"
                        checked={slipDraft.show_note}
                        onChange={(e) =>
                          setSlipDraft((p) => ({ ...p, show_note: e.target.checked }))
                        }
                      />
                      <span>Print Cooking Note on Bill</span>
                    </label>
                    <label className="inline-flex items-center gap-1.5 font-semibold">
                      <input
                        type="checkbox"
                        checked={slipDraft.show_landmark}
                        onChange={(e) =>
                          setSlipDraft((p) => ({ ...p, show_landmark: e.target.checked }))
                        }
                      />
                      <span>Print Delivery Landmark on Bill</span>
                    </label>
                  </div>
                </div>

                <div className="space-y-2.5">
                  <p className="m-0 font-bold uppercase tracking-wider text-burnt-brown">
                    Kitchen KOT Slip & Buzzer (`192.168.1.201:9100`)
                  </p>
                  <label className="block font-bold">
                    KOT Title (max 30, zero prices/phones)
                    <input
                      type="text"
                      maxLength={30}
                      value={slipDraft.kot_title}
                      onChange={(e) =>
                        setSlipDraft((p) => ({ ...p, kot_title: e.target.value }))
                      }
                      className="mt-1 w-full rounded border border-antique-gold/50 px-2.5 py-1.5 font-mono"
                    />
                  </label>
                  <label className="block font-bold">
                    KOT Footer Line (max 48, zero prices/phones)
                    <input
                      type="text"
                      maxLength={48}
                      value={slipDraft.kot_footer_line}
                      onChange={(e) =>
                        setSlipDraft((p) => ({ ...p, kot_footer_line: e.target.value }))
                      }
                      className="mt-1 w-full rounded border border-antique-gold/50 px-2.5 py-1.5 font-mono"
                    />
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    <label className="block font-bold">
                      Beeps (1–9)
                      <input
                        type="number"
                        min={1}
                        max={9}
                        value={slipDraft.kot_beeps}
                        onChange={(e) =>
                          setSlipDraft((p) => ({ ...p, kot_beeps: Number(e.target.value) || 1 }))
                        }
                        className="mt-1 w-full rounded border border-antique-gold/50 px-2.5 py-1.5 tabular-nums"
                      />
                    </label>
                    <label className="block font-bold">
                      Pulse Len (1–9)
                      <input
                        type="number"
                        min={1}
                        max={9}
                        value={slipDraft.kot_length}
                        onChange={(e) =>
                          setSlipDraft((p) => ({ ...p, kot_length: Number(e.target.value) || 1 }))
                        }
                        className="mt-1 w-full rounded border border-antique-gold/50 px-2.5 py-1.5 tabular-nums"
                      />
                    </label>
                    <label className="block font-bold">
                      KOT Copies (1–3)
                      <input
                        type="number"
                        min={1}
                        max={3}
                        value={slipDraft.kot_copies}
                        onChange={(e) =>
                          setSlipDraft((p) => ({ ...p, kot_copies: Number(e.target.value) || 1 }))
                        }
                        className="mt-1 w-full rounded border border-antique-gold/50 px-2.5 py-1.5 tabular-nums"
                      />
                    </label>
                  </div>

                  {slipErrors.length > 0 ? (
                    <div
                      role="alert"
                      className="rounded-lg border border-non-veg-red bg-danger-soft p-3 text-xs text-non-veg-red"
                    >
                      <p className="m-0 font-bold">Print Slip Validation Issues:</p>
                      <ul className="m-0 mt-1 list-disc pl-4 space-y-0.5">
                        {slipErrors.map((errText) => (
                          <li key={errText}>{errText}</li>
                        ))}
                      </ul>
                    </div>
                  ) : (
                    <div className="rounded-lg border border-veg-green/40 bg-prepaid-soft p-3 text-xs font-semibold text-prepaid-green">
                      Print slip ASCII and PII guardrails look clean.
                    </div>
                  )}
                </div>
              </div>
            </div>

            {Object.keys(saved).length > 0 ? (
              <details className="rounded-lg border border-antique-gold/30 bg-warm-ivory/40 p-3 text-xs">
                <summary className="cursor-pointer font-bold text-muted-ink">
                  Raw Settings Snapshot from Backend
                </summary>
                <pre className="m-0 mt-2 overflow-x-auto font-mono text-[11px]">
                  {JSON.stringify(saved, null, 2)}
                </pre>
              </details>
            ) : null}

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={busyKey !== null || slipErrors.length > 0}
                className="min-h-11 rounded-lg bg-burnt-brown px-5 py-2.5 text-sm font-bold text-royal-ivory hover:bg-burnt-brown-hover disabled:opacity-60"
              >
                {busyKey === 'save-settings'
                  ? 'Saving Settings…'
                  : 'Save Runtime Settings'}
              </button>
            </div>
          </form>
        </AdminSectionCard>
      ) : null}
    </div>
  );
}
