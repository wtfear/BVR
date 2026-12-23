// WhatsApp template definitions for Meta submission (OPS §2.3 L44-L57; BD-99 domain; Meta template-review rules read
// 2026-12-15). Each template must match what the code sends: names from apps/api/src/adapters/whatsapp.ts:9-12,
// body parameter counts and status-link buttons from packages/fsm/src/effects/outbox.ts:89-99 and :128, the
// authentication template from apps/api/src/plugins/auth.ts:373 and routes/customer.ts:51.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildTemplates, createPayload, editPayload, lintTemplate, planCreate, planEdit } from '../lib/wa-templates.mjs';

const ORIGIN = 'https://order.bangaruvakili.in';
const CHANNEL = 'https://whatsapp.com/channel/0029VaSampleChannelId01';
const T = buildTemplates(ORIGIN, CHANNEL);
const byName = Object.fromEntries(T.map((t) => [t.name, t]));
const params = (text) => [...text.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]));

/** What the code sends per template: body parameter count, and whether a status-link URL button is filled. */
const CODE_SHAPE = {
  order_confirmed_prepaid: { body: 2, link: true }, // outbox.ts:89 WA1A
  order_placed_cod: { body: 2, link: true }, // outbox.ts:90 WA1B
  order_status_cancelled_refund: { body: 3, link: false }, // outbox.ts:92-93 WA2
  out_for_delivery_dispatch: { body: 3, link: true }, // outbox.ts WA3 (BD-111: no PIN)
  order_delivered_feedback: { body: 1, link: true }, // outbox.ts:96 WA4
  delivery_boy_assigned: { body: 3, link: false }, // outbox.ts:98 BOY_WA
  counter_offline_alert: { body: 1, link: false }, // outbox.ts:128
};

