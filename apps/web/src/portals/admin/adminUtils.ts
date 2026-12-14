import { ApiClientError } from '../../api/client';
import type { PrintSlipConfig } from '../../api/types';

/** The Admin views. Defined here, not in index.tsx, so AdminShell need not import index (no cycle). */
export type AdminRouteView =
  | 'dashboard'
  | 'menu'
  | 'zones'
  | 'staff'
  | 'refunds'
  | 'customers'
  | 'reports'
  | 'ratings'
  | 'health';

export function formatInr(paise: number, showDecimalsWhenExact = false): string {
  const abs = Math.abs(paise);
  const rupees = abs / 100;
  const hasPaise = abs % 100 !== 0;
  const formatted = rupees.toLocaleString('en-IN', {
    minimumFractionDigits: hasPaise || showDecimalsWhenExact ? 2 : 0,
    maximumFractionDigits: hasPaise || showDecimalsWhenExact ? 2 : 0,
  });
  return `${paise < 0 ? '-' : ''}₹${formatted}`;
}

export function formatIstTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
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
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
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

export function shiftIstDate(dateIst: string, deltaDays: number): string {
  const [y, m, d] = dateIst.split('-').map((n) => Number(n));
  if (!y || !m || !d) return todayIstDateInput();
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

export function isPendingEndpointError(err: unknown): boolean {
  return err instanceof ApiClientError && (err.status === 404 || err.status === 501);
}

export function extractAdminError(err: unknown): {
  code?: string;
  status?: number;
  retryable?: boolean;
  message: string;
} {
  if (err instanceof ApiClientError) {
    return {
      code: err.code,
      status: err.status,
      retryable: err.retryable,
      message: err.message,
    };
  }
  if (err instanceof Error) {
    return { message: err.message };
  }
  return { message: 'Unexpected Admin API error' };
}

/**
 * Mirrors contracts/settings.ts PrintSlipConfigSchema validation:
 * - Printable ASCII only (0x20..0x7E), trimmed, non-empty
 * - Bill strings cannot mention legal/payment words injected by backend
 * - KOT strings cannot leak rupee/price totals or 7+ digit phone numbers
 */
const PRINTABLE_ASCII_RE = /^[\x20-\x7E]+$/;
const BILL_FORBIDDEN_RE = /fssai|gstin|tax invoice|bill of supply|collect|prepaid/i;
const KOT_PRICE_RE = /\b(rs|inr)\b|\d[.,]\d{2}\b/i;
const KOT_PHONE_RE = /(?:\d[\s().+-]*){7,}/;

function checkAsciiLine(label: string, val: string, maxLen: number, errs: string[]) {
  const trimmed = val.trim();
  if (!trimmed) {
    errs.push(`${label} cannot be empty if included.`);
    return;
  }
  if (trimmed !== val) {
    errs.push(`${label} must not have leading or trailing spaces.`);
  }
  if (trimmed.length > maxLen) {
    errs.push(`${label} must be ${maxLen} characters or fewer.`);
  }
  if (!PRINTABLE_ASCII_RE.test(trimmed)) {
    errs.push(`${label} must use printable ASCII characters only (no emoji or Telugu on ESC/POS).`);
  }
}

export function validatePrintSlipConfig(cfg: PrintSlipConfig): string[] {
  const errs: string[] = [];
  // Both parts are optional in the API (settings.ts PrintSlipConfigSchema); an absent part has nothing to check.
  const bill = cfg.bill ?? {};
  const kot = cfg.kot ?? {};

  const optionalBillPairs: Array<[string, string | undefined, number]> = [
    ['Bill header name', bill.header_name, 48],
    ['Bill address line', bill.address_line, 96],
    ['Bill phone line', bill.phone_line, 48],
    ['Bill support URL', bill.support_url, 80],
  ];
  for (const [label, val, max] of optionalBillPairs) {
    if (val === undefined || val === '') continue;
    checkAsciiLine(label, val, max, errs);
    if (BILL_FORBIDDEN_RE.test(val)) {
      errs.push(`${label} cannot mention FSSAI, GSTIN, Tax Invoice, Bill of Supply, Collect, or Prepaid.`);
    }
  }

  const footers = bill.footer_lines ?? [];
  if (footers.length > 4) {
    errs.push('Bill footer supports at most 4 lines.');
  }
  footers.forEach((line, i) => {
    checkAsciiLine(`Bill footer line ${i + 1}`, line, 48, errs);
    if (BILL_FORBIDDEN_RE.test(line)) {
      errs.push(
        `Bill footer line ${i + 1} cannot contain legal/payment keywords (FSSAI, GSTIN, Tax Invoice, etc.).`,
      );
    }
  });

  const optionalKotPairs: Array<[string, string | undefined, number]> = [
    ['KOT title', kot.title, 30],
    ['KOT footer line', kot.footer_line, 48],
  ];
  for (const [label, val, max] of optionalKotPairs) {
    if (val === undefined || val === '') continue;
    checkAsciiLine(label, val, max, errs);
    if (KOT_PRICE_RE.test(val)) {
      errs.push(`${label} cannot contain prices or currency words (Rs / INR / decimals).`);
    }
    if (KOT_PHONE_RE.test(val)) {
      errs.push(`${label} cannot contain phone numbers (zero-PII KOT rule).`);
    }
  }

  if (kot.buzzer) {
    const { beeps, length } = kot.buzzer;
    if (!Number.isInteger(beeps) || beeps < 1 || beeps > 9) {
      errs.push('KOT buzzer beeps must be an integer between 1 and 9.');
    }
    if (!Number.isInteger(length) || length < 1 || length > 9) {
      errs.push('KOT buzzer pulse length must be an integer between 1 and 9.');
    }
  }
  if (kot.copies !== undefined) {
    if (!Number.isInteger(kot.copies) || kot.copies < 1 || kot.copies > 3) {
      errs.push('KOT copies must be an integer between 1 and 3.');
    }
  }

  return errs;
}

/**
 * Resizes and encodes an image file client-side to 600x400 WebP (matching backend WebP <= 2 MB rule)
 * so kitchen/customer menu photos stay crisp and lightweight.
 */
export async function prepareMenuWebpUpload(file: File): Promise<File> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Please choose an image file (.webp, .jpg, or .png).');
  }

  // If browser-created canvas can convert, scale-cover into 600x400 WebP.
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode selected image.'));
      el.src = objectUrl;
    });

    const targetW = 600;
    const targetH = 400;
    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      if (file.type === 'image/webp' && file.size <= 2 * 1024 * 1024) return file;
      throw new Error('Browser canvas unavailable for WebP conversion.');
    }

    const srcRatio = img.width / img.height;
    const dstRatio = targetW / targetH;
    let sx = 0;
    let sy = 0;
    let sw = img.width;
    let sh = img.height;

    if (srcRatio > dstRatio) {
      sw = Math.round(img.height * dstRatio);
      sx = Math.round((img.width - sw) / 2);
    } else if (srcRatio < dstRatio) {
      sh = Math.round(img.width / dstRatio);
      sy = Math.round((img.height - sh) / 2);
    }

    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, targetW, targetH);

    let quality = 0.82;
    let blob: Blob | null = await new Promise((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/webp', quality),
    );
    while (blob && blob.size > 1_800_000 && quality > 0.45) {
      quality -= 0.12;
      blob = await new Promise((resolve) =>
        canvas.toBlob((b) => resolve(b), 'image/webp', quality),
      );
    }

    if (!blob || blob.type !== 'image/webp') {
      if (file.type === 'image/webp' && file.size <= 2 * 1024 * 1024) return file;
      throw new Error('Could not encode image to WebP in this browser; please upload a .webp file.');
    }
    if (blob.size > 2 * 1024 * 1024) {
      throw new Error('Compressed WebP still exceeds 2 MB limit.');
    }

    const base = file.name.replace(/\.[^.]+$/, '') || 'dish';
    return new File([blob], `${base}.webp`, { type: 'image/webp' });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function shouldPreserveIdempotencyKey(err: unknown): boolean {
  if (!(err instanceof ApiClientError)) {
    return true; // Network / timeout failure: retry same logical attempt
  }
  return (
    err.retryable ||
    err.status >= 500 ||
    err.code === 'IDEMPOTENCY_IN_PROGRESS' ||
    err.code === 'GATEWAY_TIMEOUT_RETRY'
  );
}
