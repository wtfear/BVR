// Gateway ports for the api (Slice 2.4): the menu/settings cache is bounded (32 MB, C2 §4) and a failed job send
// never fails the request: the outbox reconciliation sweep re-enqueues it (C2:L291-L293).
import { describe, it, expect } from 'vitest';
import { CacheStore, CACHE_MAX_BYTES } from '../src/cache/store.js';
import { buildPorts } from '../src/ports.js';

describe('CacheStore', () => {
  it('is bounded to 32 MB and evicts the least recently used entry', () => {
    expect(CACHE_MAX_BYTES).toBe(32 * 1024 * 1024);
    const c = new CacheStore();
    const mb = 'x'.repeat(1024 * 1024);
    for (let i = 0; i < 40; i++) c.set(`k${i}`, { v: mb });
    expect(c.sizeBytes()).toBeLessThanOrEqual(CACHE_MAX_BYTES);
    expect(c.get('k0')).toBeUndefined();
    expect(c.get('k39')).toEqual({ v: mb });
  });

  it('refuses a single value larger than the whole cache instead of flushing everything', () => {
    const c = new CacheStore();
    c.set('small', { a: 1 });
    c.set('huge', 'x'.repeat(CACHE_MAX_BYTES + 1));
    expect(c.get('huge')).toBeUndefined();
    expect(c.get('small')).toEqual({ a: 1 });
  });

  it('del removes a key (the gateway invalidates after commit)', () => {
    const c = new CacheStore();
    c.set('menu:v1', [1]);
    c.del('menu:v1');
    expect(c.get('menu:v1')).toBeUndefined();
    c.del('never-there');
  });

  it('returns a copy: a caller mutating its result cannot change the cache', () => {
    const c = new CacheStore();
    c.set('s', { a: [1] });
    (c.get('s') as { a: number[] }).a.push(2);
    expect(c.get('s')).toEqual({ a: [1] });
  });
});

describe('buildPorts', () => {
  it('a failing job send resolves (logged), a working one passes its value through', async () => {
    const warned: unknown[] = [];
    const log = { warn: (o: unknown) => { warned.push(o); } };
    const bad = buildPorts({ cache: new CacheStore(), log, jobs: { send: async () => { throw new Error('pool exhausted'); } } });
    await expect(bad.jobs.send('wa-dispatch', { id: 'x' })).resolves.toBeUndefined();
    expect(warned).toEqual([{ queue: 'wa-dispatch', err: 'Error' }]);
    const good = buildPorts({ cache: new CacheStore(), log, jobs: { send: async () => 'job-1' } });
    await expect(good.jobs.send('wa-dispatch', {})).resolves.toBe('job-1');
  });

  it('without a job queue (tests, dev) sends are dropped; without realtime, events are dropped', async () => {
    const p = buildPorts({ cache: new CacheStore(), log: { warn: () => {} } });
    await expect(p.jobs.send('x', {})).resolves.toBeUndefined();
    expect(() => p.rt.emitEvents([])).not.toThrow();
    expect(() => p.rt.pushPrintJob('j')).not.toThrow();
  });
});