describe('WhatsApp templates match the code', () => {
  it('defines exactly the 9 templates of WA_TEMPLATES (whatsapp.ts:9-12), in order', () => {
    const src = readFileSync(new URL('../../apps/api/src/adapters/whatsapp.ts', import.meta.url), 'utf8');
    const block = src.slice(src.indexOf('export const WA_TEMPLATES'), src.indexOf('] as const'));
    const names = [...block.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(names).toHaveLength(9);
    expect(T.map((t) => t.name)).toEqual(names);
  });

  it('each UTILITY body takes exactly the parameters the code sends, with a URL button only where the code fills one', () => {
    for (const [name, shape] of Object.entries(CODE_SHAPE)) {
      const t = byName[name];
      expect(t.category, name).toBe('UTILITY');
      expect(new Set(params(t.body)).size, name).toBe(shape.body);
      expect(t.example.length, name).toBe(shape.body);
      expect(Boolean(t.button), name).toBe(shape.link);
    }
  });

  it('returning_cod_otp is AUTHENTICATION with a copy-code button and a 5-minute expiry (OPS:L57, D-04)', () => {
    const t = byName.returning_cod_otp;
    expect(t.category).toBe('AUTHENTICATION');
    expect(t.codeExpirationMinutes).toBe(5);
  });

  it('delivery_handover_pin is AUTHENTICATION with no "do not share" line and no expiry footer (BD-163)', () => {
    // The customer must tell this code to the rider, and it lives 60 min (30 after a resend), so neither preset line fits.
    const t = byName.delivery_handover_pin;
    expect(t.category).toBe('AUTHENTICATION');
    expect(t.securityRecommendation).toBe(false);
    expect(t.codeExpirationMinutes).toBeUndefined();
  });

  it('every link points at /order/{{1}} on the production origin, never the old domain (BD-99)', () => {
    for (const t of T.filter((x) => x.button)) expect(t.button.url).toBe(`${ORIGIN}/order/{{1}}`);
    expect(JSON.stringify(T)).not.toContain('nagarajurestaurant.in');
    expect(byName.counter_offline_alert.body).toContain(`${ORIGIN}/counter`);
  });

  it('uses the brand Bangaru Vakili, never Nagaraju Restaurant (owner 2026-12-15, Udyam legal name; BD-101)', () => {
    const text = JSON.stringify(T);
    expect(text).not.toMatch(/Nagaraju/i);
    for (const n of ['order_confirmed_prepaid', 'order_placed_cod', 'order_delivered_feedback']) expect(byName[n].body, n).toContain('Bangaru Vakili');
    expect(byName.order_status_cancelled_refund.body).toBe('Hello, here is an update on your Bangaru Vakili order {{1}}: {{2}}. {{3}} If you need any help, please call our counter. Thank you for choosing Bangaru Vakili.');
  });

  it('out_for_delivery_dispatch never says "OTP", so Meta keeps it UTILITY (OPS:L53)', () => {
    expect(byName.out_for_delivery_dispatch.body).not.toMatch(/\bOTP\b/i);
  });

  it('samples look like what the code sends (rupees() without paise, NLG display code, 10-digit rider phone)', () => {
    expect(byName.order_confirmed_prepaid.example).toEqual(['423', 'NLG-261210-042']);
    expect(byName.out_for_delivery_dispatch.example[2]).toMatch(/^[6-9]\d{9}$/);
  });
});

describe('lintTemplate: Meta review rules', () => {
  it('all 9 templates pass', () => {
    for (const t of T) expect(lintTemplate(t, ORIGIN), t.name).toEqual([]);
  });

  const base = { name: 'x_ok', category: 'UTILITY', body: 'Order {{1}} is ready.', example: ['NLG-261210-042'] };
  it.each([
    ['ends with a parameter (the OPS §2.3 #3 wording as written)', { ...base, body: 'Update on order {{1}}: {{2}}. {{3}}', example: ['a', 'b', 'c'] }, /end with a parameter/],
    ['starts with a parameter', { ...base, body: '{{1}} is ready now.' }, /start with a parameter/],
    ['parameters not sequential', { ...base, body: 'Order {{2}} is ready.' }, /sequential/],
    ['sample count differs from parameters', { ...base, example: [] }, /sample/],
    ['bad name', { ...base, name: 'Order-Ready' }, /name/],
    ['body over 1024 characters', { ...base, body: `Order {{1}} ${'x'.repeat(1020)}.` }, /1024/],
    ['button text over 25 characters', { ...base, button: { text: 'x'.repeat(26), url: 'https://order.bangaruvakili.in/order/{{1}}', example: 'a' } }, /25/],
    ['button URL on another host', { ...base, button: { text: 'Track Order', url: 'https://evil.example/order/{{1}}', example: 'a' } }, /origin/],
    ['button URL without a trailing {{1}}', { ...base, button: { text: 'Track Order', url: 'https://order.bangaruvakili.in/order/{{1}}/x', example: 'a' } }, /end with \{\{1\}\}/],
  ])('rejects: %s', (_label, t, re) => {
    expect(lintTemplate(t, ORIGIN).join(' | ')).toMatch(re);
  });
});

describe('createPayload: Graph API shapes (Meta template components / authentication templates docs)', () => {
  it('UTILITY: body example is nested, URL button example is a flat array', () => {
    const p = createPayload(byName.order_confirmed_prepaid);
    expect(p).toMatchObject({ name: 'order_confirmed_prepaid', language: 'en', category: 'UTILITY' });
    expect(p.components[0]).toEqual({ type: 'BODY', text: byName.order_confirmed_prepaid.body, example: { body_text: [['423', 'NLG-261210-042']] } });
    expect(p.components[1]).toEqual({ type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Track Order', url: `${ORIGIN}/order/{{1}}`, example: [byName.order_confirmed_prepaid.button.example] }] });
  });

  it('AUTHENTICATION: preset body with the security line, 5-minute footer, COPY_CODE button, "languages" for upsert', () => {
    const p = createPayload(byName.returning_cod_otp);
    expect(p).toEqual({
      name: 'returning_cod_otp', languages: ['en'], category: 'AUTHENTICATION',
      components: [
        { type: 'BODY', add_security_recommendation: true },
        { type: 'FOOTER', code_expiration_minutes: 5 },
        { type: 'BUTTONS', buttons: [{ type: 'OTP', otp_type: 'COPY_CODE' }] },
      ],
    });
  });
});

describe('#5 order_delivered_feedback: channel button (BD-163, owner 2026-12-23; Meta: at most two URL buttons)', () => {
  it('View Order stays first (the status link the code fills at index 0); the channel is a fixed second link', () => {
    const p = createPayload(byName.order_delivered_feedback);
    expect(p.components[1]).toEqual({ type: 'BUTTONS', buttons: [
      { type: 'URL', text: 'View Order', url: `${ORIGIN}/order/{{1}}`, example: [byName.order_delivered_feedback.button.example] },
      { type: 'URL', text: 'Join our channel', url: CHANNEL },
    ] });
    expect(lintTemplate(byName.order_delivered_feedback, ORIGIN)).toEqual([]);
  });

  it('the body stays a thank-you with no offer words, so it reads as an order update (Meta utility guidelines)', () => {
    expect(byName.order_delivered_feedback.body).not.toMatch(/offer|discount|deal|%|free|join for/i);
  });

  it('no channel link, or not a whatsapp.com/channel link: no channel button, and the lint refuses a bad one', () => {
    for (const bad of [undefined, '', 'https://evil.example/channel/0029VaSampleChannelId01', 'http://whatsapp.com/channel/0029VaSampleChannelId01']) {
      expect(buildTemplates(ORIGIN, bad).find((t) => t.name === 'order_delivered_feedback').staticButton, String(bad)).toBeUndefined();
    }
    const t = { ...byName.order_delivered_feedback, staticButton: { text: 'Join our channel', url: 'https://evil.example/x' } };
    expect(lintTemplate(t, ORIGIN)).toEqual(['staticButton: must be a https://whatsapp.com/channel/ link']);
    const noLink = { ...byName.order_delivered_feedback, button: undefined };
    expect(lintTemplate(noLink, ORIGIN)).toContain('staticButton: the status link must stay the first button (the code fills index 0)');
  });
});

describe('createPayload: delivery handover PIN (BD-163; Meta copy-code docs: both optional parts left out)', () => {
  it('sends add_security_recommendation false, no FOOTER, and the COPY_CODE button', () => {
    expect(createPayload(byName.delivery_handover_pin)).toEqual({
      name: 'delivery_handover_pin', languages: ['en'], category: 'AUTHENTICATION',
      components: [
        { type: 'BODY', add_security_recommendation: false },
        { type: 'BUTTONS', buttons: [{ type: 'OTP', otp_type: 'COPY_CODE' }] },
      ],
    });
  });
});

describe('planCreate: never re-submits a template that already exists', () => {
  it('skips any existing name+language whatever its status, and creates the rest', () => {
    const existing = [
      { name: 'order_placed_cod', language: 'en', status: 'APPROVED' },
      { name: 'counter_offline_alert', language: 'en', status: 'REJECTED' },
      { name: 'order_confirmed_prepaid', language: 'te', status: 'APPROVED' },
    ];
    const plan = planCreate(T, existing);
    expect(plan.skip.map((s) => `${s.name}:${s.status}`)).toEqual(['order_placed_cod:APPROVED', 'counter_offline_alert:REJECTED']);
    expect(plan.create.map((t) => t.name)).toEqual(T.map((t) => t.name).filter((n) => !['order_placed_cod', 'counter_offline_alert'].includes(n)));
  });
});

// BD-151 (owner 2026-12-20, "Thank-you, stays Utility"): the delivered message thanks the customer and points to the order
// page (which has the WhatsApp channel button) instead of asking for a rating; no offer words, so Meta keeps it UTILITY.
describe('order_delivered_feedback: thank-you wording (BD-151)', () => {
  const t = byName.order_delivered_feedback;
  it('thanks the customer, names the channel, keeps the one order-number value and the View Order status link', () => {
    expect(t.category).toBe('UTILITY');
    expect(t.body).toBe('Your Bangaru Vakili order {{1}} has been delivered. Thank you for ordering with us! Tap View Order below for your bill and our WhatsApp channel.');
    expect(t.button.text).toBe('View Order');
    expect(t.button.url).toBe(`${ORIGIN}/order/{{1}}`);
    expect(lintTemplate(t, ORIGIN)).toEqual([]);
  });
  it('carries no advert words, so Meta does not move it to MARKETING', () => {
    expect(t.body).not.toMatch(/offer|discount|deal|sale|% off|free|coupon|rate/i);
  });
});

describe('editing an approved template (Meta "Edit templates": POST /<TEMPLATE_ID>, components only, replaced whole)', () => {
  it('editPayload sends only the full components list, never name, language or category', () => {
    const t = byName.order_delivered_feedback;
    expect(editPayload(t)).toEqual({ components: createPayload(t).components });
  });
  it('planEdit finds the template id by name and language, and refuses a missing, in-review or AUTHENTICATION one', () => {
    const existing = [
      { id: '111', name: 'order_delivered_feedback', language: 'en', status: 'APPROVED' },
      { id: '222', name: 'order_placed_cod', language: 'en', status: 'PENDING' },
      { id: '333', name: 'order_confirmed_prepaid', language: 'te', status: 'APPROVED' },
      { id: '444', name: 'returning_cod_otp', language: 'en', status: 'APPROVED' },
    ];
    expect(planEdit(T, existing, 'order_delivered_feedback')).toEqual({ id: '111', template: byName.order_delivered_feedback });
    expect(() => planEdit(T, existing, 'order_placed_cod')).toThrow(/PENDING/);
    expect(() => planEdit(T, existing, 'order_confirmed_prepaid')).toThrow(/not on this WABA/);
    expect(() => planEdit(T, existing, 'returning_cod_otp')).toThrow(/AUTHENTICATION/);
    expect(() => planEdit(T, existing, 'no_such_template')).toThrow(/unknown template/);
    expect(planEdit(T, [{ id: '9', name: 'order_delivered_feedback', language: 'en', status: 'REJECTED' }], 'order_delivered_feedback').id).toBe('9');
  });
});
