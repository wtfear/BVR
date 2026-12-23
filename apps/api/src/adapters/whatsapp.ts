// Meta WhatsApp Cloud API adapter (C2 §7.3 L507-L515; OPS:L46-L57; DX:L237-L239; BD-65). Send shapes from Meta's
// template and copy-code authentication-template docs, Graph v27.0 (read 2026-12-11). Meta's error body is read
// defensively (`error.code` when it is a number); it was not verified against Meta's error reference.
import { randomUUID } from 'node:crypto';
import type { ExternalOutcome } from '@bvr/fsm';
import { callJson, isObj, str, transient, type HttpDeps } from './http.js';

export const META_GRAPH_VERSION = 'v27.0';
export const WA_TEMPLATES = [
  'order_confirmed_prepaid', 'order_placed_cod', 'order_status_cancelled_refund', 'out_for_delivery_dispatch',
  'order_delivered_feedback', 'delivery_boy_assigned', 'counter_offline_alert', 'returning_cod_otp', 'delivery_handover_pin',
] as const;
export type WaTemplate = (typeof WA_TEMPLATES)[number];
/** Meta AUTHENTICATION category (OPS:L57): the code goes in the body and in the copy-code button. */
const AUTH_TEMPLATES: ReadonlySet<WaTemplate> = new Set(['returning_cod_otp', 'delivery_handover_pin']); // BD-163: the handover PIN too
const OTP_MAX = 15; // Meta: an authentication code is at most 15 characters
const PARAM_MAX = 1024;
const TEMPLATE_LANG = 'en'; // OPS:L46

/** `urlSuffix` fills the {{1}} of a template's URL button (OPS:L50-L54). */
export interface WaMessage { to: string; template: WaTemplate; params: string[]; urlSuffix?: string }
export interface WaFailure { status: number; metaCode: number | null }
export interface WhatsAppPort { send(m: WaMessage): Promise<ExternalOutcome<{ messageId: string }>> }

const IN_MOBILE_RE = /^\+91[6-9]\d{9}$/;

function check(m: WaMessage): void {
  if (!IN_MOBILE_RE.test(m.to)) throw new Error('WhatsApp recipient must be an Indian mobile in E.164');
  if (!(WA_TEMPLATES as readonly string[]).includes(m.template)) throw new Error('unknown WhatsApp template');
  for (const p of m.params) if (p.length === 0 || p.length > PARAM_MAX) throw new Error('template parameter empty or too long');
  if (m.urlSuffix !== undefined && (m.urlSuffix.length === 0 || m.urlSuffix.length > PARAM_MAX || AUTH_TEMPLATES.has(m.template))) throw new Error('bad template button');
  if (AUTH_TEMPLATES.has(m.template) && (m.params.length !== 1 || m.params[0]!.length > OTP_MAX)) throw new Error('authentication template takes one code of at most 15 characters');
}

export function createWhatsApp(c: { accessToken: string; phoneNumberId: string }, deps: HttpDeps = {}): WhatsAppPort {
  const url = `https://graph.facebook.com/${META_GRAPH_VERSION}/${c.phoneNumberId}/messages`;
  return {
    async send(m) {
      check(m);
      const text = (t: string) => ({ type: 'text', text: t });
      const components: unknown[] = [{ type: 'body', parameters: m.params.map(text) }];
      if (AUTH_TEMPLATES.has(m.template)) components.push({ type: 'button', sub_type: 'url', index: '0', parameters: [text(m.params[0]!)] });
      if (m.urlSuffix !== undefined) components.push({ type: 'button', sub_type: 'url', index: '0', parameters: [text(m.urlSuffix)] });
      const body = JSON.stringify({
        messaging_product: 'whatsapp', recipient_type: 'individual', to: m.to.slice(1), type: 'template',
        template: { name: m.template, language: { code: TEMPLATE_LANG }, components },
      });
      const r = await callJson(url, { method: 'POST', headers: { authorization: `Bearer ${c.accessToken}`, accept: 'application/json' }, body }, deps);
      if (!r || transient(r.status)) return { kind: 'unknown' };
      if (r.status >= 200 && r.status < 300) {
        const msgs = isObj(r.json) ? r.json.messages : undefined;
        const id = Array.isArray(msgs) && isObj(msgs[0]) ? str(msgs[0].id) : null;
        return id ? { kind: 'ok', value: { messageId: id } } : { kind: 'unknown' };
      }
      const err = isObj(r.json) && isObj(r.json.error) ? r.json.error : null;
      const code = err && typeof err.code === 'number' && Number.isInteger(err.code) ? err.code : null;
      return { kind: 'failed', value: { status: r.status, metaCode: code } satisfies WaFailure };
    },
  };
}

export interface MockWaEntry { at: string; to: string; template: WaTemplate; params: string[]; messageId: string }

/**
 * WA_ADAPTER=mock (DX:L237-L239): a bounded in-memory ring buffer that /api/dev/mock-wa (A-24) exposes outside
 * production. It holds raw params (PINs, OTPs) by design, in dev only; config refuses the mock in production.
 */
export class MockWhatsApp implements WhatsAppPort {
  private readonly buf: MockWaEntry[] = [];
  private fail131042 = false;
  constructor(private readonly capacity = 200, private readonly now: () => number = Date.now) {}

  simulate131042(): void { this.fail131042 = true; }
  list(): readonly MockWaEntry[] { return this.buf.map((e) => ({ ...e, params: [...e.params] })); }

  async send(m: WaMessage): Promise<ExternalOutcome<{ messageId: string }>> {
    check(m);
    if (this.fail131042) { this.fail131042 = false; return { kind: 'failed', value: { status: 400, metaCode: 131042 } }; }
    const messageId = `wamid.mock.${randomUUID()}`; // ids are stored UNIQUE, so a restarted dev server must not reuse one
    this.buf.push({ at: new Date(this.now()).toISOString(), to: m.to, template: m.template, params: [...m.params], messageId });
    if (this.buf.length > this.capacity) this.buf.splice(0, this.buf.length - this.capacity);
    return { kind: 'ok', value: { messageId } };
  }
}
