import { PlainMessage } from '../../api/friendlyError';
import type { PrintSlipConfig } from '../../api/types';

/** The Admin views. Defined here, not in index.tsx, so AdminShell need not import index (no cycle). */
export type AdminRouteView =
  | 'dashboard'
  | 'menu'
  | 'offers'
  | 'zones'
  | 'staff'
  | 'refunds'
  | 'customers'
  | 'reports'
  | 'ratings'
  | 'health';

export function shiftIstDate(dateIst: string, deltaDays: number): string {
  const [y, m, d] = dateIst.split('-').map((n) => Number(n));
  if (!y || !m || !d) return dateIst;
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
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
    errs.push(`${label} is empty.`);
    return;
  }
  if (trimmed !== val) {
    errs.push(`${label}: remove the space at the start or end.`);
  }
  if (trimmed.length > maxLen) {
    errs.push(`${label} is too long. ${maxLen} letters is the most.`);
  }
  if (!PRINTABLE_ASCII_RE.test(trimmed)) {
    errs.push(`${label}: use English letters and numbers only. The printer cannot print Telugu or emoji.`);
  }
}

export function validatePrintSlipConfig(cfg: PrintSlipConfig): string[] {
  const errs: string[] = [];
  // Both parts are optional in the API (settings.ts PrintSlipConfigSchema); an absent part has nothing to check.
  const bill = cfg.bill ?? {};
  const kot = cfg.kot ?? {};

  const optionalBillPairs: Array<[string, string | undefined, number]> = [
    ['Name at the top of the bill', bill.header_name, 48],
    ['Address line on the bill', bill.address_line, 96],
    ['Phone line on the bill', bill.phone_line, 48],
    ['Website on the bill', bill.support_url, 80],
  ];
  for (const [label, val, max] of optionalBillPairs) {
    if (val === undefined || val === '') continue;
    checkAsciiLine(label, val, max, errs);
    if (BILL_FORBIDDEN_RE.test(val)) {
      errs.push(`${label}: leave out FSSAI, GSTIN, tax invoice, collect and prepaid. The bill prints those itself.`);
    }
  }

  const footers = bill.footer_lines ?? [];
  if (footers.length > 4) {
    errs.push('The bottom of the bill can have 4 lines at most.');
  }
  footers.forEach((line, i) => {
    checkAsciiLine(`Bottom line ${i + 1} of the bill`, line, 48, errs);
    if (BILL_FORBIDDEN_RE.test(line)) {
      errs.push(
        `Bottom line ${i + 1} of the bill: leave out FSSAI, GSTIN, tax invoice, collect and prepaid. The bill prints those itself.`,
      );
    }
  });

  const optionalKotPairs: Array<[string, string | undefined, number]> = [
    ['Title of the kitchen slip', kot.title, 30],
    ['Bottom line of the kitchen slip', kot.footer_line, 48],
  ];
  for (const [label, val, max] of optionalKotPairs) {
    if (val === undefined || val === '') continue;
    checkAsciiLine(label, val, max, errs);
    if (KOT_PRICE_RE.test(val)) {
      errs.push(`${label}: leave out prices.`);
    }
    if (KOT_PHONE_RE.test(val)) {
      errs.push(`${label}: leave out phone numbers.`);
    }
  }

  if (kot.buzzer) {
    const { beeps, length } = kot.buzzer;
    if (!Number.isInteger(beeps) || beeps < 1 || beeps > 9) {
      errs.push('Beeps: choose a whole number from 1 to 9.');
    }
    if (!Number.isInteger(length) || length < 1 || length > 9) {
      errs.push('Beep length: choose a whole number from 1 to 9.');
    }
  }
  // BD-142: the bill's copies and the WhatsApp channel link printed as a QR code (settings.ts BillConfig)
  if (bill.copies !== undefined && (!Number.isInteger(bill.copies) || bill.copies < 1 || bill.copies > 3)) {
    errs.push('Bill copies: choose 1, 2 or 3.');
  }
  if (bill.qr_url !== undefined && (bill.qr_url.length > 120 || !/^https:\/\/(www\.)?whatsapp\.com\/channel\/[A-Za-z0-9]+$/.test(bill.qr_url))) {
    errs.push('WhatsApp channel link: paste the link of your channel, starting https://whatsapp.com/channel/');
  }
  if (kot.copies !== undefined) {
    if (!Number.isInteger(kot.copies) || kot.copies < 1 || kot.copies > 3) {
      errs.push('Copies: choose 1, 2 or 3.');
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
    throw new PlainMessage('Please choose a photo (JPG, PNG or WebP).');
  }

  // If browser-created canvas can convert, scale-cover into 600x400 WebP.
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new PlainMessage('This photo could not be opened. Please choose another one.'));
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
      throw new PlainMessage('This browser could not prepare the photo. Please use Chrome or Edge.');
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
      throw new PlainMessage('This browser could not prepare the photo. Please use Chrome or Edge.');
    }
    if (blob.size > 2 * 1024 * 1024) {
      throw new PlainMessage('This photo is too big. Please choose a smaller one.');
    }

    const base = file.name.replace(/\.[^.]+$/, '') || 'dish';
    return new File([blob], `${base}.webp`, { type: 'image/webp' });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
