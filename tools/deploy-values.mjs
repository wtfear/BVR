#!/usr/bin/env node
// Fills docs/ops/FIRST_DEPLOY_SETUP.md with the owner's own values and writes docs/ops/FIRST_DEPLOY_VALUES.local.md
// (git-ignored: `*.local.md`). Values come from the git-ignored .env.deploy, the AWS read-only key (account id) and
// https://checkip.amazonaws.com (this PC's public IP). Only the NON-SECRET names below are filled; a name that looks
// like a secret is refused, so no password, key or token ever lands in the file. Prints counts and names, never values.
//   node tools/deploy-values.mjs
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const GUIDE = join(ROOT, 'docs/ops/FIRST_DEPLOY_SETUP.md');
const OUT = join(ROOT, 'docs/ops/FIRST_DEPLOY_VALUES.local.md');
const ENV = join(ROOT, '.env.deploy');

/** Names the guide may contain; all are public or infrastructure identifiers, never credentials. */
export const FILLABLE = [
  'LIGHTSAIL_INSTANCE_NAME', 'LIGHTSAIL_STATIC_IP', 'LIGHTSAIL_PRIVATE_IP', 'LIGHTSAIL_SSH_USER', 'LIGHTSAIL_SSH_KEY_PATH',
  'YOUR_PUBLIC_IP', 'AWS_ACCOUNT_ID', 'AWS_REGION',
  'RDS_HOST', 'RDS_PORT', 'RDS_USER', 'RDS_DEFAULT_DB', 'RDS_SECURITY_GROUP_ID', 'DB_NAME',
  'APP_ORIGIN', 'CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'META_WA_PHONE_NUMBER_ID', 'TURNSTILE_SITE_KEY',
  'S3_BACKUPS_BUCKET', 'S3_AUDIT_LOGS_BUCKET',
  'VITE_MERCHANT_LEGAL_NAME', 'VITE_MERCHANT_ADDRESS', 'VITE_MERCHANT_FSSAI', 'VITE_MERCHANT_GSTIN',
  'VITE_SUPPORT_PHONE', 'VITE_SUPPORT_EMAIL', 'VITE_GRIEVANCE_OFFICER_NAME',
];
const SECRET_LIKE = /SECRET|PASSWORD|_PW$|TOKEN|PRIVATE_KEY|ACCESS_KEY|DSN/;

export function fill(guide, values) {
  const missing = new Set();
  const used = new Set();
  const text = guide.replace(/\{\{([A-Z0-9_]+)\}\}/g, (m, name) => {
    if (!FILLABLE.includes(name) || SECRET_LIKE.test(name)) throw new Error(`the guide asks for ${name}, which is not on the non-secret list`);
    const v = values[name];
    if (v === undefined || v === '') { missing.add(name); return `‹${name}: fill in›`; }
    used.add(name);
    return v;
  });
  return { text, missing: [...missing], used: [...used] };
}

function main() {
  if (!existsSync(ENV)) { console.error('deploy-values: .env.deploy not found in the repo root'); return 1; }
  const env = {};
  for (const line of readFileSync(ENV, 'utf8').split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  const values = Object.fromEntries(FILLABLE.map((k) => [k, env[k]]));
  values.TURNSTILE_SITE_KEY = env.TURNSTILE_SITE_KEY;
  values.DB_NAME = env.DB_NAME || 'bangaruvakili_bvr';
  values.RDS_PORT = env.RDS_PORT || '5432';
  values.AWS_REGION = env.AWS_REGION || 'ap-south-1';
  values.LIGHTSAIL_SSH_KEY_PATH = env.LIGHTSAIL_SSH_KEY_FILE || (env.LIGHTSAIL_SSH_KEY_NAME ? join(homedir(), '.ssh', `${env.LIGHTSAIL_SSH_KEY_NAME}.pem`) : '');
  try {
    values.YOUR_PUBLIC_IP = execFileSync('curl.exe', ['-fsS', '--max-time', '10', 'https://checkip.amazonaws.com'], { encoding: 'utf8' }).trim();
  } catch { /* left to fill in */ }
  const aws = [join(process.env.LOCALAPPDATA ?? '', 'Programs/Amazon/AWSCLIV2/aws.exe'), 'aws'].find((p) => p === 'aws' || existsSync(p));
  try {
    values.AWS_ACCOUNT_ID = execFileSync(aws, ['sts', 'get-caller-identity', '--query', 'Account', '--output', 'text'], {
      encoding: 'utf8',
      env: { ...process.env, AWS_ACCESS_KEY_ID: env.AWS_READONLY_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY: env.AWS_READONLY_SECRET_ACCESS_KEY, AWS_DEFAULT_REGION: values.AWS_REGION },
    }).trim();
  } catch { /* left to fill in */ }

  const { text, missing, used } = fill(readFileSync(GUIDE, 'utf8'), values);
  const head = `<!-- Generated ${new Date().toISOString()} by tools/deploy-values.mjs from .env.deploy. NEVER COMMIT (git-ignored: *.local.md). -->\n` +
    '> **Your filled-in copy.** No passwords, keys or tokens are in this file; where the guide says `.env.deploy key X`, copy X from `.env.deploy`.\n\n';
  writeFileSync(OUT, head + text);
  console.log(`deploy-values: wrote docs/ops/FIRST_DEPLOY_VALUES.local.md (${used.length} values filled)`);
  if (missing.length > 0) console.log(`deploy-values: still to fill in by hand: ${missing.join(', ')}`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main();
