// Meta WhatsApp webhook #81 (verification) and #82 (message statuses): API:L228; C1:L450-L451; C2 §7.3 L514; BD-80.
// X-Hub-Signature-256 = "sha256=" + hex(HMAC-SHA256(app secret, raw body)), checked before the JSON is parsed.
// Only `delivered` (or `read`, which implies it) and `failed` matter. `sent` is ignored, so a late one is harmless.
// Each status is its own transaction with its own dedup row, so Meta may repeat a whole call.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { DB, Kysely } from '@bvr/db';
import { applyWaStatus, waMessageKnown, type GatewayPorts } from '@bvr/fsm';
import type { Registry } from '../registry.js';
import { ApiError } from '../plugins/errorHandler.js';
import { isObj } from '../adapters/http.js';
import { announceWa, type WaDispatchDeps } from '../workers/waDispatch.js';

/** Meta may batch 1000 updates, some hundred bytes each. */
const BODY_LIMIT = 1024 * 1024;
/** Meta can report a message before our own transaction has stored its id. Waited at most once per call. */
const EARLY_TRIES = 8, EARLY_WAIT_MS = 150;

export function metaSignatureOk(secret: string, sig: string | string[] | undefined, raw: Buffer): boolean {
  if (typeof sig !== 'string' || sig.length > 128) return false;
  const want = Buffer.from(`sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`);
  const got = Buffer.from(sig);
  return got.length === want.length && timingSafeEqual(got, want);
}
const digest = (s: string) => createHash('sha256').update(s).digest();

interface Status { messageId: string; status: 'delivered' | 'failed'; errorCode: string | null }
const list = (v: unknown): unknown[] => (Array.isArray(v) ? (v as unknown[]) : []);

function statusesOf(body: unknown): Status[] {
  const out: Status[] = [];
  const changes = list(isObj(body) ? body.entry : null).flatMap((e) => list(isObj(e) ? e.changes : null));
  for (const s of changes.flatMap((c) => list(isObj(c) && isObj(c.value) ? c.value.statuses : null))) {
    if (!isObj(s) || typeof s.id !== 'string' || s.id.length === 0 || s.id.length > 256) continue;
    const status = s.status === 'read' ? 'delivered' : s.status;
    if (status !== 'delivered' && status !== 'failed') continue;
    const err = list(s.errors)[0];
    out.push({ messageId: s.id, status, errorCode: isObj(err) && typeof err.code === 'number' && Number.isSafeInteger(err.code) ? String(err.code) : null });
  }
  return out;
}

export function registerWaWebhookRoutes(routes: Registry, d: Pick<WaDispatchDeps, 'events' | 'now' | 'log'> & {
  db: Kysely<DB>; ports: () => GatewayPorts; appSecret: string; verifyToken: string;
}): void {
  routes.register(81, { handler: async (req, reply) => {
    const q = req.query as Record<string, unknown>;
    const token = q['hub.verify_token'], challenge = q['hub.challenge'];
    const ok = q['hub.mode'] === 'subscribe' && typeof token === 'string' && timingSafeEqual(digest(token), digest(d.verifyToken));
    if (!ok || typeof challenge !== 'string' || !/^[\w-]{1,200}$/.test(challenge)) throw new ApiError('INVALID_SIGNATURE');
    return reply.type('text/plain; charset=utf-8').send(challenge);
  } });

  routes.register(82, {
    bodyLimit: BODY_LIMIT,
    rawBody: { verify(raw, req) { if (!metaSignatureOk(d.appSecret, req.headers['x-hub-signature-256'], raw)) throw new ApiError('INVALID_SIGNATURE'); } },
    handler: async (req) => {
      let tries = EARLY_TRIES;
      for (const s of statusesOf(req.body)) {
        let known = await waMessageKnown(d.db, s.messageId);
        while (known === 'MAYBE' && tries-- > 0) {
          await new Promise((r) => { setTimeout(r, EARLY_WAIT_MS); });
          known = await waMessageKnown(d.db, s.messageId);
        }
        if (known !== 'YES') continue; // e.g. a login code, which never goes through the outbox
        const c = await applyWaStatus(d.db, d.ports(), s);
        if (!c) continue;
        if (s.status === 'failed') req.log.warn({ code: s.errorCode }, 'WhatsApp message failed'); // the number only: Meta's text can name a phone
        announceWa(d, c);
      }
      return { ok: true };
    },
  });
}
