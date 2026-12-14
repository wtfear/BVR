// In-process cache for read-mostly data (menu, store settings, zones). Bounded at 32 MB of serialized JSON so a
// growing menu or a bug can never take the 2 GB host down; least recently used entries go first. Values are
// stored as JSON text: a caller mutating what it got back can never change the cache. The gateway invalidates
// keys strictly after commit (C2:L287).
import { LRUCache } from 'lru-cache';
import type { CacheInvalidator } from '@bvr/fsm';

export const CACHE_MAX_BYTES = 32 * 1024 * 1024;

export class CacheStore implements CacheInvalidator {
  private readonly lru = new LRUCache<string, string>({
    maxSize: CACHE_MAX_BYTES,
    sizeCalculation: (v, k) => Math.max(1, Buffer.byteLength(v) + Buffer.byteLength(k)),
  });

  get(key: string): unknown {
    const s = this.lru.get(key);
    return s === undefined ? undefined : (JSON.parse(s) as unknown);
  }

  /** A value bigger than the whole cache is not stored (rather than flushing everything else). */
  set(key: string, value: unknown): void {
    const s = JSON.stringify(value);
    if (s === undefined || Buffer.byteLength(s) + Buffer.byteLength(key) > CACHE_MAX_BYTES) return;
    this.lru.set(key, s);
  }

  del(key: string): void {
    this.lru.delete(key);
  }

  /** Entries held now (#77 `lru_keys`). */
  keys(): number {
    return this.lru.size;
  }

  sizeBytes(): number {
    return this.lru.calculatedSize;
  }
}
