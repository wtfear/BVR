#!/usr/bin/env node
// Slice 4.4 (SLICE_4_PLAN; BD-107; C2 §8.1, §10.1; BD-R32, N-31): proof of infra/prod/Caddyfile and
// infra/prod/docker-compose.yml. In a temp deploy directory it runs THE SAME two files with docker compose; only the
// api is swapped (an override file) for a stand-in that echoes what it receives, the host ports are moved, and a
// throwaway self-signed certificate takes the place of the Cloudflare Origin CA one. Then it checks:
//   1. `caddy validate` and `caddy fmt` pass on the real Caddyfile; compose refuses to start without IMAGE_TAG;
//   2. security headers and the exact CSP (BD-R32 Turnstile, Cloudinary images; no inline script, no foreign frames);
//   3. static routing like `vite preview`: SPA fallback, pre-rendered pages, immutable assets, a missing asset is 404;
//   4. N-31: a request from a peer outside Cloudflare's ranges cannot choose its client IP (spoofed CF-Connecting-IP
//      and X-Real-IP are both ignored); with the peer trusted, CF-Connecting-IP is used (control);
//   5. SSE is flushed at once and not compressed; a websocket upgrade reaches the api;
//   6. the access log is JSON and has the ?t= status token redacted.
//   pnpm caddy:check     needs Docker and openssl
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const CADDYFILE = readFileSync(join(ROOT, 'infra/prod/Caddyfile'), 'utf8');
const COMPOSE = readFileSync(join(ROOT, 'infra/prod/docker-compose.yml'), 'utf8');
const NODE_IMAGE = /ARG NODE_IMAGE=(\S+)/.exec(readFileSync(join(ROOT, 'apps/api/Dockerfile'), 'utf8'))[1];
const CADDY_IMAGE = /image: (caddy:\S+)/.exec(COMPOSE)[1];
const SITE = 'order.bangaruvakili.in';
const HTTPS_PORT = 18443 + (randomBytes(1)[0] % 50);
const PROJECT = `bvr-caddy-check-${randomBytes(4).toString('hex')}`;
const TOKEN = `tok_${randomBytes(12).toString('hex')}`;
const DIR = mkdtempSync(join(tmpdir(), 'bvr-caddy-'));

const CSP = "default-src 'self'; script-src 'self' https://sdk.cashfree.com https://challenges.cloudflare.com; connect-src 'self' https://api.cashfree.com https://sandbox.cashfree.com https://challenges.cloudflare.com; img-src 'self' https://res.cloudinary.com data: blob:; media-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-src https://sdk.cashfree.com https://api.cashfree.com https://sandbox.cashfree.com https://payments.cashfree.com https://challenges.cloudflare.com; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

// The stand-in api: echoes path and client-IP headers, streams SSE, accepts websocket upgrades.
const ECHO = `
const http = require('node:http');
const s = http.createServer((req, res) => {
  if (req.url.startsWith('/api/sse/')) {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    res.write('data: first\\n\\n');
    setTimeout(() => res.end('data: last\\n\\n'), 2500);
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ url: req.url, xri: req.headers['x-real-ip'] ?? null, cf: req.headers['cf-connecting-ip'] ?? null }));
});
s.on('upgrade', (req, sock) => { sock.end('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\n\\r\\n'); });
s.listen(3000, '0.0.0.0');
`;
const OVERRIDE = `services:
  caddy:
    ports: !override
      - "127.0.0.1:${HTTPS_PORT}:443"
  api:
    image: ${NODE_IMAGE}
    command: ["node", "/echo.cjs"]
    ports: !reset []
    volumes:
      - ./echo.cjs:/echo.cjs:ro
    healthcheck: !reset {}
`;

function run(cmd, argv, { allowFail = false, env } = {}) {
  const r = spawnSync(cmd, argv, { encoding: 'utf8', cwd: DIR, env: env ?? process.env, maxBuffer: 32 * 1024 * 1024 });
  if (r.error) throw r.error;
  if (!allowFail && r.status !== 0) throw new Error(`${cmd} ${argv.slice(0, 4).join(' ')} exited ${r.status}: ${(r.stderr || r.stdout).slice(-600)}`);
  return r;
}
const composeEnv = { ...process.env, IMAGE_TAG: 'caddy-check', BVR_CERT_DIR: join(DIR, 'certs'), BVR_RDS_CA: join(DIR, 'rds-ca.pem') };
const compose = (argv, opts = {}) => run('docker', ['compose', '-p', PROJECT, '-f', 'docker-compose.yml', '-f', 'override.yml', ...argv], { env: composeEnv, ...opts });

