// Slice 4.6 / BD-102 / BD-113: rename the reused Cloudinary menu photos to their SKU names and link them.
// Pure planning plus a small REST client with an injectable fetch; tests: tools/test/cloudinary-normalize.test.mjs.
// Cloudinary docs read 2026-12-15:
//   signing   https://cloudinary.com/documentation/authentication_signatures (sorted name=value&..., secret appended, SHA-1 hex)
//   rename    https://cloudinary.com/documentation/image_upload_api_reference_rename_public_id (overwrite defaults to false)
//   listing   https://cloudinary.com/documentation/admin_api_resources_get_resources (Basic auth, prefix, max_results <= 500,
//             next_cursor). The Admin API allows 500 requests an hour on the Free plan; the Upload API (rename) is not
//             rate limited. So a run lists once, and the rename itself (overwrite=false) refuses a target that exists.
// The same signing rule and URL shape live in apps/api/src/adapters/media.ts (a test pins them together).
import { createHash } from 'node:crypto';

export const MENU_PREFIX = 'bangaruvakili/menu/';
export const WIDTH_CAP = 800; // = CLOUDINARY_WIDTH_CAP in apps/api/src/adapters/media.ts
const SLUG = /^[a-z0-9][a-z0-9-]{0,80}$/; // BD-53 key slug (contracts MenuImageKeySchema)
const KEY_EXT = new Set(['webp', 'jpg', 'png']);
const UNSIGNED = new Set(['file', 'cloud_name', 'resource_type', 'api_key', 'signature']);

export function sign(params, apiSecret) {
  const signed = Object.keys(params).filter((k) => !UNSIGNED.has(k)).sort().map((k) => `${k}=${params[k]}`).join('&');
  return createHash('sha1').update(signed + apiSecret).digest('hex');
}

/** BD-102: publicUrl(menu/<slug>.<ext>) — the extension only records the stored format. */
export function publicUrl(cloudName, key) {
  const m = /^menu\/([a-z0-9][a-z0-9-]{0,80})\.(webp|jpg|png)$/.exec(key);
  if (!m) throw new Error(`not a BD-53 key: ${key}`);
  return `https://res.cloudinary.com/${encodeURIComponent(cloudName)}/image/upload/f_auto,q_auto,c_limit,w_${WIDTH_CAP}/${MENU_PREFIX}${m[1]}`;
}

export const targetFor = (sku) => `${MENU_PREFIX}${sku.toLowerCase()}`;

/** The reviewed map: { SKU: public_id }. Returns problems (empty = usable). */
export function validateMap(map) {
  const problems = [];
  if (typeof map !== 'object' || map === null || Array.isArray(map)) return ['the map must be a JSON object { "SKU": "public_id" }'];
  const byTarget = new Map(), byPhoto = new Map();
  for (const [sku, id] of Object.entries(map)) {
    if (!SLUG.test(sku.toLowerCase()) || sku !== sku.trim()) problems.push(`${sku}: not a SKU that makes a BD-53 key`);
    if (typeof id !== 'string' || !id.startsWith(MENU_PREFIX) || id.length === MENU_PREFIX.length) problems.push(`${sku}: ${id} is not a photo in ${MENU_PREFIX}`);
    const t = targetFor(sku);
    if (byTarget.has(t)) problems.push(`${sku}: same name as ${byTarget.get(t)} once lower-cased`); else byTarget.set(t, sku);
    if (byPhoto.has(id)) problems.push(`${id}: mapped twice (${byPhoto.get(id)}, ${sku})`); else byPhoto.set(id, sku);
  }
  return problems;
}

/**
 * Plan against the current listing [{ public_id, format }]. Per row: `rename` (only the old name exists), `done` (only
 * the new name exists, or the map already names it), `conflict` (both exist: never overwritten), `missing` (neither),
 * `problem` (a stored format BD-53 cannot name). `unmapped`: listed photos that no row uses, left where they are.
 */
export function planNormalize(map, listing) {
  const fmt = new Map(listing.map((a) => [a.public_id, a.format]));
  const rows = [];
  const used = new Set();
  for (const [sku, from] of Object.entries(map)) {
    const to = targetFor(sku);
    used.add(from); used.add(to);
    const hasFrom = from !== to && fmt.has(from), hasTo = fmt.has(to);
    const action = hasFrom && hasTo ? 'conflict' : hasFrom ? 'rename' : hasTo ? 'done' : 'missing';
    const format = fmt.get(hasFrom ? from : to);
    const row = { sku, from, to, action };
    if (action === 'rename' || action === 'done') {
      if (KEY_EXT.has(format)) row.key = `menu/${sku.toLowerCase()}.${format}`;
      else Object.assign(row, { action: 'problem', reason: `stored format ${format} is not webp, jpg or png` });
    }
    if (action === 'conflict') row.reason = `${to} already exists beside ${from}; remove one or drop the row from the map`;
    if (action === 'missing') row.reason = `neither ${from} nor ${to} is in the account`;
    rows.push(row);
  }
  return { rows, unmapped: listing.map((a) => a.public_id).filter((id) => !used.has(id)).sort() };
}

