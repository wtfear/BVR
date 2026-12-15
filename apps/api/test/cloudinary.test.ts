// Slice 4.6 CloudinaryMedia (BD-99 g, BD-101, BD-102, BD-113; route #63 rules BD-53 + RT-18b). Every call goes to a
// stubbed fetch: no test talks to Cloudinary.
// Signing rule read 2026-12-15 from https://cloudinary.com/documentation/authentication_signatures : every sent
// parameter except file, cloud_name, resource_type and api_key is signed, as `name=value` pairs sorted by name and
// joined with `&`, the API secret appended with no separator, SHA-1 hex. Its two worked examples are the vectors below.
// Upload endpoint and parameters: https://cloudinary.com/documentation/image_upload_api_reference_upload (same date).
import { describe, it, expect } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { CloudinaryMedia, NoMedia, cloudinarySignature, CLOUDINARY_WIDTH_CAP } from '../src/adapters/media.js';
import { buildAdapters } from '../src/adapters/index.js';
import { ConfigError, loadConfig } from '../src/config.js';
import { devConfig, devEnv } from './support/app.js';

const SECRET = `sec_${randomBytes(12).toString('hex')}`;
const NOW = 1_765_800_000_123; // ms; the request carries whole seconds

function webp(): Buffer {
  const data = Buffer.from([0x2f, 0, 0, 0, 0, 0x07, 0x10, 0x11]);
  const chunk = Buffer.concat([Buffer.from('VP8L', 'latin1'), Buffer.alloc(4), data]); chunk.writeUInt32LE(data.length, 4);
  const head = Buffer.alloc(12); head.write('RIFF', 0, 'latin1'); head.writeUInt32LE(chunk.length + 4, 4); head.write('WEBP', 8, 'latin1');
  return Buffer.concat([head, chunk]);
}

interface Call { url: string; method: string; fields: Map<string, FormDataEntryValue> }
function stub(reply: (c: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetch = (async (url: string | URL, init?: RequestInit) => {
    const body = init?.body;
    const fields = new Map<string, FormDataEntryValue>();
    if (body instanceof FormData) for (const [k, v] of body.entries()) { expect(fields.has(k), `field ${k} sent once`).toBe(false); fields.set(k, v); }
    const c = { url: String(url), method: init?.method ?? 'GET', fields };
    calls.push(c);
    return reply(c);
  }) as typeof globalThis.fetch;
  return { calls, fetch };
}
const ok = (c: Call) => Response.json({ public_id: c.fields.get('public_id'), version: 1765800000, format: 'webp' });
const media = (f: typeof fetch) => new CloudinaryMedia({ cloudName: 'bvr-cloud', apiKey: '123456789012345', apiSecret: SECRET }, { fetch: f, now: () => NOW });

describe('cloudinarySignature (documented rule, read 2026-12-15)', () => {
  it('matches both worked examples in Cloudinary\'s authentication_signatures page', () => {
    expect(cloudinarySignature({ timestamp: '1315060510' }, 'abcd')).toBe('a21ad0f63beb4de2e5575204b79ab90bffb02c10');
    expect(cloudinarySignature({ timestamp: '1315060510', public_id: 'sample_image', eager: 'w_400,h_300,c_pad|w_260,h_200,c_crop' }, 'abcd'))
      .toBe('bfd09f95f331f558cbd1320e67aa8d488770583e');
  });

  it('leaves file, cloud_name, resource_type, api_key and signature out of the signed string', () => {
    const base = cloudinarySignature({ timestamp: '1315060510', public_id: 'p' }, 'abcd');
    expect(cloudinarySignature({ timestamp: '1315060510', public_id: 'p', api_key: 'k', cloud_name: 'c', resource_type: 'image', file: 'f', signature: 's' }, 'abcd')).toBe(base);
  });
});

describe('CloudinaryMedia.put (BD-102: overwrite + invalidate at bangaruvakili/menu/<slug>)', () => {
  it('sends exactly the signed form fields to the image upload endpoint, with the bytes as the file', async () => {
    const s = stub(ok);
    const bytes = webp();
    await media(s.fetch).put('menu/bry-chk-dum.webp', bytes, 'image/webp');
    expect(s.calls).toHaveLength(1);
    const c = s.calls[0]!;
    expect(c.method).toBe('POST');
    expect(c.url).toBe('https://api.cloudinary.com/v1_1/bvr-cloud/image/upload');
    expect([...c.fields.keys()].sort()).toEqual(['api_key', 'file', 'invalidate', 'overwrite', 'public_id', 'signature', 'timestamp']);
    const text = (k: string) => c.fields.get(k) as string;
    expect(text('public_id')).toBe('bangaruvakili/menu/bry-chk-dum');
    expect(text('overwrite')).toBe('true');
    expect(text('invalidate')).toBe('true');
    expect(text('timestamp')).toBe('1765800000');
    expect(text('api_key')).toBe('123456789012345');
    const signed = `invalidate=true&overwrite=true&public_id=bangaruvakili/menu/bry-chk-dum&timestamp=1765800000${SECRET}`;
    expect(text('signature')).toBe(createHash('sha1').update(signed).digest('hex'));
    const file = c.fields.get('file') as File;
    expect(file.type).toBe('image/webp');
    expect(Buffer.from(await file.arrayBuffer()).equals(bytes)).toBe(true);
  });

  it('never puts the API secret in the URL or any field', async () => {
    const s = stub(ok);
    await media(s.fetch).put('menu/x1.webp', webp(), 'image/webp');
    const c = s.calls[0]!;
    expect(c.url).not.toContain(SECRET);
    for (const [k, v] of c.fields) if (typeof v === 'string') expect(v, k).not.toContain(SECRET);
  });

  it('refuses a bad key, a non-WebP body or another content type before any network call (BD-53, RT-18b)', async () => {
    const s = stub(ok);
    const m = media(s.fetch);
    for (const key of ['../a.webp', 'menu/A.webp', 'menu/a', 'menu/../a.webp', 'other/a.webp']) await expect(m.put(key, webp(), 'image/webp'), key).rejects.toThrow();
    await expect(m.put('menu/a.webp', Buffer.from('<svg/>'), 'image/webp')).rejects.toMatchObject({ code: 'UNSUPPORTED_MEDIA_TYPE' });
    await expect(m.put('menu/a.webp', webp(), 'image/png')).rejects.toMatchObject({ code: 'UNSUPPORTED_MEDIA_TYPE' });
    expect(s.calls).toHaveLength(0);
  });

  it.each([
    ['401 bad credentials', () => Response.json({ error: { message: `Invalid Signature ${SECRET}` } }, { status: 401 })],
    ['400 refused', () => Response.json({ error: { message: 'bad' } }, { status: 400 })],
    ['420 rate limited', () => new Response('', { status: 420 })],
    ['500', () => new Response('oops', { status: 500 })],
    ['200 for another public id', () => Response.json({ public_id: 'bangaruvakili/menu/other' })],
    ['200 that is not JSON', () => new Response('<html>')],
    ['network error', () => { throw new TypeError('fetch failed'); }],
  ])('%s → a clean 503 SERVICE_UNAVAILABLE that carries no secret', async (_n, reply) => {
    const err = await media(stub(reply).fetch).put('menu/a.webp', webp(), 'image/webp').catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(`${(err as Error).message} ${JSON.stringify(err)}`).not.toContain(SECRET);
  });

  it('gives up after its time budget instead of holding the Admin request open', async () => {
    const hang = (async (_u: string | URL, init?: RequestInit) => new Promise<Response>((_r, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason as Error));
    })) as typeof fetch;
    const m = new CloudinaryMedia({ cloudName: 'bvr-cloud', apiKey: '1', apiSecret: SECRET }, { fetch: hang, timeoutMs: 30 });
    await expect(m.put('menu/a.webp', webp(), 'image/webp')).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
  });
});