/** HTTPS to the published port, SNI and Host = the site; the self-signed test certificate is accepted. */
function get(path, headers = {}, { method = 'GET', firstChunk = false } = {}) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const req = request({ host: '127.0.0.1', port: HTTPS_PORT, path, method, servername: SITE, rejectUnauthorized: false, headers: { host: SITE, ...headers } }, (res) => {
      let body = '';
      res.setEncoding('latin1');
      res.on('data', (c) => {
        body += c;
        if (firstChunk) { req.destroy(); resolve({ status: res.statusCode, headers: res.headers, body, ms: Date.now() - t0 }); }
      });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body, ms: Date.now() - t0 }));
    });
    req.on('upgrade', (res, sock) => { sock.destroy(); resolve({ status: res.statusCode, headers: res.headers, body: '', ms: Date.now() - t0 }); });
    req.on('error', reject);
    req.setTimeout(10_000, () => req.destroy(new Error(`timeout ${path}`)));
    req.end();
  });
}
const eq = (got, want, what) => { if (got !== want) throw new Error(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try { if ((await get('/api/ping')).status === 200) return; } catch { /* starting */ }
    await sleep(500);
  }
  throw new Error(`caddy did not answer: ${compose(['logs', '--no-color', '--tail', '20'], { allowFail: true }).stdout.slice(-600)}`);
}

const results = [];
async function check(label, fn) {
  try { results.push(['PASS', label, (await fn()) ?? '']); } catch (e) { results.push(['FAIL', label, e instanceof Error ? e.message : String(e)]); }
}

function setup() {
  mkdirSync(join(DIR, 'certs'));
  writeFileSync(join(DIR, 'rds-ca.pem'), 'stand-in RDS CA bundle\n');
  run('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-days', '2', '-subj', `/CN=${SITE}`,
    '-addext', `subjectAltName=DNS:${SITE}`, '-keyout', join(DIR, 'certs/origin.key'), '-out', join(DIR, 'certs/origin.pem')]);
  // Like the server (OPS Phase 4: root-owned, chmod 600). Caddy runs as root with cap_drop ALL, so it has no
  // CAP_DAC_OVERRIDE: a key owned by anyone else (the CI runner's uid) is unreadable. No-op on Windows bind mounts.
  run('docker', ['run', '--rm', '-v', `${join(DIR, 'certs')}:/c`, '--entrypoint', 'sh', CADDY_IMAGE, '-c', 'chown 0:0 /c/origin.key /c/origin.pem && chmod 600 /c/origin.key && chmod 644 /c/origin.pem']);
  const web = join(DIR, 'web-releases/releases/test');
  mkdirSync(join(web, 'assets'), { recursive: true });
  mkdirSync(join(web, 'about'));
  mkdirSync(join(web, 'admin/menu'), { recursive: true });
  writeFileSync(join(web, 'index.html'), '<!doctype html><title>shell</title>SPA-SHELL');
  writeFileSync(join(web, 'about/index.html'), '<!doctype html><title>about</title>PRERENDERED-ABOUT');
  writeFileSync(join(web, 'admin/index.html'), 'ADMIN-APP');
  writeFileSync(join(web, 'admin/menu/index.html'), 'ADMIN-APP-MENU');
  writeFileSync(join(web, 'assets/app-abc123.js'), `console.log(${JSON.stringify('x'.repeat(4000))});`);
  cpSync(web, join(DIR, 'web-releases/current'), { recursive: true }); // a copy, not a symlink: Windows hosts
  writeFileSync(join(DIR, 'Caddyfile'), CADDYFILE);
  writeFileSync(join(DIR, 'docker-compose.yml'), COMPOSE);
  writeFileSync(join(DIR, 'override.yml'), OVERRIDE);
  writeFileSync(join(DIR, 'echo.cjs'), ECHO);
  writeFileSync(join(DIR, '.env.production'), 'UNUSED=1\n');
}

