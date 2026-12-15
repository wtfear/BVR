// Slice 4.6 Sentry at launch with PII scrubbing (SLICE_4_PLAN 4.6; BD-114). No SDK: one envelope per error over fetch.
// Protocol read 2026-12-15 from develop.sentry.dev: DSN `{PROTOCOL}://{PUBLIC_KEY}@{HOST}{PATH}/{PROJECT_ID}` → POST
// `{PROTOCOL}://{HOST}{PATH}/api/{PROJECT_ID}/envelope/` with `X-Sentry-Auth: Sentry sentry_version=7, sentry_client=…,
// sentry_key=…` (sdk/foundations/transport/authentication); envelope = header line, item header
// `{"type":"event","length":N}`, payload (sdk/data-model/envelopes); event_id 32 lowercase hex, timestamp, platform
// required (sdk/data-model/event-payloads). Every test stubs fetch: nothing talks to Sentry.
import { describe, it, expect } from 'vitest';
import { parseDsn, scrub, buildEvent, createSentry, sentryTee } from '../src/observability/sentry.js';
import { ConfigError, loadConfig } from '../src/config.js';
import { devEnv } from './support/app.js';

const DSN = 'https://abc123def456@o4509.ingest.de.sentry.io/4510001';
const line = (o: Record<string, unknown>) => `${JSON.stringify({ level: 50, time: 1_765_800_000_123, pid: 1, hostname: 'h', ...o })}\n`;

interface Sent { url: string; headers: Record<string, string>; body: string }
function stub(reply: () => Response | Promise<Response> = () => new Response('{"id":"x"}', { status: 200 })) {
  const sent: Sent[] = [];
  const fetch = (async (url: string | URL, init?: RequestInit) => {
    sent.push({ url: String(url), headers: Object.fromEntries(new Headers(init?.headers).entries()), body: String(init?.body) });
    return reply();
  }) as typeof globalThis.fetch;
  return { fetch, sent };
}
const envelope = (s: Sent) => {
  const [head, item, payload, ...rest] = s.body.split('\n');
  return { head: JSON.parse(head!), item: JSON.parse(item!), payloadRaw: payload!, event: JSON.parse(payload!), rest };
};

describe('DSN (authentication page)', () => {
  it('derives the envelope endpoint and the public key, keeping a path prefix', () => {
    expect(parseDsn(DSN)).toEqual({ endpoint: 'https://o4509.ingest.de.sentry.io/api/4510001/envelope/', publicKey: 'abc123def456' });
    expect(parseDsn('https://k@sentry.example.in/prefix/7').endpoint).toBe('https://sentry.example.in/prefix/api/7/envelope/');
  });
  it('refuses a DSN without key, without numeric project, or not https', () => {
    for (const bad of ['https://o1.ingest.sentry.io/1', 'https://k@o1.ingest.sentry.io/', 'https://k@o1.ingest.sentry.io/abc', 'http://k@o1.ingest.sentry.io/1', 'nonsense']) {
      expect(() => parseDsn(bad), bad).toThrow();
    }
  });
  it('config refuses a malformed SENTRY_DSN and accepts a good or blank one', () => {
    expect(() => loadConfig({ ...devEnv(), SENTRY_DSN: 'http://k@x/1' })).toThrow(ConfigError);
    expect(loadConfig({ ...devEnv(), SENTRY_DSN: DSN }).SENTRY_DSN).toBe(DSN);
    expect(loadConfig({ ...devEnv(), SENTRY_DSN: '' }).SENTRY_DSN).toBeUndefined();
  });
});

describe('PII scrubbing (NFR DPDP; G2: no token, no PIN, no phone leaves the box)', () => {
  it('removes phones, emails, digit codes, bearer-looking tokens; keeps the shape of the message', () => {
    const s = scrub('call +919876543210 or 9876543210, mail ravi.k@example.in, otp 4821, t=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcDEF123_-x');
    expect(s).not.toMatch(/9876543210|ravi|example\.in|4821|eyJ/);
    expect(s).toContain('call [phone] or [phone], mail [email], otp [digits], t=[token]');
  });
  it('keeps short numbers (status codes, counts) and uuids (order ids are not personal)', () => {
    expect(scrub('got 503 after 3 tries for 0194f0a2-7c1e-7b3a-9d4e-1f2a3b4c5d6e')).toBe('got 503 after 3 tries for 0194f0a2-7c1e-7b3a-9d4e-1f2a3b4c5d6e');
  });
});