/**
 * What to do with menu_items for one sku. Another key is never replaced, and an Admin upload's `?v=<hash>` cache
 * buster on the same key is kept (route #63; BD-102), so a re-run after an upload changes nothing.
 */
export function dbAction(row, key, url) {
  if (row === null) return 'missing';
  if (row.image_key !== null && row.image_key !== key) return 'kept-upload';
  return row.image_key === key && typeof row.image_url === 'string' && row.image_url.split('?')[0] === url ? 'same' : 'update';
}

async function failText(res) {
  const j = await res.json().catch(() => null);
  const msg = typeof j?.error?.message === 'string' ? `: ${j.error.message.slice(0, 200)}` : '';
  return `HTTP ${res.status}${msg}`;
}

/** Cloudinary REST client. The secret signs the rename and is the Basic-auth password of the listing; never in a URL. */
export function createClient({ cloudName, apiKey, apiSecret }, { fetch = globalThis.fetch, now = Date.now } = {}) {
  const base = `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}`;
  const scrub = (s) => s.split(apiSecret).join('[secret]');
  return {
    async listMenu() {
      const out = [];
      const authorization = `Basic ${Buffer.from(`${apiKey}:${apiSecret}`).toString('base64')}`;
      let cursor = null;
      for (let page = 0; page < 50; page++) {
        const q = new URLSearchParams({ prefix: MENU_PREFIX, max_results: '500', ...(cursor ? { next_cursor: cursor } : {}) });
        const res = await fetch(`${base}/resources/image/upload?${q}`, { headers: { authorization, accept: 'application/json' } });
        if (!res.ok) throw new Error(scrub(`listing ${MENU_PREFIX} failed: ${await failText(res)}`));
        const j = await res.json();
        for (const r of j.resources ?? []) if (typeof r.public_id === 'string' && r.public_id.startsWith(MENU_PREFIX)) out.push({ public_id: r.public_id, format: r.format });
        cursor = typeof j.next_cursor === 'string' && j.next_cursor ? j.next_cursor : null;
        if (!cursor) return out;
      }
      throw new Error('listing did not end after 50 pages');
    },
    async rename(from, to) {
      const params = { from_public_id: from, to_public_id: to, overwrite: 'false', invalidate: 'true', timestamp: String(Math.floor(now() / 1000)) };
      const form = new FormData();
      for (const [k, v] of Object.entries(params)) form.append(k, v);
      form.append('api_key', apiKey);
      form.append('signature', sign(params, apiSecret));
      const res = await fetch(`${base}/image/rename`, { method: 'POST', body: form });
      if (!res.ok) throw new Error(scrub(`rename ${from} -> ${to} failed: ${await failText(res)}`));
      const j = await res.json().catch(() => null);
      if (j?.public_id !== to) throw new Error(`rename ${from} -> ${to}: Cloudinary answered another public id`);
    },
  };
}

/**
 * --apply. Lists once, plans, and refuses the whole run (renaming nothing) on any map problem, conflict, missing photo
 * or bad format. Then per row: rename (unless already done), and only after Cloudinary confirms it, the menu_items
 * write. A crash between the two is finished by the next run (the row is then `done`, and its write still happens).
 * db null (--photos-only, BD-120): renames only; the Admin import #64 links the photos by the same names.
 * db: { read(sku) -> { image_key, image_url } | null, write(sku, key, url) }.
 */
export async function applyNormalize({ map, client, db, cloudName, log = console.log }) {
  const r = { ok: false, renamed: 0, skipped: 0, failed: 0, dbUpdated: 0, dbSame: 0, keptUpload: 0, dbMissing: 0 };
  const mapProblems = validateMap(map);
  if (mapProblems.length) { for (const p of mapProblems) log(`map: ${p}`); return r; }
  const plan = planNormalize(map, await client.listMenu());
  const blocked = plan.rows.filter((x) => x.action !== 'rename' && x.action !== 'done');
  if (blocked.length) { for (const x of blocked) log(`${x.action.padEnd(8)} ${x.sku}: ${x.reason}`); log('nothing renamed: fix the rows above first'); return r; }
  for (const row of plan.rows) {
    if (row.action === 'rename') {
      try { await client.rename(row.from, row.to); r.renamed++; log(`renamed  ${row.from} -> ${row.to}`); } catch (e) {
        if (/fetch failed|ECONN|ETIMEDOUT|abort/i.test(String(e?.message))) throw e; // the network is gone: stop; a re-run resumes
        r.failed++; log(`FAILED   ${row.sku}: ${e.message}`); continue;
      }
    } else r.skipped++;
    if (!db) continue;
    const url = publicUrl(cloudName, row.key);
    const action = dbAction(await db.read(row.sku), row.key, url);
    if (action === 'update') { await db.write(row.sku, row.key, url); r.dbUpdated++; }
    else if (action === 'same') r.dbSame++;
    else if (action === 'kept-upload') { r.keptUpload++; log(`kept     ${row.sku}: menu_items has an uploaded photo; left as it is`); }
    else { r.dbMissing++; log(`no item  ${row.sku}: not in menu_items (import the menu first)`); }
  }
  for (const id of plan.unmapped) log(`unmapped ${id} (left in place)`);
  r.ok = r.failed === 0 && r.dbMissing === 0 && r.keptUpload === 0;
  return r;
}
