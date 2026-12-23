#!/usr/bin/env node
// Submit the 9 WhatsApp templates (OPS §2.3) to Meta and check their review status. Definitions and rules:
// tools/lib/wa-templates.mjs (tested by tools/test/wa-templates.test.mjs).
//   pnpm wa:templates              dry run: lint all 9 and print the payloads; no network
//   pnpm wa:templates --status     list this WABA's templates and their status (read-only)
//   pnpm wa:templates --create     submit the ones not yet on this WABA (never re-submits an existing name)
//   pnpm wa:templates --edit <name>  send this file's wording for one existing template; Meta reviews it again
// Reads APP_ORIGIN, WHATSAPP_CHANNEL_URL (BD-163; the deploy's VITE_WHATSAPP_CHANNEL_URL also works), META_WA_ACCESS_TOKEN and META_WA_BUSINESS_ACCOUNT_ID from the environment or, if present, the
// git-ignored .env.deploy. Never prints the token. Meta review takes up to 24 hours.
import { existsSync } from 'node:fs';
import { buildTemplates, createPayload, editPayload, lintTemplate, planCreate, planEdit } from './lib/wa-templates.mjs';

const GRAPH = 'https://graph.facebook.com/v27.0'; // = META_GRAPH_VERSION in apps/api/src/adapters/whatsapp.ts
const envFile = new URL('../.env.deploy', import.meta.url);
if (existsSync(envFile)) process.loadEnvFile(envFile);
const mode = process.argv.includes('--edit') ? 'edit' : process.argv.includes('--create') ? 'create' : process.argv.includes('--status') ? 'status' : 'dry-run';
const editName = mode === 'edit' ? process.argv[process.argv.indexOf('--edit') + 1] ?? '' : '';
const origin = process.env.APP_ORIGIN || 'https://order.bangaruvakili.in';
if (!/^https:\/\/[a-z0-9.-]+$/.test(origin)) { console.error(`APP_ORIGIN must be an https origin with no path: ${origin}`); process.exit(1); }

const channelUrl = process.env.WHATSAPP_CHANNEL_URL || process.env.VITE_WHATSAPP_CHANNEL_URL || '';
const templates = buildTemplates(origin, channelUrl);
// BD-163: editing #5 without the channel link would quietly take the channel button off again
if (editName === 'order_delivered_feedback' && !templates.find((t) => t.name === editName)?.staticButton) {
  console.error('WHATSAPP_CHANNEL_URL is missing or not a https://whatsapp.com/channel/ link: refusing to edit order_delivered_feedback');
  process.exit(1);
}
const problems = templates.flatMap((t) => lintTemplate(t, origin).map((p) => `${t.name}: ${p}`));
if (problems.length) { console.error(`FAIL lint:\n  ${problems.join('\n  ')}`); process.exit(1); }
console.log(`lint OK: ${templates.length} templates, links on ${origin}`);

if (mode === 'dry-run') {
  for (const t of templates) console.log(`\n# ${t.name} (${t.category})\n${JSON.stringify(createPayload(t), null, 2)}`);
  console.log('\nDry run only. Run with --status or --create to talk to Meta.');
  process.exit(0);
}

const token = process.env.META_WA_ACCESS_TOKEN;
const waba = process.env.META_WA_BUSINESS_ACCOUNT_ID;
if (!token || !/^\d+$/.test(waba ?? '')) { console.error('META_WA_ACCESS_TOKEN and a numeric META_WA_BUSINESS_ACCOUNT_ID are required'); process.exit(1); }
const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json' };
const metaError = (j) => (j?.error ? `code ${j.error.code}${j.error.error_subcode ? `/${j.error.error_subcode}` : ''}: ${j.error.error_user_msg || j.error.message}` : '');

async function listExisting() {
  const out = [];
  let url = `${GRAPH}/${waba}/message_templates?fields=id,name,language,status,category,rejected_reason&limit=100`;
  while (url) {
    const r = await fetch(url, { headers });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`listing templates failed: HTTP ${r.status} ${metaError(j)}`);
    out.push(...(j.data ?? []));
    url = j.paging?.next ?? null;
  }
  return out;
}

async function main() {
const existing = await listExisting();
const ours = new Set(templates.map((t) => t.name));
const report = () => {
  for (const t of templates) {
    const e = existing.find((x) => x.name === t.name && x.language === 'en');
    console.log(`${(e?.status ?? 'NOT SUBMITTED').padEnd(14)} ${t.name}${e?.category && e.category !== t.category ? `  (Meta category ${e.category}, expected ${t.category})` : ''}${e?.rejected_reason && e.rejected_reason !== 'NONE' ? `  rejected: ${e.rejected_reason}` : ''}`);
  }
  const others = existing.filter((x) => !ours.has(x.name)).length;
  if (others) console.log(`(${others} other template(s) on this WABA, not ours)`);
};

if (mode === 'status') { report(); return 0; }

if (mode === 'edit') {
  const { id, template } = planEdit(templates, existing, editName);
  if (!/^\d+$/.test(String(id))) throw new Error('Meta gave no numeric template id');
  const r = await fetch(`${GRAPH}/${id}`, { method: 'POST', headers, body: JSON.stringify(editPayload(template)) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.success !== true) { console.log(`edit ${editName}: FAILED HTTP ${r.status} ${metaError(j)}`); return 1; }
  console.log(`edit ${editName}: sent; Meta reviews it again (up to 24 hours). Check with: pnpm wa:templates --status`);
  return 0;
}

const plan = planCreate(templates, existing);
for (const s of plan.skip) console.log(`skip   ${s.name} (already ${s.status})`);
let failed = 0;
for (const t of plan.create) {
  const path = t.category === 'AUTHENTICATION' ? 'upsert_message_templates' : 'message_templates';
  const r = await fetch(`${GRAPH}/${waba}/${path}`, { method: 'POST', headers, body: JSON.stringify(createPayload(t)) });
  const j = await r.json().catch(() => ({}));
  if (r.ok) console.log(`create ${t.name}: submitted${j.status ? ` (${j.status})` : ''}`);
  else { failed++; console.log(`create ${t.name}: FAILED HTTP ${r.status} ${metaError(j)}`); }
}
console.log(failed ? `${failed} failed` : 'done; Meta reviews within 24 hours. Check with: pnpm wa:templates --status');
return failed ? 1 : 0;
}

// exitCode, not process.exit(): exiting while a fetch socket closes trips a libuv assertion on Windows.
process.exitCode = await main().catch((e) => { console.error(`FAIL ${e instanceof Error ? e.message : String(e)}`); return 1; });