describe('event built from a log line: allowlist only', () => {
  const ev = (o: Record<string, unknown>) => buildEvent(JSON.parse(line(o)) as Record<string, unknown>, { environment: 'production' })!;
  it('an unexpected route error becomes an exception with frames oldest-first, scrubbed value, request method and redacted url', () => {
    const stack = 'Error: insert failed for 9876543210\n    at insertOrder (/app/apps/api/dist/checkout/place.js:41:13)\n    at async handler (/app/apps/api/dist/routes/orders.js:88:5)';
    const e = ev({ reqId: 'r1', req: { method: 'POST', url: '/api/orders?t=[REDACTED]', remoteAddress: '49.36.1.2' }, error: { type: 'Error', message: 'insert failed for 9876543210', stack }, msg: 'unexpected error',
      customer_phone_e164: '[REDACTED]', body: { name: 'Ravi', address: '12 Main Rd' } });
    expect(e.event_id).toMatch(/^[0-9a-f]{32}$/);
    expect(e).toMatchObject({ platform: 'node', level: 'error', logger: 'bvr-api', environment: 'production', timestamp: 1_765_800_000.123, message: 'unexpected error' });
    expect(e.exception).toEqual({ values: [{ type: 'Error', value: 'insert failed for [phone]', stacktrace: { frames: [
      { function: 'handler', filename: 'apps/api/dist/routes/orders.js', lineno: 88, colno: 5, in_app: true },
      { function: 'insertOrder', filename: 'apps/api/dist/checkout/place.js', lineno: 41, colno: 13, in_app: true },
    ] } }] });
    expect(e.tags).toEqual({ http_method: 'POST', http_path: '/api/orders' });
    expect(e.extra).toEqual({ reqId: 'r1' });
    const all = JSON.stringify(e);
    for (const leak of ['49.36.1.2', 'Ravi', 'Main Rd', '9876543210', 'hostname', 'customer_phone']) expect(all, leak).not.toContain(leak);
  });
  it('a Postgres error keeps sqlstate and constraint as tags; fatal maps to level fatal', () => {
    const e = ev({ level: 60, error: { type: 'pg', sqlstate: '23505', constraint: 'orders_pkey', table: 'orders' }, msg: 'unexpected error' });
    expect(e.level).toBe('fatal');
    expect(e.tags).toMatchObject({ sqlstate: '23505', constraint: 'orders_pkey', table: 'orders' });
    expect(e.exception).toEqual({ values: [{ type: 'pg', value: 'SQLSTATE 23505' }] });
  });
  it('string err fields (pg-boss error, uncaught error) become a scrubbed exception value', () => {
    const e = ev({ err: 'TypeError: cannot read x of ravi@example.in', msg: 'uncaught error' });
    expect(e.exception).toEqual({ values: [{ type: 'Error', value: 'TypeError: cannot read x of [email]' }] });
  });
  it('below error (warn, info) is not an event', () => {
    expect(buildEvent({ level: 40, time: 1, msg: 'slow' }, { environment: 'production' })).toBeNull();
  });
});

describe('transport', () => {
  it('sends one envelope: exact auth header, content type, item length in UTF-8 bytes', async () => {
    const { fetch, sent } = stub();
    const s = createSentry({ dsn: DSN, environment: 'production' }, { fetch });
    s.capture(line({ msg: 'unexpected error ₹', error: { type: 'Error', message: 'x' } }));
    await s.flush(1000);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe('https://o4509.ingest.de.sentry.io/api/4510001/envelope/');
    expect(sent[0]!.headers['x-sentry-auth']).toBe('Sentry sentry_version=7, sentry_client=bvr-api/1.0, sentry_key=abc123def456');
    expect(sent[0]!.headers['content-type']).toBe('application/x-sentry-envelope');
    const env = envelope(sent[0]!);
    expect(env.head.event_id).toBe(env.event.event_id);
    expect(new Date(env.head.sent_at as string).toISOString()).toBe(env.head.sent_at);
    expect(env.item).toEqual({ type: 'event', length: Buffer.byteLength(env.payloadRaw, 'utf8'), content_type: 'application/json' });
    expect(env.rest.join('')).toBe('');
    expect(sent[0]!.body).not.toContain('sentry_secret');
  });
  it('never throws and never logs when Sentry is down or the line is not JSON', async () => {
    const { fetch, sent } = stub(() => { throw new Error('ECONNREFUSED'); });
    const s = createSentry({ dsn: DSN, environment: 'production' }, { fetch });
    expect(() => { s.capture('not json\n'); s.capture(line({ msg: 'boom' })); }).not.toThrow();
    await expect(s.flush(1000)).resolves.toBeUndefined();
    expect(sent).toHaveLength(1);
  });
  it('a 429 pauses sending for Retry-After seconds; later events in the pause are dropped, not queued', async () => {
    let now = 1_000_000;
    const { fetch, sent } = stub(() => new Response('', { status: 429, headers: { 'retry-after': '60' } }));
    const s = createSentry({ dsn: DSN, environment: 'production' }, { fetch, now: () => now });
    s.capture(line({ msg: 'a' })); await s.flush(1000);
    s.capture(line({ msg: 'b' })); await s.flush(1000);
    expect(sent).toHaveLength(1);
    now += 61_000;
    s.capture(line({ msg: 'c' })); await s.flush(1000);
    expect(sent).toHaveLength(2);
  });
  it('an error storm is capped per minute (a loop cannot burn the Sentry quota)', async () => {
    let now = 5_000_000;
    const { fetch, sent } = stub();
    const s = createSentry({ dsn: DSN, environment: 'production', perMinute: 5 }, { fetch, now: () => now });
    for (let i = 0; i < 20; i++) s.capture(line({ msg: `e${i}` }));
    await s.flush(1000);
    expect(sent).toHaveLength(5);
    now += 60_001;
    s.capture(line({ msg: 'later' })); await s.flush(1000);
    expect(sent).toHaveLength(6);
  });
});

describe('tee stream', () => {
  it('writes every line to the output unchanged and hands only error/fatal lines to Sentry', async () => {
    const out: string[] = [];
    const { fetch, sent } = stub();
    const s = createSentry({ dsn: DSN, environment: 'production' }, { fetch });
    const tee = sentryTee({ write: (l: string) => { out.push(l); return true; } }, s);
    const lines = [line({ level: 30, msg: 'request completed' }), line({ level: 40, msg: 'slow' }), line({ level: 50, msg: 'unexpected error' }), line({ level: 60, msg: 'uncaught error' })];
    for (const l of lines) tee.write(l);
    await s.flush(1000);
    expect(out).toEqual(lines);
    expect(sent.map((x) => envelope(x).event.message)).toEqual(['unexpected error', 'uncaught error']);
  });
});
