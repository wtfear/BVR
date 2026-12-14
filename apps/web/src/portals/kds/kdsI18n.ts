import { ApiClientError } from '../../api/client';
import type { Locale } from '../../i18n/I18nProvider';

export function formatIstClock(nowMs: number): string {
  try {
    const time = new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(nowMs));
    return `${time} IST`;
  } catch {
    return 'IST';
  }
}

export function elapsedSecondsSince(iso: string, nowMs: number): number {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return 0;
  return Math.max(0, Math.floor((nowMs - ms) / 1000));
}

export function formatMmSs(totalSec: number): string {
  const clamped = Math.max(0, Math.floor(totalSec));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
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

export function isTransientKdsError(err: unknown): boolean {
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

export function extractKdsError(err: unknown, locale: Locale): { code?: string; message: string } {
  if (err instanceof ApiClientError) {
    if (locale === 'te' && err.code === 'VERSION_CONFLICT') {
      return {
        code: err.code,
        message: 'ఈ ఆర్డర్ స్థితి ఇప్పుడే మారింది. తాజా వివరాలను లోడ్ చేస్తున్నాము.',
      };
    }
    return { code: err.code, message: err.message };
  }
  if (err instanceof Error) {
    return { message: err.message };
  }
  return {
    message: locale === 'te' ? 'అనుకోని లోపం జరిగింది.' : 'Unexpected kitchen display error.',
  };
}

export const KDS_COPY = {
  en: {
    kdsTitle: '· KITCHEN KDS',
    phase2Badge: 'Phase-2 Activation Mode',
    armAudioPrompt: 'TAP TO ARM KITCHEN AUDIO ALERTS (New Orders & Cancel Sirens)',
    audioArmedActive: 'KITCHEN AUDIO ARMED — Chimes & Cancel Sirens Active (Tap to Mute)',
    tapScreenToArm: 'TAP SCREEN TO ARM KITCHEN AUDIO',
    tapScreenToArmHint: 'Audio was paused by the device. New-order chimes and cancel sirens are off until you tap.',
    itemAvailabilityBtn: 'Quick OOS Menu',
    logoutBtn: 'Logout',
    activeTab: 'Active Queue',
    allPackedTab: 'All + Packed',
    emptyTitle: 'No active kitchen tickets',
    emptyBody: 'New orders from Counter will appear automatically with live chimes.',
    statusNew: 'KOT_SENT · NEW ORDER',
    statusAccepted: 'KOT_ACCEPTED · QUEUED',
    statusPreparing: 'KOT_PREPARING · ON STOVE',
    statusPacked: 'KOT_PACKED · READY AT PASS',
    statusRejectReq: 'REJECT REQUESTED · COUNTER CHECKING',
    emergencyBadge: 'KITCHEN EMERGENCY FLAGGED',
    cookingNoteLabel: 'Cooking Note',
    noteWithheldLabel: 'Cooking note withheld (Zero-PII kitchen privacy guard)',
    acceptBtn: 'ACCEPT',
    requestRejectBtn: 'REQUEST REJECT',
    startCookingBtn: 'START COOKING',
    markPackedBtn: 'MARK PACKED (5s)',
    flagEmergencyBtn: 'Flag Emergency',
    emergencyFlaggedBtn: 'Emergency Flagged',
    packingIn: (s: number) => `PACKING IN ${s}s...`,
    undoBtn: 'UNDO',
    confirmNowBtn: 'CONFIRM NOW',
    packedDoneLabel: 'PACKED — AWAITING RIDER DISPATCH',
    cancelHeadline: 'ORDER CANCELLED — STOP COOKING!',
    cancelHeadlineTe: 'ఆర్డర్ రద్దు చేయబడింది — వంట ఆపండి!',
    cancelReasonPrefix: 'Counter Cancelled Order — Stop cooking immediately',
    ackCancelBtn: 'ACKNOWLEDGE & STOP COOKING / వంట ఆపండి · సరే',
    ackingBtn: 'ACKNOWLEDGING…',
    rejectModalTitle: 'Request Item / Order Reject',
    rejectModalDesc: 'Select or enter reason for Counter verification (strict zero-PII ticket).',
    emergencyModalTitle: 'Flag Kitchen Emergency',
    emergencyModalDesc: 'Alerts Counter ST-13 immediately about stove/prep delay.',
    oosDrawerTitle: 'Kitchen Quick Out-of-Stock (OOS)',
    oosDrawerSubtitle: 'Instantly disables sold-out dishes & variants across menu',
  },
  te: {
    kdsTitle: '· కిచెన్ KDS',
    phase2Badge: 'ఫేజ్-2 KDS మోడ్',
    armAudioPrompt: 'కిచెన్ ఆడియో అలర్ట్‌లను ప్రారంభించడానికి ఇక్కడ నొక్కండి (కొత్త ఆర్డర్ & రద్దు శబ్దాలు)',
    audioArmedActive: 'కిచెన్ ఆడియో సిద్ధంగా ఉంది — అలర్ట్ శబ్దాలు యాక్టివ్ (మ్యూట్ చేయడానికి నొక్కండి)',
    tapScreenToArm: 'కిచెన్ ఆడియో కోసం స్క్రీన్‌ను నొక్కండి (TAP SCREEN TO ARM KITCHEN AUDIO)',
    tapScreenToArmHint: 'పరికరం ఆడియోను ఆపింది. మీరు నొక్కే వరకు కొత్త ఆర్డర్ మరియు రద్దు శబ్దాలు వినిపించవు.',
    itemAvailabilityBtn: 'అయిపోయిన ఐటెమ్స్ (OOS)',
    logoutBtn: 'లాగౌట్',
    activeTab: 'ప్రస్తుత ఆర్డర్లు',
    allPackedTab: 'అన్నీ + ప్యాక్ అయినవి',
    emptyTitle: 'కిచెన్ ఆర్డర్లు లేవు',
    emptyBody: 'కౌంటర్ నుండి వచ్చే కొత్త ఆర్డర్లు శబ్దంతో ఇక్కడ కనిపిస్తాయి.',
    statusNew: 'కొత్త ఆర్డర్ · అంగీకరించండి',
    statusAccepted: 'అంగీకరించబడింది · వరుసలో ఉంది',
    statusPreparing: 'వండబడుతోంది',
    statusPacked: 'ప్యాక్ అయింది · కౌంటర్ కోసం సిద్ధం',
    statusRejectReq: 'తిరస్కరణ అభ్యర్థన · కౌంటర్ పరిశీలిస్తోంది',
    emergencyBadge: 'కిచెన్ అత్యవసర సమస్య గుర్తించబడింది',
    cookingNoteLabel: 'వంట సూచన',
    noteWithheldLabel: 'గోప్యత కారణంగా నోట్ దాచబడింది',
    acceptBtn: 'అంగీకరించండి (ACCEPT)',
    requestRejectBtn: 'తిరస్కరించు (REJECT)',
    startCookingBtn: 'వండటం ప్రారంభించండి',
    markPackedBtn: 'ప్యాక్ అయింది (5సె)',
    flagEmergencyBtn: 'సమస్య తెలుపు',
    emergencyFlaggedBtn: 'సమస్య పంపబడింది',
    packingIn: (s: number) => `${s}సె లో ప్యాక్ అవుతుంది...`,
    undoBtn: 'వద్దు (UNDO)',
    confirmNowBtn: 'ఇప్పుడే నిర్ధారించు',
    packedDoneLabel: 'ప్యాక్ అయింది — రైడర్ కోసం సిద్ధంగా ఉంది',
    cancelHeadline: 'ORDER CANCELLED — STOP COOKING!',
    cancelHeadlineTe: 'ఆర్డర్ రద్దు చేయబడింది — వంట ఆపండి!',
    cancelReasonPrefix: 'కౌంటర్ ఆర్డర్ రద్దు చేసింది — వెంటనే వండటం ఆపండి',
    ackCancelBtn: 'వంట ఆపండి · సరే (ACKNOWLEDGE)',
    ackingBtn: 'నమోదు అవుతోంది…',
    rejectModalTitle: 'ఆర్డర్ తిరస్కరణ అభ్యర్థన',
    rejectModalDesc: 'కౌంటర్ పరిశీలన కోసం కారణాన్ని ఎంచుకోండి లేదా రాయండి.',
    emergencyModalTitle: 'కిచెన్ అత్యవసర అలర్ట్',
    emergencyModalDesc: 'ఆలస్యం లేదా పొయ్యి సమస్య గురించి కౌంటర్‌కు వెంటనే తెలుపుతుంది.',
    oosDrawerTitle: 'అయిపోయిన వంటకాలు (Quick OOS)',
    oosDrawerSubtitle: 'వంటగదిలో అయిపోయిన వంటకాలను వెంటనే ఆపండి',
  },
} as const satisfies Record<Locale, Record<string, unknown>>;
