import { ApiClientError } from '../../api/client';
import type { AssignmentStatus } from '../../api/types';
import { friendlyError } from '../../api/friendlyError';
import type { Locale } from '../../i18n/I18nProvider';

export function formatInr(paise: number): string {
  const abs = Math.abs(paise);
  const rupees = abs / 100;
  const hasPaise = abs % 100 !== 0;
  const formatted = rupees.toLocaleString('en-IN', {
    minimumFractionDigits: hasPaise ? 2 : 0,
    maximumFractionDigits: hasPaise ? 2 : 0,
  });
  return `${paise < 0 ? '-' : ''}₹${formatted}`;
}

export function formatIstTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function formatIstDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function todayIstDateInput(): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date());
    const y = parts.find((p) => p.type === 'year')?.value ?? '2026';
    const m = parts.find((p) => p.type === 'month')?.value ?? '12';
    const d = parts.find((p) => p.type === 'day')?.value ?? '12';
    return `${y}-${m}-${d}`;
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export function formatMmSs(totalSec: number): string {
  const clamped = Math.max(0, Math.floor(totalSec));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatDeliveryAddress(address: Record<string, unknown>): {
  text: string;
  mapsHref: string;
} {
  const parts = [
    address.house_no,
    address.colony_or_street,
    address.landmark,
    address.area_tag,
  ].filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
  const text = parts.join(', ') || 'Nalgonda Delivery Address';

  const lat = address.lat;
  const lng = address.lng;
  const mapsHref =
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng)
      ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${lat},${lng}`)}`
      : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${text}, Nalgonda, Telangana`)}`;

  return { text, mapsHref };
}

export interface ScopedKeyRef {
  sig: string;
  key: string;
}

export function getOrCreateScopedKey(
  ref: { current: ScopedKeyRef | null },
  sig: string,
): string {
  if (!ref.current || ref.current.sig !== sig) {
    ref.current = { sig, key: crypto.randomUUID() };
  }
  return ref.current.key;
}

export function isTransientDeliveryError(err: unknown): boolean {
  if (err instanceof ApiClientError) {
    return (
      err.code === 'GATEWAY_TIMEOUT_RETRY' ||
      err.code === 'IDEMPOTENCY_IN_PROGRESS' ||
      err.code === 'SERVICE_UNAVAILABLE' ||
      err.status === 502 ||
      err.status === 503 ||
      err.status === 504
    );
  }
  return true;
}

const RIDER_ERRORS_TE = {
  INVALID_OTP: 'తప్పు PIN. దయచేసి కస్టమర్‌తో 4-అంకెల పిన్ నిర్ధారించండి.',
  INVALID_OTP_CASH_RECORDED: 'నగదు సేకరణ నమోదైంది! కానీ PIN తప్పు — సరైన PIN మళ్లీ నమోదు చేయండి.',
  OTP_LOCKED: '5 తప్పు ప్రయత్నాల తర్వాత PIN లాక్ అయింది. కౌంటర్‌కు కాల్ చేయండి.',
  ASSIGNMENT_REVOKED: 'మీరు ఆఫ్‌లైన్‌లో ఉన్నప్పుడు కౌంటర్ ఈ ఆర్డర్‌ను వేరే వారికి ఇచ్చింది.',
} as const;

export function extractDeliveryError(err: unknown, locale: Locale): {
  code?: string;
  message: string;
  attemptsRemaining?: number;
} {
  const said = friendlyError(err, locale, locale === 'te' ? RIDER_ERRORS_TE : undefined);
  // The server sends `attempts_left`; API §3 L119 names it `attempts_remaining` (BD-135 d).
  const left = err instanceof ApiClientError ? (err.details?.attempts_left ?? err.details?.attempts_remaining) : undefined;
  return typeof left === 'number' ? { ...said, attemptsRemaining: left } : said;
}

/** The assignment's status and version after a refusal: every wrong PIN raises the version (C1 SM4, BD-135). */
export function latestAssignment(err: unknown): { status: AssignmentStatus; version: number } | null {
  const l = err instanceof ApiClientError ? (err.details?.latest as { status?: unknown; version?: unknown } | undefined) : undefined;
  return l && typeof l.status === 'string' && typeof l.version === 'number'
    ? { status: l.status as AssignmentStatus, version: l.version }
    : null;
}

