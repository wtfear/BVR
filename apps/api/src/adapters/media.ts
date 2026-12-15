// Menu photo storage (Slice 2.14a, BD-56): one thin port. The route validates the bytes and builds the key.
// Slice 4.6 (BD-99 g, BD-102, BD-113): production stores photos on Cloudinary (CloudinaryMedia), not R2.
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { MenuImageKeySchema } from '@bvr/contracts';
import { ApiError } from '../plugins/errorHandler.js';

export interface ImageStoragePort {
  put(key: string, bytes: Buffer, contentType: string): Promise<void>;
  publicUrl(key: string): string;
}

/** Development: files in a git-ignored directory, served by this server under MEDIA_PUBLIC_BASE_URL. */
export class LocalMedia implements ImageStoragePort {
  constructor(private readonly dir: string, private readonly baseUrl: string) {}
  private file(key: string): string { return path.join(this.dir, ...MenuImageKeySchema.parse(key).split('/')); } // the key rule leaves no way out of the directory
  async put(key: string, bytes: Buffer): Promise<void> {
    const to = this.file(key), tmp = `${to}.${randomUUID()}.tmp`;
    await mkdir(path.dirname(to), { recursive: true });
    try { await writeFile(tmp, bytes); await rename(tmp, to); } catch (e) { await rm(tmp, { force: true }); throw e; } // a reader never sees half a photo
  }
  publicUrl(key: string): string { return `${this.baseUrl.replace(/\/$/, '')}/${key}`; }
  async read(key: string): Promise<Buffer | null> {
    if (!MenuImageKeySchema.safeParse(key).success) return null;
    return readFile(this.file(key)).catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return null; throw e; });
  }
}

/** Production without Cloudinary configured: an upload is refused, not lost on a disk nobody serves. */
export class NoMedia implements ImageStoragePort {
  constructor(private readonly baseUrl: string) {}
  async put(): Promise<void> { throw new ApiError('SERVICE_UNAVAILABLE'); }
  publicUrl(key: string): string { return `${this.baseUrl.replace(/\/$/, '')}/${key}`; }
}

const CHUNKS = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ANIM', 'ANMF', 'ICCP', 'EXIF', 'XMP ']);
/** RT-18b: RIFF/WEBP magic, and the chunks fill the file exactly, so nothing can ride behind the image. */
export function isWebp(b: Buffer): boolean {
  if (b.length < 20 || b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WEBP' || b.readUInt32LE(4) !== b.length - 8) return false;
  let image = false, at = 12;
  while (at + 8 <= b.length) {
    const id = b.toString('latin1', at, at + 4), size = b.readUInt32LE(at + 4);
    if (!CHUNKS.has(id)) return false;
    if (id === 'VP8 ' || id === 'VP8L' || id === 'ANMF') image ||= size > 0;
    at += 8 + size + (size % 2);
  }
  return image && at === b.length;
}

// ---- Cloudinary (Slice 4.6) ----
// Signing rule, read 2026-12-15 from https://cloudinary.com/documentation/authentication_signatures : every sent
// parameter except file, cloud_name, resource_type and api_key is signed as `name=value` pairs sorted by name and
// joined with `&`, then the API secret is appended with no separator; SHA-1 (the documented default), hex. A
// signature is valid for one hour from `timestamp` (Unix seconds). Upload parameters:
// https://cloudinary.com/documentation/image_upload_api_reference_upload (same date).
const UNSIGNED = new Set(['file', 'cloud_name', 'resource_type', 'api_key', 'signature']);
export function cloudinarySignature(params: Record<string, string>, apiSecret: string): string {
  const signed = Object.keys(params).filter((k) => !UNSIGNED.has(k)).sort().map((k) => `${k}=${params[k]}`).join('&');
  return createHash('sha1').update(signed + apiSecret).digest('hex');
}

/** Widest photo the menu ever shows; `c_limit` never enlarges a smaller one (BD-113). */
export const CLOUDINARY_WIDTH_CAP = 800;
const CLOUDINARY_MENU_PREFIX = 'bangaruvakili/menu/';
/** An upload of up to 2 MB from Mumbai; longer than the 5 s of the payment adapters, short of the Admin's patience. */
const CLOUDINARY_TIMEOUT_MS = 20_000;

export interface CloudinaryCredentials { cloudName: string; apiKey: string; apiSecret: string }
export interface CloudinaryDeps { fetch?: typeof fetch; now?: () => number; timeoutMs?: number }

/**
 * BD-102: the BD-53 key `menu/<slug>.<ext>` is stored at public id `bangaruvakili/menu/<slug>` (`overwrite` +
 * `invalidate`, so a replacement replaces the photo and the CDN drops the old one). The secret only signs: it is never
 * sent, and nothing here logs. Every failure is a clean 503, never Cloudinary's text.
 */
export class CloudinaryMedia implements ImageStoragePort {
  private readonly fetch: typeof fetch;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  constructor(private readonly c: CloudinaryCredentials, deps: CloudinaryDeps = {}) {
    this.fetch = deps.fetch ?? globalThis.fetch;
    this.now = deps.now ?? Date.now;
    this.timeoutMs = deps.timeoutMs ?? CLOUDINARY_TIMEOUT_MS;
  }

  private static publicId(key: string): string {
    const k = MenuImageKeySchema.parse(key); // throws on anything but menu/<slug>.<webp|jpg|png>
    return CLOUDINARY_MENU_PREFIX + k.slice('menu/'.length, k.lastIndexOf('.'));
  }

  async put(key: string, bytes: Buffer, contentType: string): Promise<void> {
    const public_id = CloudinaryMedia.publicId(key);
    // Route #63 already checked this (RT-18b); checked again so nothing else can upload through this port.
    if (contentType !== 'image/webp' || !key.endsWith('.webp') || !isWebp(bytes)) throw new ApiError('UNSUPPORTED_MEDIA_TYPE');
    const params: Record<string, string> = { public_id, overwrite: 'true', invalidate: 'true', timestamp: String(Math.floor(this.now() / 1000)) };
    const form = new FormData();
    for (const [k, v] of Object.entries(params)) form.append(k, v);
    form.append('api_key', this.c.apiKey);
    form.append('signature', cloudinarySignature(params, this.c.apiSecret));
    form.append('file', new Blob([new Uint8Array(bytes)], { type: contentType }), key.slice('menu/'.length));
    let stored: unknown;
    try {
      const res = await this.fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(this.c.cloudName)}/image/upload`, {
        method: 'POST', body: form, signal: AbortSignal.timeout(this.timeoutMs),
      });
      const json: unknown = await res.json().catch(() => null);
      if (!res.ok) throw new Error('refused');
      stored = typeof json === 'object' && json !== null ? (json as Record<string, unknown>).public_id : null;
    } catch {
      throw new ApiError('SERVICE_UNAVAILABLE'); // timeout, network, 4xx/5xx/420: retryable by the Admin; no upstream text
    }
    if (stored !== public_id) throw new ApiError('SERVICE_UNAVAILABLE');
  }

  publicUrl(key: string): string {
    return `https://res.cloudinary.com/${encodeURIComponent(this.c.cloudName)}/image/upload/f_auto,q_auto,c_limit,w_${CLOUDINARY_WIDTH_CAP}/${CloudinaryMedia.publicId(key)}`;
  }
}