async function main() {
  try {
    setup();
    await check('caddy validate + caddy fmt on the real Caddyfile (self-signed stand-in certificate)', () => {
      const mount = ['-v', `${join(DIR, 'Caddyfile')}:/etc/caddy/Caddyfile:ro`, '-v', `${join(DIR, 'certs')}:/etc/caddy/certs:ro`];
      const v = run('docker', ['run', '--rm', ...mount, CADDY_IMAGE, 'caddy', 'validate', '--config', '/etc/caddy/Caddyfile', '--adapter', 'caddyfile'], { allowFail: true });
      if (v.status !== 0) throw new Error(`validate: ${(v.stderr || v.stdout).slice(-500)}`);
      const f = run('docker', ['run', '--rm', ...mount, CADDY_IMAGE, 'caddy', 'fmt', '--diff', '/etc/caddy/Caddyfile'], { allowFail: true });
      if (f.status !== 0) throw new Error(`fmt: ${(f.stderr || f.stdout).slice(-500)}`);
      return CADDY_IMAGE.split('@')[0];
    });
    await check('compose refuses to run without IMAGE_TAG (no silent latest)', () => {
      const env = { ...composeEnv }; delete env.IMAGE_TAG;
      const r = run('docker', ['compose', '-p', PROJECT, '-f', 'docker-compose.yml', 'config', '-q'], { env, allowFail: true });
      if (r.status === 0 || !/IMAGE_TAG/.test(r.stderr)) throw new Error(`exit ${r.status}: ${r.stderr.slice(-300)}`);
      compose(['config', '-q']);
      return 'IMAGE_TAG required';
    });
    await check('the api gets the RDS CA bundle read-only, and compose never creates it when missing (sslmode=verify-full)', () => {
      const api = JSON.parse(run('docker', ['compose', '-p', PROJECT, '-f', 'docker-compose.yml', 'config', '--format', 'json'], { env: composeEnv }).stdout).services.api;
      const v = (api.volumes ?? []).find((x) => x.target === '/etc/bvr/rds-ca.pem');
      if (!v || v.type !== 'bind' || v.read_only !== true || v.bind?.create_host_path !== false) throw new Error(JSON.stringify(api.volumes));
      return 'bind, read-only, create_host_path: false';
    });

    compose(['up', '-d', '--quiet-pull']);
    await waitUp();

    await check('security headers and the exact CSP (BD-R32, Cloudinary, C2 §8.1)', async () => {
      const r = await get('/');
      eq(r.headers['content-security-policy'], CSP, 'CSP');
      eq(r.headers['strict-transport-security'], 'max-age=31536000; includeSubDomains', 'HSTS');
      eq(r.headers['x-content-type-options'], 'nosniff', 'nosniff');
      eq(r.headers['x-frame-options'], 'DENY', 'X-Frame-Options');
      eq(r.headers['referrer-policy'], 'strict-origin-when-cross-origin', 'Referrer-Policy');
      eq(r.headers.server, undefined, 'Server header');
      eq((await get('/api/ping')).headers['content-security-policy'], CSP, 'CSP on /api');
      return 'on pages and /api';
    });
    await check('static routing like vite preview: SPA fallback, pre-rendered page, no-cache HTML', async () => {
      const home = await get('/');
      eq(home.status, 200, '/'); if (!home.body.includes('SPA-SHELL')) throw new Error('/ is not the shell');
      eq(home.headers['cache-control'], 'no-cache, no-store, must-revalidate', '/ cache');
      const about = await get('/about');
      if (!about.body.includes('PRERENDERED-ABOUT')) throw new Error('/about is not the pre-rendered page');
      const deep = await get('/order/0193d7a2-5b1c-7e4f-9a2b-3c4d5e6f7a8b?t=x');
      eq(deep.status, 200, 'deep link'); if (!deep.body.includes('SPA-SHELL')) throw new Error('deep link is not the shell');
      // BD-131: a folder with a page and pages below it; the redirected short links land here.
      for (const [p, want] of [['/admin', 'ADMIN-APP'], ['/admin/menu', 'ADMIN-APP-MENU'], ['/admin/nope', 'SPA-SHELL']]) {
        const r = await get(p);
        eq(r.status, 200, p); if (!r.body.endsWith(want)) throw new Error(`${p} served ${r.body.slice(0, 40)}`);
      }
      return '/, /about, /order/:id, /admin, /admin/menu';
    });
    await check('assets: immutable, compressed; a missing asset is 404, never index.html', async () => {
      const a = await get('/assets/app-abc123.js', { 'accept-encoding': 'gzip' });
      eq(a.status, 200, 'asset'); eq(a.headers['cache-control'], 'public, max-age=31536000, immutable', 'asset cache');
      eq(a.headers['content-encoding'], 'gzip', 'asset encoding');
      const miss = await get('/assets/gone-999.js');
      eq(miss.status, 404, 'missing asset'); if (miss.body.includes('SPA-SHELL')) throw new Error('missing asset served the shell');
      if (/immutable/.test(miss.headers['cache-control'] ?? '')) throw new Error('404 cached as immutable');
      return 'gzip, 404';
    });
    let peer = '';
    await check('N-31: a non-Cloudflare peer cannot choose its client IP (CF-Connecting-IP and X-Real-IP spoofed)', async () => {
      const r = JSON.parse((await get(`/api/echo?t=${TOKEN}`, { 'cf-connecting-ip': '203.0.113.7', 'x-real-ip': '198.51.100.9' })).body);
      eq(r.url, `/api/echo?t=${TOKEN}`, 'path to api');
      if (!r.xri || r.xri === '203.0.113.7' || r.xri === '198.51.100.9') throw new Error(`X-Real-IP was ${r.xri}`);
      peer = r.xri;
      return `X-Real-IP = peer ${r.xri}`;
    });
    await check('SSE (#83) is flushed at once and not compressed', async () => {
      const r = await get('/api/sse/stream', { 'accept-encoding': 'gzip, zstd', accept: 'text/event-stream' }, { firstChunk: true });
      if (!r.body.includes('data: first')) throw new Error(`first chunk ${JSON.stringify(r.body.slice(0, 60))}`);
      if (r.ms > 1500) throw new Error(`first event after ${r.ms} ms (buffered until the stream ended)`);
      eq(r.headers['content-encoding'], undefined, 'SSE encoding');
      return `first event in ${r.ms} ms`;
    });
    await check('a websocket upgrade (print WSS) reaches the api', async () => {
      const r = await get('/api/print/ws', { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': randomBytes(16).toString('base64') });
      eq(r.status, 101, 'upgrade');
      return '101';
    });
    await check('access log is JSON with the ?t= status token redacted', async () => {
      await sleep(500);
      const logs = compose(['logs', '--no-color', 'caddy']).stdout;
      if (logs.includes(TOKEN)) throw new Error('the status token is in the access log');
      const line = logs.split('\n').find((l) => l.includes('/api/echo'));
      if (!line) throw new Error('no access log line for /api/echo');
      const rec = JSON.parse(line.slice(line.indexOf('{')));
      if (!String(rec.request?.uri).includes('t=REDACTED')) throw new Error(`uri ${rec.request?.uri}`);
      return 'uri t=REDACTED';
    });
    await check('control: with the peer inside trusted_proxies, CF-Connecting-IP becomes X-Real-IP', async () => {
      const trusted = CADDYFILE.split('trusted_proxies static ').join('trusted_proxies static 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 ');
      if (trusted === CADDYFILE) throw new Error('trusted_proxies line not found');
      writeFileSync(join(DIR, 'Caddyfile'), trusted);
      compose(['up', '-d', '--force-recreate', '--no-deps', 'caddy']);
      await waitUp();
      const r = JSON.parse((await get('/api/echo', { 'cf-connecting-ip': '203.0.113.7' })).body);
      eq(r.xri, '203.0.113.7', 'X-Real-IP from a trusted peer');
      return `peer ${peer} trusted -> 203.0.113.7`;
    });
  } finally {
    run('docker', ['compose', '-p', PROJECT, '-f', 'docker-compose.yml', '-f', 'override.yml', 'down', '-v', '--remove-orphans'], { env: composeEnv, allowFail: true });
    rmSync(DIR, { recursive: true, force: true });
  }
  for (const [s, l, d] of results) process.stdout.write(`${s}  ${l}${d ? `  (${d})` : ''}\n`);
  const ok = results.length > 0 && results.every((r) => r[0] === 'PASS');
  process.stdout.write(ok ? 'ALL PASS\n' : 'FAILED\n');
  return ok ? 0 : 1;
}

process.exitCode = await main().catch((e) => { process.stderr.write(`caddy-check: ${e instanceof Error ? e.message : String(e)}\n`); return 1; });
