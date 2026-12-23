// The 9 WhatsApp templates to submit to Meta (OPS §2.3 L44-L57), as data, plus Meta's review rules and the Graph API
// payload shapes (Meta docs "Template components", "Authentication templates", "Template review", read 2026-12-15).
// Wording is OPS §2.3 verbatim except:
//   - links and the Counter URL use the production origin (BD-99), not the old order.nagarajurestaurant.in;
//   - the brand is Bangaru Vakili, the Udyam legal name (owner 2026-12-15, BD-101), not Nagaraju Restaurant;
//   - #3 ends with " - Bangaru Vakili.": Meta rejects a body that ends with a parameter.
// Proof: tools/test/wa-templates.test.mjs. Submission: tools/wa-templates.mjs.

export const TEMPLATE_LANGUAGE = 'en'; // apps/api/src/adapters/whatsapp.ts TEMPLATE_LANG

/** A channel link Meta can open: https://whatsapp.com/channel/<id> only (BD-138 g, BD-163). */
export const CHANNEL_URL_RE = /^https:\/\/(www\.)?whatsapp\.com\/channel\/[A-Za-z0-9]{10,40}$/;

/**
 * @param {string} origin e.g. https://order.bangaruvakili.in
 * @param {string} [channelUrl] the restaurant's WhatsApp channel (env, never in Git); without it #5 has no channel button
 */
export function buildTemplates(origin, channelUrl) {
  const channel = channelUrl && CHANNEL_URL_RE.test(channelUrl) ? { text: 'Join our channel', url: channelUrl } : null;
  const link = (text) => ({ text, url: `${origin}/order/{{1}}`, example: '0193d7a2-5b1c-7e4f-9a2b-3c4d5e6f7a8b?t=sample' });
  return [
    {
      name: 'order_confirmed_prepaid', category: 'UTILITY',
      body: 'Payment of ₹{{1}} received for Bangaru Vakili order {{2}}. Our counter is confirming your items now.',
      example: ['423', 'NLG-261210-042'], button: link('Track Order'),
    },
    {
      name: 'order_placed_cod', category: 'UTILITY',
      body: 'Your COD order {{1}} (₹{{2}}) at Bangaru Vakili has been received and sent to our counter.',
      example: ['NLG-261210-043', '340'], button: link('Track Order'),
    },
    {
      name: 'order_status_cancelled_refund', category: 'UTILITY',
      // Meta 2026-12-15: the OPS wording was refused ("too many variables for its length", code 2388293); same 3 values, more fixed text (BD-111).
      body: 'Hello, here is an update on your Bangaru Vakili order {{1}}: {{2}}. {{3}} If you need any help, please call our counter. Thank you for choosing Bangaru Vakili.',
      example: ['NLG-261210-042', 'Order could not be fulfilled', 'Full refund of ₹423 has been initiated to your original payment method.'],
    },
    {
      name: 'out_for_delivery_dispatch', category: 'UTILITY',
      // Meta 2026-12-15 rejected the OPS wording with the PIN as INCORRECT_CATEGORY (no codes in UTILITY); the PIN stays on
      // the order page (route #14) behind the Track Order link (BD-111).
      body: 'Your Bangaru Vakili order {{1}} is packed and out for delivery with {{2}} ({{3}}). Tap Track Order below to follow it and to see the handover details for the rider.',
      example: ['NLG-261210-042', 'Ravi', '9000000004'], button: link('Track Order'),
    },
    {
      name: 'order_delivered_feedback', category: 'UTILITY',
      // BD-151 (owner 2026-12-20): thank-you + the order page's WhatsApp channel button, instead of a rating request
      body: 'Your Bangaru Vakili order {{1}} has been delivered. Thank you for ordering with us! Tap View Order below for your bill and our WhatsApp channel.',
      example: ['NLG-261210-042'], button: link('View Order'),
      // BD-163 (owner 2026-12-23): a second, fixed link button opens the channel straight from WhatsApp
      ...(channel ? { staticButton: channel } : {}),
    },
    {
      name: 'delivery_boy_assigned', category: 'UTILITY',
      body: 'New delivery assigned: {{1}} ({{2}}). Payment: {{3}}. Open /delivery app to begin.',
      example: ['NLG-261210-042', 'Ramagiri', 'COD ₹423'],
    },
    {
      name: 'counter_offline_alert', category: 'UTILITY',
      body: `Alert: Counter ST-13 print agent offline for {{1}}s. Open ${origin}/counter on mobile to manage live orders.`,
      example: ['45'],
    },
    // Meta presets the body: "<code> is your verification code. For your security, do not share this code."
    { name: 'returning_cod_otp', category: 'AUTHENTICATION', codeExpirationMinutes: 5, example: ['619204'] },
    // BD-163: the doorstep handover PIN. "<code> is your verification code." only: the customer must tell it to the
    // rider (no "do not share" line) and it lives 60 min, 30 after a resend (no expiry line). Both are optional (Meta docs).
    { name: 'delivery_handover_pin', category: 'AUTHENTICATION', securityRecommendation: false, example: ['4821'] },
  ];
}

