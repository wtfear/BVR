// Sentry at launch with PII scrubbing (Slice 4.6, SLICE_4_PLAN 4.6; BD-114). No SDK (no new dependency, Rule 9): the
// pino output is teed, and each error/fatal line (level >= 50; already redacted by REDACT_PATHS, C2:L579) becomes ONE
// Sentry event built from an allowlist of fields, its free text scrubbed of phones, emails, digit codes and tokens.
// Request bodies, headers, IPs, hostnames and every unlisted field never leave the box.
// Protocol read 2026-12-15 from develop.sentry.dev: DSN `{PROTOCOL}://{PUBLIC_KEY}@{HOST}{PATH}/{PROJECT_ID}`, endpoint
// `{PROTOCOL}://{HOST}{PATH}/api/{PROJECT_ID}/envelope/`, header `X-Sentry-Auth: Sentry sentry_version=7,
// sentry_client=<name/version>, sentry_key=<public key>` (sdk/foundations/transport/authentication); envelope = header
// JSON line + item header `{"type":"event","length":<payload bytes>}` + payload, `\n` separated, content type
// `application/x-sentry-envelope` (sdk/data-model/envelopes); event_id 32 lowercase hex, timestamp, platform required;
// level fatal|error|warning|info|debug (sdk/data-model/event-payloads); exception values {type, value, stacktrace
// {frames oldest → newest}} (sdk/telemetry/errors). Sentry advises dropping, not retrying, when it is unavailable.
// The reporter never throws and never logs: a log line from here would come straight back through the tee.
import { randomUUID } from 'node:crypto';

export interface Dsn { endpoint: string; publicKey: string }

export function parseDsn(dsn: string): Dsn {
  const u = new URL(dsn);
  const m = /^(.*)\/(\d+)$/.exec(u.pathname);
  if (u.protocol !== 'https:' || u.username === '' || m === null) throw new Error('SENTRY_DSN must look like https://<public key>@<host>/<project id>');
  return { endpoint: `https://${u.host}${m[1]}/api/${m[2]}/envelope/`, publicKey: decodeURIComponent(u.username) };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SCRUBS: Array<[RegExp, string | ((m: string) => string)]> = [
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]'],
  [/\beyJ[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){0,2}/g, '[token]'], // JWT-shaped
  [/\b[A-Za-z0-9_-]{32,}\b/g, (m) => (UUID.test(m) ? m : '[token]')], // status tokens, keys, hashes; not record ids
  [/(?:\+?91[\s-]?)?\b[6-9]\d{9}\b/g, '[phone]'], // Indian mobiles, with or without +91
  [/\+\d{8,15}\b/g, '[phone]'], // any other E.164
  [/\b\d{4,}\b/g, '[digits]'], // PINs, OTPs, UTRs, card or account fragments
];
/** Free text only (messages, exception values). Short numbers (HTTP codes, counts) and dashed UUIDs stay readable. */
export function scrub(s: string): string {
  let out = s.length > 2000 ? `${s.slice(0, 2000)}…` : s;
  for (const [re, by] of SCRUBS) out = typeof by === 'string' ? out.replace(re, by) : out.replace(re, by);
  return out;
}

