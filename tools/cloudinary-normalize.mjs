#!/usr/bin/env node
// Slice 4.6 / BD-102 / BD-113: rename each mapped Cloudinary menu photo to bangaruvakili/menu/<sku lower-case> (a
// rename keeps the asset: no re-upload) and link it in menu_items (image_key = menu/<sku>.<format>, image_url =
// publicUrl(key)). Rules and tests: tools/lib/cloudinary.mjs, tools/test/cloudinary-normalize.test.mjs.
//   pnpm cloudinary:normalize                    dry run: lists the folder (read-only) and prints the plan; changes nothing
//   pnpm cloudinary:normalize --apply            only after the owner reviewed the dry-run table, and after the menu import (T-03)
//   pnpm cloudinary:normalize --apply --photos-only   rename in Cloudinary without a database, before the Admin import #64,
//                                                which links the photos itself (BD-120)
//   --map <file>                                 the reviewed { "SKU": "public_id" } map (default docs/menu/photo-map.json)
// Reads CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET and (for --apply, optional for the dry run)
// DATABASE_URL from the environment or, if present, the git-ignored .env.deploy. Never prints a secret.
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { applyNormalize, createClient, dbAction, planNormalize, publicUrl, validateMap } from './lib/cloudinary.mjs';

const ROOT = new URL('../', import.meta.url);
const envFile = new URL('.env.deploy', ROOT);
if (existsSync(envFile)) process.loadEnvFile(envFile);
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const photosOnly = args.includes('--photos-only');
const mapAt = args.includes('--map') ? args[args.indexOf('--map') + 1] : 'docs/menu/photo-map.json';
const { CLOUDINARY_CLOUD_NAME: cloudName, CLOUDINARY_API_KEY: apiKey, CLOUDINARY_API_SECRET: apiSecret, DATABASE_URL: dbUrl } = process.env;

async function main() {
  if (!cloudName || !apiKey || !apiSecret) { console.error('CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET are required'); return 1; }
  if (apply && !dbUrl && !photosOnly) { console.error('--apply needs DATABASE_URL (the app_runtime role is enough) or --photos-only'); return 1; }
  const map = JSON.parse(readFileSync(new URL(mapAt, ROOT), 'utf8'));
  const problems = validateMap(map);
  if (problems.length) { console.error(`FAIL map ${mapAt}:\n  ${problems.join('\n  ')}`); return 1; }
  const client = createClient({ cloudName, apiKey, apiSecret });

  let pool = null;
  if (dbUrl && !photosOnly) {
    const pg = createRequire(new URL('packages/db/package.json', ROOT))('pg');
    pool = new pg.Pool({ connectionString: dbUrl, max: 1, application_name: 'bvr-cloudinary-normalize' });
  }
  const db = pool && {
    read: async (sku) => (await pool.query('SELECT image_key, image_url FROM menu_items WHERE sku = $1', [sku])).rows[0] ?? null,
    write: async (sku, key, url) => { await pool.query('UPDATE menu_items SET image_key = $2, image_url = $3, updated_at = now() WHERE sku = $1', [sku, key, url]); },
  };
  try {
    if (apply) {
      const r = await applyNormalize({ map, client, db, cloudName });
      console.log(`renamed ${r.renamed}, already done ${r.skipped}, failed ${r.failed}; menu_items updated ${r.dbUpdated}, unchanged ${r.dbSame}, upload kept ${r.keptUpload}, missing ${r.dbMissing}`);
      return r.ok ? 0 : 1;
    }
    const plan = planNormalize(map, await client.listMenu());
    const count = {};
    for (const row of plan.rows) {
      count[row.action] = (count[row.action] ?? 0) + 1;
      const dbNote = db && row.key ? `  [db: ${dbAction(await db.read(row.sku), row.key, publicUrl(cloudName, row.key))}]` : '';
      console.log(`${row.action.padEnd(8)} ${row.sku.padEnd(34)} ${row.from === row.to ? row.to : `${row.from} -> ${row.to}`}${row.key ? `  ${row.key}` : ''}${row.reason ? `  (${row.reason})` : ''}${dbNote}`);
    }
    for (const id of plan.unmapped) console.log(`unmapped ${id} (left in place)`);
    console.log(`\n${Object.entries(count).map(([k, v]) => `${k} ${v}`).join(', ')}, unmapped ${plan.unmapped.length}. Dry run only: nothing changed.`);
    return plan.rows.every((x) => x.action === 'rename' || x.action === 'done') ? 0 : 1;
  } finally {
    await pool?.end();
  }
}

// exitCode, not process.exit(): exiting while a fetch socket closes trips a libuv assertion on Windows.
process.exitCode = await main().catch((e) => { console.error(`FAIL ${e instanceof Error ? e.message : String(e)}`); return 1; });