/** Meta's documented review rules; returns a list of problems (empty = OK). */
export function lintTemplate(t, origin) {
  const p = [];
  if (!/^[a-z0-9_]{1,512}$/.test(t.name)) p.push('name: lowercase letters, digits and underscores only');
  if (t.category === 'AUTHENTICATION') return p;
  const body = t.body ?? '';
  if (body.length > 1024) p.push('body: over 1024 characters');
  if (/^\s*\{\{\d+\}\}/.test(body)) p.push('body: must not start with a parameter');
  if (/\{\{\d+\}\}\s*$/.test(body)) p.push('body: must not end with a parameter');
  const nums = [...new Set([...body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);
  if (nums.some((n, i) => n !== i + 1)) p.push('body: parameters must be sequential from {{1}}');
  if ((t.example ?? []).length !== nums.length) p.push(`body: ${nums.length} parameter(s) but ${(t.example ?? []).length} sample(s)`);
  if (/[{}]/.test(body.replace(/\{\{\d+\}\}/g, ''))) p.push('body: unmatched braces');
  if (t.button) {
    if (t.button.text.length > 25) p.push('button: text over 25 characters');
    if (!t.button.url.startsWith(`${origin}/`)) p.push(`button: URL must be on the production origin ${origin}`);
    if (!/\{\{1\}\}$/.test(t.button.url) || (t.button.url.match(/\{\{/g) ?? []).length !== 1) p.push('button: URL must end with {{1}} and have no other parameter');
    if (!t.button.example) p.push('button: sample suffix missing');
  }
  if (t.staticButton) {
    if (!t.button) p.push('staticButton: the status link must stay the first button (the code fills index 0)');
    if (t.staticButton.text.length > 25) p.push('staticButton: text over 25 characters');
    if (!CHANNEL_URL_RE.test(t.staticButton.url)) p.push('staticButton: must be a https://whatsapp.com/channel/ link');
  }
  return p;
}

/** The Graph API body: POST /<WABA>/message_templates (UTILITY) or POST /<WABA>/upsert_message_templates (AUTHENTICATION). */
export function createPayload(t) {
  if (t.category === 'AUTHENTICATION') {
    return {
      name: t.name, languages: [TEMPLATE_LANGUAGE], category: t.category,
      components: [
        { type: 'BODY', add_security_recommendation: t.securityRecommendation !== false },
        ...(t.codeExpirationMinutes === undefined ? [] : [{ type: 'FOOTER', code_expiration_minutes: t.codeExpirationMinutes }]),
        { type: 'BUTTONS', buttons: [{ type: 'OTP', otp_type: 'COPY_CODE' }] },
      ],
    };
  }
  const components = [{ type: 'BODY', text: t.body, example: { body_text: [t.example] } }];
  if (t.button) {
    const buttons = [{ type: 'URL', text: t.button.text, url: t.button.url, example: [t.button.example] }];
    if (t.staticButton) buttons.push({ type: 'URL', text: t.staticButton.text, url: t.staticButton.url }); // Meta: at most two URL buttons
    components.push({ type: 'BUTTONS', buttons });
  }
  return { name: t.name, language: TEMPLATE_LANGUAGE, category: t.category, components };
}

/** Never re-submit: any existing template with the same name and language is skipped, whatever its status. */
export function planCreate(templates, existing) {
  const skip = [];
  const create = [];
  for (const t of templates) {
    const e = existing.find((x) => x.name === t.name && x.language === TEMPLATE_LANGUAGE);
    if (e) skip.push({ name: t.name, status: e.status }); else create.push(t);
  }
  return { skip, create };
}

/** Meta "Edit templates": POST /<TEMPLATE_ID> with every component (the list is replaced whole); name, language and
 * an approved template's category cannot change. An approved template may be edited once a day, 10 times in 30 days. */
export function editPayload(t) {
  return { components: createPayload(t).components };
}

const EDITABLE = new Set(['APPROVED', 'REJECTED', 'PAUSED']);
/** The Meta id of one of our templates, if it may be edited now. */
export function planEdit(templates, existing, name) {
  const template = templates.find((t) => t.name === name);
  if (!template) throw new Error(`unknown template ${name}`);
  if (template.category === 'AUTHENTICATION') throw new Error(`${name} is AUTHENTICATION: Meta writes its text`);
  const e = existing.find((x) => x.name === name && x.language === TEMPLATE_LANGUAGE);
  if (!e) throw new Error(`${name} is not on this WABA yet: use --create`);
  if (!EDITABLE.has(e.status)) throw new Error(`${name} is ${e.status}: only APPROVED, REJECTED or PAUSED can be edited`);
  return { id: e.id, template };
}
