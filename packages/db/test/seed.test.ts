// Slice 1.12 pure parts: UUIDv5 (DX:L222 namespace), Argon2id PHC PINs (BD-30, C2:L576), the dev-only target
// guard (BD-51), and the menu fixture = PRD:L178–260 byte for byte (the content between the ```json fences).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { uuidv5, SEED_NAMESPACE, hashPin, verifyPinPhc, assertSeedTarget, SeedTargetError, DEV_PIN } from '../src/seed.js';

describe('uuidv5', () => {
  it('matches the RFC 4122 test vector (DNS namespace, www.example.com)', () => {
    expect(uuidv5('www.example.com', '6ba7b810-9dad-11d1-80b4-00c04fd430c8')).toBe('2ed6657d-e927-568b-95e1-2665a8aea6a2');
  });
  it('is deterministic, version 5, RFC variant, and uses the DX namespace', () => {
    expect(SEED_NAMESPACE).toBe('b9a7f310-7c4d-5e1a-9a11-000000000001');
    const a = uuidv5('zone:nalgonda-town-core');
    expect(a).toBe(uuidv5('zone:nalgonda-town-core'));
    expect(a).not.toBe(uuidv5('zone:other'));
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe('PIN hashing (BD-30)', () => {
  it('produces an argon2id PHC string with the C2 parameters and a random salt', () => {
    const a = hashPin(DEV_PIN);
    const b = hashPin(DEV_PIN);
    expect(a).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/);
    expect(a).not.toBe(b);
    expect(DEV_PIN).toBe('123456'); // DX:L223
  });
  it('verifies the right PIN only, and rejects malformed PHC strings', () => {
    const h = hashPin('123456');
    expect(verifyPinPhc('123456', h)).toBe(true);
    expect(verifyPinPhc('123457', h)).toBe(false);
    expect(verifyPinPhc('123456', h.replace('m=19456', 'm=8'))).toBe(false); // parameters are part of the hash
    expect(verifyPinPhc('123456', 'x')).toBe(false);
    expect(verifyPinPhc('123456', h.replace('argon2id', 'argon2i'))).toBe(false);
  });
});

describe('dev-only target guard (BD-51)', () => {
  const url = (host: string) => `postgres://app_migrator:pw@${host}:5433/nagaraju_bvr`;
  it.each([['127.0.0.1'], ['localhost'], ['[::1]']])('allows loopback %s outside production', (host) => {
    expect(() => assertSeedTarget(url(host), {})).not.toThrow();
  });
  it.each([['db.example.com'], ['10.0.0.5'], ['127.0.0.1.evil.com']])('refuses non-loopback host %s', (host) => {
    expect(() => assertSeedTarget(url(host), {})).toThrow(SeedTargetError);
  });
  it('refuses NODE_ENV=production even on loopback, and a malformed URL', () => {
    expect(() => assertSeedTarget(url('127.0.0.1'), { NODE_ENV: 'production' })).toThrow(SeedTargetError);
    expect(() => assertSeedTarget('not a url', {})).toThrow(SeedTargetError);
  });
});

describe('menu fixture = PRD template', () => {
  it('equals PRD:L178–260 exactly (the content between the ```json fences)', () => {
    const prd = readFileSync(new URL('../../../docs/01_PRD.md', import.meta.url), 'utf8').split('\n');
    expect(prd[176]).toBe('```json'); // L177
    expect(prd[260]).toBe('```'); // L261
    const fixture = readFileSync(new URL('../seed/menu_import_template.json', import.meta.url), 'utf8');
    expect(fixture).toBe(`${prd.slice(177, 260).join('\n')}\n`);
  });
});
