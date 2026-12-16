#!/usr/bin/env node
// Slice 4.8 (SLICE_4_PLAN 4.8, BD-95, BD-101, BD-118): signs the print agent's update manifest. The agent's updater
// (apps/print-agent/internal/updater) installs a release only if the Ed25519 signature over the exact bytes
//   nagaraju-print-agent-update/v1\nversion=<v>\nurl=<url>\nsha256=<hex>\n
// verifies with the key stamped into the running build (-X main.UpdateKey). This file is the only signer.
//
//   node tools/sign-agent-manifest.mjs --generate-key <file>          new release key: the 32-byte seed (base64) goes
//                                                                     to <file> only; prints the PUBLIC key
//   node tools/sign-agent-manifest.mjs --print-public-key             public key of $AGENT_RELEASE_SIGNING_KEY
//   node tools/sign-agent-manifest.mjs --version 1.2.3 --url https://…/agent.exe --exe agent.exe --out latest.json
//                                                                     sign with $AGENT_RELEASE_SIGNING_KEY
//   node tools/sign-agent-manifest.mjs --verify latest.json --exe agent.exe --public-key <base64>
//
// The signing key is read only from the environment (a GitHub Environment secret in release-print-agent.yml) and is
// never printed. Tested by tools/test/sign-agent-manifest.test.mjs; the Go side reads the shared fixture
// apps/print-agent/internal/updater/testdata/node-signed-manifest.json (updater_test.go).
import { createHash, createPrivateKey, createPublicKey, randomBytes, sign, verify } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const DOMAIN_TAG = 'nagaraju-print-agent-update/v1';
const STRICT_VERSION = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/; // BD-95 (b): no "v", no pre-release
const HEX_SHA256 = /^[0-9a-f]{64}$/;
const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex'); // RFC 8410 wrapper for a raw seed
const SPKI_ED25519_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

/** The exact message the agent verifies (updater.go signedBytes). */
export function signedBytes({ version, url, sha256 }) {
  return Buffer.from(`${DOMAIN_TAG}\nversion=${version}\nurl=${url}\nsha256=${sha256}\n`, 'utf8');
}

function seedFrom(b64) {
  const seed = Buffer.from(String(b64 ?? '').trim(), 'base64');
  if (seed.length !== 32) throw new Error('signing key must be base64 of a 32-byte Ed25519 seed');
  return seed;
}
const privateKeyOf = (seed) => createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]), format: 'der', type: 'pkcs8' });

/** base64 raw 32-byte public key: the value stamped with -X main.UpdateKey. */
export function publicKeyB64(seedB64) {
  const spki = createPublicKey(privateKeyOf(seedFrom(seedB64))).export({ format: 'der', type: 'spki' });
  return spki.subarray(spki.length - 32).toString('base64');
}

function publicKeyObject(pubB64) {
  const raw = Buffer.from(String(pubB64 ?? '').trim(), 'base64');
  if (raw.length !== 32) throw new Error('public key must be base64 of 32 bytes');
  return createPublicKey({ key: Buffer.concat([SPKI_ED25519_PREFIX, raw]), format: 'der', type: 'spki' });
}

function checkFields({ version, url, sha256 }) {
  if (!STRICT_VERSION.test(version ?? '')) throw new Error(`version must be MAJOR.MINOR.PATCH (BD-95 b), got ${JSON.stringify(version)}`);
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`url is not a URL: ${JSON.stringify(url)}`);
  }
  if (u.protocol !== 'https:' || u.username || u.password || !u.hostname) throw new Error('url must be plain https with no userinfo (BD-95 c)');
  if (!HEX_SHA256.test(sha256 ?? '')) throw new Error('sha256 must be 64 lowercase hex characters');
}

export const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** @returns {{version: string, url: string, sha256: string, signature: string}} in the agent's key order */
export function signManifest({ version, url, exeBytes, seedB64 }) {
  const sha256 = sha256Hex(exeBytes);
  checkFields({ version, url, sha256 });
  const signature = sign(null, signedBytes({ version, url, sha256 }), privateKeyOf(seedFrom(seedB64))).toString('base64');
  return { version, url, sha256, signature };
}

/** Throws unless the manifest is well formed, signed by pubB64, and (when given) describes exeBytes. */
export function verifyManifest(manifest, pubB64, exeBytes) {
  const keys = Object.keys(manifest ?? {}).sort().join(',');
  if (keys !== 'sha256,signature,url,version') throw new Error(`manifest keys must be exactly version,url,sha256,signature (got ${keys})`);
  checkFields(manifest);
  const sig = Buffer.from(manifest.signature, 'base64');
  if (sig.length !== 64 || !verify(null, signedBytes(manifest), publicKeyObject(pubB64), sig)) throw new Error('signature does not verify');
  if (exeBytes !== undefined && sha256Hex(exeBytes) !== manifest.sha256) throw new Error('the exe does not match the signed sha256');
}

function main(argv) {
  const args = new Map();
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (!k.startsWith('--')) throw new Error(`unexpected argument ${k}`);
    const flag = k === '--print-public-key';
    args.set(k, flag ? true : argv[++i]);
    if (!flag && args.get(k) === undefined) throw new Error(`${k} needs a value`);
  }
  const envSeed = () => {
    const v = process.env.AGENT_RELEASE_SIGNING_KEY;
    if (!v) throw new Error('AGENT_RELEASE_SIGNING_KEY is not set');
    return v;
  };

  if (args.has('--generate-key')) {
    const file = args.get('--generate-key');
    if (existsSync(file)) throw new Error(`${file} exists; refusing to overwrite a key`);
    const seedB64 = randomBytes(32).toString('base64');
    writeFileSync(file, `${seedB64}\n`, { mode: 0o600, flag: 'wx' });
    console.log(publicKeyB64(seedB64));
    return;
  }
  if (args.has('--print-public-key')) {
    console.log(publicKeyB64(envSeed()));
    return;
  }
  if (args.has('--verify')) {
    const manifest = JSON.parse(readFileSync(args.get('--verify'), 'utf8'));
    verifyManifest(manifest, args.get('--public-key'), args.has('--exe') ? readFileSync(args.get('--exe')) : undefined);
    console.log(`manifest OK: ${manifest.version} ${manifest.url}`);
    return;
  }
  for (const k of ['--version', '--url', '--exe', '--out']) if (!args.has(k)) throw new Error(`missing ${k}`);
  const seedB64 = envSeed();
  const exeBytes = readFileSync(args.get('--exe'));
  const manifest = signManifest({ version: args.get('--version'), url: args.get('--url'), exeBytes, seedB64 });
  verifyManifest(manifest, publicKeyB64(seedB64), exeBytes); // never publish something the agent would refuse
  writeFileSync(args.get('--out'), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`signed ${manifest.version} sha256=${manifest.sha256}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(`sign-agent-manifest: ${e.message}`);
    process.exit(1);
  }
}