interface Frame { function?: string; filename: string; lineno: number; colno: number; in_app: boolean }
function frames(stack: string): Frame[] {
  const out: Frame[] = [];
  for (const l of stack.split('\n')) {
    const m = /^\s*at (?:async )?(?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/.exec(l);
    if (m === null) continue;
    const file = m[2]!.replace(/\\/g, '/').replace(/^file:\/\//, '');
    const rel = /(?:^|\/)((?:apps|packages|node_modules)\/.*)$/.exec(file)?.[1] ?? file.split('/').pop()!;
    out.push({ ...(m[1] !== undefined ? { function: m[1] } : {}), filename: rel, lineno: Number(m[3]), colno: Number(m[4]), in_app: !rel.includes('node_modules') });
  }
  return out.slice(0, 50).reverse(); // V8 prints newest first; Sentry wants oldest first
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const TAG_FIELDS = ['sqlstate', 'constraint', 'table', 'column', 'routine', 'code'] as const;

/** One Sentry event from one parsed pino line, or null below error. Only the fields named here are read. */
export function buildEvent(o: Record<string, unknown>, opts: { environment: string }): Record<string, unknown> | null {
  const level = typeof o.level === 'number' ? o.level : 0;
  if (level < 50) return null;
  const ev: Record<string, unknown> = {
    event_id: randomUUID().replace(/-/g, ''),
    timestamp: (typeof o.time === 'number' ? o.time : Date.now()) / 1000,
    platform: 'node', level: level >= 60 ? 'fatal' : 'error', logger: 'bvr-api', environment: opts.environment,
    message: scrub(str(o.msg) ?? 'error'),
  };
  const tags: Record<string, string> = {};
  const err = (typeof o.error === 'object' && o.error !== null ? o.error : null) as Record<string, unknown> | null;
  if (err !== null) {
    for (const k of TAG_FIELDS) { const v = str(err[k]); if (v !== undefined) tags[k] = v.slice(0, 200); }
    const type = str(err.type) ?? 'Error';
    const value = str(err.message) !== undefined ? scrub(err.message as string) : tags.sqlstate !== undefined ? `SQLSTATE ${tags.sqlstate}` : type;
    const st = str(err.stack) !== undefined ? frames(err.stack as string) : [];
    ev.exception = { values: [{ type, value, ...(st.length > 0 ? { stacktrace: { frames: st } } : {}) }] };
  } else if (str(o.err) !== undefined) {
    ev.exception = { values: [{ type: 'Error', value: scrub(o.err as string) }] };
  }
  const req = (typeof o.req === 'object' && o.req !== null ? o.req : null) as Record<string, unknown> | null;
  if (req !== null) {
    if (str(req.method) !== undefined) tags.http_method = (req.method as string).slice(0, 16);
    if (str(req.url) !== undefined) tags.http_path = scrub((req.url as string).split('?')[0]!).slice(0, 200); // the query is never sent
  }
  if (Object.keys(tags).length > 0) ev.tags = tags;
  if (str(o.reqId) !== undefined) ev.extra = { reqId: o.reqId };
  return ev;
}

export interface SentryOptions { dsn: string; environment: string; perMinute?: number }
export interface SentryDeps { fetch?: typeof fetch; now?: () => number; timeoutMs?: number }
export interface SentryReporter { capture(line: string): void; flush(ms: number): Promise<void> }

export function createSentry(o: SentryOptions, deps: SentryDeps = {}): SentryReporter {
  const dsn = parseDsn(o.dsn);
  const doFetch = deps.fetch ?? globalThis.fetch;
  const now = deps.now ?? Date.now;
  const perMinute = o.perMinute ?? 30;
  const auth = `Sentry sentry_version=7, sentry_client=bvr-api/1.0, sentry_key=${dsn.publicKey}`;
  const inflight = new Set<Promise<void>>();
  let windowStart = 0; let inWindow = 0; let pausedUntil = 0;

  const send = async (ev: Record<string, unknown>): Promise<void> => {
    const payload = JSON.stringify(ev);
    const body = `${JSON.stringify({ event_id: ev.event_id, sent_at: new Date(now()).toISOString() })}\n`
      + `${JSON.stringify({ type: 'event', length: Buffer.byteLength(payload, 'utf8'), content_type: 'application/json' })}\n${payload}\n`;
    try {
      const res = await doFetch(dsn.endpoint, {
        method: 'POST', body, signal: AbortSignal.timeout(deps.timeoutMs ?? 5000),
        headers: { 'content-type': 'application/x-sentry-envelope', 'x-sentry-auth': auth, 'user-agent': 'bvr-api/1.0' },
      });
      if (res.status === 429) {
        const s = Number(res.headers.get('retry-after'));
        pausedUntil = now() + (Number.isFinite(s) && s > 0 ? Math.min(s, 3600) : 60) * 1000;
      }
      await res.body?.cancel().catch(() => undefined);
    } catch { /* Sentry down or slow: drop the event (Sentry's own advice); never log from here */ }
  };

  return {
    capture(line: string): void {
      try {
        const t = now();
        if (t < pausedUntil) return;
        let parsed: unknown;
        try { parsed = JSON.parse(line); } catch { return; }
        if (typeof parsed !== 'object' || parsed === null) return;
        const ev = buildEvent(parsed as Record<string, unknown>, { environment: o.environment });
        if (ev === null) return;
        if (t - windowStart >= 60_000) { windowStart = t; inWindow = 0; }
        if (inWindow >= perMinute) return;
        inWindow += 1;
        const p = send(ev).finally(() => inflight.delete(p));
        inflight.add(p);
      } catch { /* never let reporting break logging */ }
    },
    async flush(ms: number): Promise<void> {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([Promise.allSettled([...inflight]), new Promise<void>((r) => { timer = setTimeout(r, ms); })]);
      clearTimeout(timer);
    },
  };
}

/** A pino destination: every line goes to `out` unchanged; error and fatal lines are also handed to Sentry. */
export function sentryTee(out: { write(line: string): unknown }, sentry: SentryReporter): { write(line: string): void } {
  return {
    write(line: string): void {
      out.write(line);
      if (line.includes('"level":50') || line.includes('"level":60')) sentry.capture(line);
    },
  };
}