describe('CloudinaryMedia.publicUrl (BD-102: one rule for normalized and uploaded photos)', () => {
  it('menu/<slug>.<ext> → f_auto,q_auto,c_limit,w_<cap> delivery URL of bangaruvakili/menu/<slug>, extension dropped', () => {
    const m = media(stub(ok).fetch);
    expect(CLOUDINARY_WIDTH_CAP).toBe(800);
    expect(m.publicUrl('menu/bry-chk-dum.webp')).toBe('https://res.cloudinary.com/bvr-cloud/image/upload/f_auto,q_auto,c_limit,w_800/bangaruvakili/menu/bry-chk-dum');
    expect(m.publicUrl('menu/vsp-tomato-soup.jpg')).toBe('https://res.cloudinary.com/bvr-cloud/image/upload/f_auto,q_auto,c_limit,w_800/bangaruvakili/menu/vsp-tomato-soup');
    expect(() => m.publicUrl('menu/../x.jpg')).toThrow();
  });
});

describe('config and adapter selection', () => {
  const cld = { CLOUDINARY_CLOUD_NAME: 'bvr-cloud', CLOUDINARY_API_KEY: '123456789012345', CLOUDINARY_API_SECRET: SECRET };
  const problems = (o: Record<string, string | undefined>): string[] => {
    try { loadConfig(devEnv(o)); } catch (e) { if (e instanceof ConfigError) return e.problems; throw e; }
    return [];
  };

  it('all three CLOUDINARY_* set → CloudinaryMedia, in production and development', () => {
    expect(buildAdapters(devConfig(cld)).media).toBeInstanceOf(CloudinaryMedia);
    expect(buildAdapters({ ...devConfig(cld), NODE_ENV: 'production' }).media).toBeInstanceOf(CloudinaryMedia);
    expect(buildAdapters({ ...devConfig(), NODE_ENV: 'production' }).media).toBeInstanceOf(NoMedia);
  });

  it('refuses a half-set Cloudinary config, naming the variables and never the secret', () => {
    for (const missing of Object.keys(cld)) {
      const p = problems({ ...cld, [missing]: '' });
      expect(p.some((x) => x.startsWith('CLOUDINARY_')), missing).toBe(true);
      expect(p.join(' ')).not.toContain(SECRET);
    }
    expect(problems(cld)).toEqual([]);
    expect(problems({})).toEqual([]);
  });

  it('refuses a cloud name that could change the URL', () => {
    for (const bad of ['a/b', 'a b', 'x?y', 'é']) expect(problems({ ...cld, CLOUDINARY_CLOUD_NAME: bad }).some((x) => x.startsWith('CLOUDINARY_CLOUD_NAME')), bad).toBe(true);
  });
});