export const DELIVERY_COPY = {
  en: {
    riderTag: '· RIDER',
    onDuty: 'ON',
    offDuty: 'OFF',
    cashOwedLabel: 'Cash Owed to Counter',
    historyBtn: 'History',
    logoutBtn: 'Logout',
    changePinBtn: 'Change PIN',
    activeBagsTitle: 'Active Delivery Bags',
    noBagsTitle: 'No active delivery bags',
    noBagsBody: 'Stay On Duty — newly dispatched bags from Counter will appear here automatically.',
    collectCashBanner: (amt: string) => `COLLECT ${amt} CASH`,
    paidOnlineBanner: 'PAID ONLINE — DO NOT COLLECT CASH',
    callCustomer: 'Call Customer',
    openMaps: 'Open Maps',
    startHandover: 'Start Handover →',
    startTripBtn: 'Start delivery',
    startedAt: 'Started at',
    resumeStep1: 'Collect Payment (Step 1) →',
    resumeStep2: 'Enter Customer PIN (Step 2) →',
    failurePending: 'Failure Requested — Awaiting Counter',
    otpLockedBadge: 'OTP LOCKED — CALL COUNTER',
    offlineQueueTitle: 'OFFLINE QUEUE',
    syncNow: 'Sync Now',
    syncing: 'Syncing…',
    queuedWaiting: 'Atomic handover saved in IndexedDB — auto-syncs on 4G.',
    needsPinFix: 'Cash recorded on server! Re-enter corrected 4-digit customer PIN:',
    saveFixedPin: 'Sync Corrected PIN',
    revokedHeader: '409 ASSIGNMENT_REVOKED — ORDER REASSIGNED',
    revokedBody: 'Counter reassigned this order. Do not leave food; report if you already collected cash.',
    reportRevokedCash: 'I Already Collected Cash — Report to Counter',
    revokedLogged: 'DISPUTED Logged — Return Bag / Cash to Counter',
    step1Header: 'Step 1: Collect Payment',
    step2Header: 'Step 2: Customer 4-Digit PIN',
    confirmCashBtn: (amt: string) => `Confirm ${amt} Cash Collected`,
    showQrBtn: 'Show Doorstep UPI QR',
    checkPayStatusBtn: 'Check Payment Status',
    switchCashBtn: 'Switch Back to Cash',
    qrAskCustomer: 'Ask Customer to Scan UPI QR',
    qrExpired: 'QR Expired — Generate New QR or Take Cash',
    pinPrompt: 'Enter 4-Digit Customer PIN',
    attemptsLeft: (n: number) => `${n} of 5 attempts left`,
    verifyPinBtn: 'Verify PIN & Complete Delivery',
    saveOfflineBtn: 'Save Handover Offline (4G Dead Zone)',
    basementWarning:
      'OFFLINE DEAD ZONE: Double-check all 4 PIN digits with the customer BEFORE leaving!',
    offlineCashConfirm: (amt: string) => `I collected ${amt} exact cash from customer`,
    reportFailureBtn: 'Report Delivery Failure',
    failureReasonLabel: 'Reason for delivery failure (max 200 chars)',
    submitFailureBtn: 'Send Failure Request to Counter',
    clearKey: 'Clear',
    historyTitle: 'Completed Deliveries',
    backToBags: 'Active Bags',
    allDates: 'All Dates',
    loadMore: 'Load More Completed Orders',
    emptyHistoryTitle: 'No completed deliveries',
    emptyHistoryBody: 'Completed orders for this date filter will appear here.',
  },
  te: {
    riderTag: '· రైడర్',
    onDuty: 'డ్యూటీలో',
    offDuty: 'ఆఫ్',
    cashOwedLabel: 'కౌంటర్‌కు ఇవ్వవలసిన నగదు',
    historyBtn: 'చరిత్ర',
    logoutBtn: 'లాగౌట్',
    changePinBtn: 'PIN మార్చండి',
    activeBagsTitle: 'ప్రస్తుత డెలివరీ బ్యాగ్స్',
    noBagsTitle: 'ప్రస్తుత డెలివరీ బ్యాగ్స్ లేవు',
    noBagsBody: 'డ్యూటీలో ఉండండి — కౌంటర్ నుండి వచ్చే కొత్త ఆర్డర్లు ఇక్కడ కనిపిస్తాయి.',
    collectCashBanner: (amt: string) => `${amt} వసూలు చేయండి (నగదు / QR)`,
    paidOnlineBanner: 'ముందే చెల్లించారు — డబ్బు తీసుకోవద్దు',
    callCustomer: 'కస్టమర్‌కు కాల్',
    openMaps: 'మ్యాప్స్ తెరవండి',
    startHandover: 'హ్యాండోవర్ ప్రారంభించండి →',
    startTripBtn: 'డెలివరీ ప్రారంభించండి',
    startedAt: 'ప్రారంభించిన సమయం',
    resumeStep1: 'డబ్బు వసూలు చేయండి (దశ 1) →',
    resumeStep2: 'కస్టమర్ PIN నమోదు చేయండి (దశ 2) →',
    failurePending: 'వైఫల్య అభ్యర్థన పంపబడింది — కౌంటర్ కోసం వేచి ఉంది',
    otpLockedBadge: 'PIN లాక్ అయింది — కౌంటర్‌కు కాల్ చేయండి',
    offlineQueueTitle: 'ఆఫ్‌లైన్ క్యూ',
    syncNow: 'ఇప్పుడే సింక్ చేయండి',
    syncing: 'సింక్ అవుతోంది…',
    queuedWaiting: 'వివరాలు ఫోన్‌లో సేవ్ చేయబడ్డాయి — 4G రాగానే ఆటోమేటిక్‌గా సింక్ అవుతుంది.',
    needsPinFix: 'నగదు నమోదైంది! సరైన 4-అంకెల కస్టమర్ పిన్ మళ్లీ నమోదు చేయండి:',
    saveFixedPin: 'సరైన PIN సింక్ చేయండి',
    revokedHeader: '409 ఆర్డర్ మార్చబడింది — రీఅసైన్ చేయబడింది',
    revokedBody: 'ఈ ఆర్డర్‌ను కౌంటర్ వేరే రైడర్‌కు ఇచ్చింది. మీరు నగదు తీసుకుంటే వెంటనే రిపోర్ట్ చేయండి.',
    reportRevokedCash: 'నేను ఇప్పటికే నగదు తీసుకున్నాను — కౌంటర్‌కు రిపోర్ట్ చేయండి',
    revokedLogged: 'DISPUTED నమోదైంది — బ్యాగ్ / నగదు కౌంటర్‌కు తిరిగి ఇవ్వండి',
    step1Header: 'దశ 1: చెల్లింపు వసూలు',
    step2Header: 'దశ 2: కస్టమర్ 4-అంకెల పిన్',
    confirmCashBtn: (amt: string) => `${amt} నగదు తీసుకున్నట్లు నిర్ధారించండి`,
    showQrBtn: 'డోర్‌స్టెప్ UPI QR చూపించండి',
    checkPayStatusBtn: 'చెల్లింపు స్థితి తనిఖీ చేయండి',
    switchCashBtn: 'నగదుకు మారండి',
    qrAskCustomer: 'కస్టమర్‌ను UPI QR స్కాన్ చేయమని అడగండి',
    qrExpired: 'QR గడువు ముగిసింది — కొత్త QR లేదా నగదు తీసుకోండి',
    pinPrompt: 'కస్టమర్ 4-అంకెల పిన్ నమోదు చేయండి',
    attemptsLeft: (n: number) => `5 లో ${n} ప్రయత్నాలు మిగిలి ఉన్నాయి`,
    verifyPinBtn: 'పిన్ నిర్ధారించి డెలివరీ పూర్తి చేయండి',
    saveOfflineBtn: 'ఆఫ్‌లైన్‌లో సేవ్ చేయండి (సిగ్నల్ లేనప్పుడు)',
    basementWarning:
      'ఆఫ్‌లైన్ మోడ్: కస్టమర్ దగ్గర నుండి వెళ్లే ముందే 4 పిన్ అంకెలను జాగ్రత్తగా సరిచూసుకోండి!',
    offlineCashConfirm: (amt: string) => `కస్టమర్ నుండి ${amt} నగదు తీసుకున్నాను`,
    reportFailureBtn: 'డెలివరీ వైఫల్యం రిపోర్ట్ చేయండి',
    failureReasonLabel: 'డెలివరీ కాలేకపోవడానికి కారణం (గరిష్టంగా 200 అక్షరాలు)',
    submitFailureBtn: 'కౌంటర్‌కు పంపండి',
    clearKey: 'క్లియర్',
    historyTitle: 'పూర్తయిన డెలివరీలు',
    backToBags: 'బ్యాగ్స్',
    allDates: 'అన్ని తేదీలు',
    loadMore: 'మరిన్ని ఆర్డర్లు లోడ్ చేయండి',
    emptyHistoryTitle: 'పూర్తయిన డెలివరీలు లేవు',
    emptyHistoryBody: 'ఈ తేదీలో పూర్తయిన డెలివరీలు ఇక్కడ కనిపిస్తాయి.',
  },
} as const satisfies Record<Locale, Record<string, unknown>>;
