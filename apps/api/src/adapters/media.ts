// Menu photo storage (Slice 2.14a, BD-56): one thin port, so Slice 4 only swaps in R2. The route validates the bytes
// and builds the key; the adapter stores what it is given.
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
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

/** Production until R2 lands (Slice 4): an upload is refused, not lost on a disk nobody serves. */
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
