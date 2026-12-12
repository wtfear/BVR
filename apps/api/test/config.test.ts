// Env catalog DX §4.2 (DX:L71-L116). Production must refuse mock adapters, Turnstile test secrets and the dev
// placeholder secrets (DX:L17-L20 guardrail spirit; CLAUDE.md §7 "Dev uses CASHFREE_ADAPTER=mock ..."), and a
// config error never prints a secret value.
import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { loadConfig, ConfigError } from '../src/config.js';
import { devEnv } from './support/app.js';

const hex = (n: number) => randomBytes(n).toString('hex');
const prodEnv = (o: Record<string, string | undefined> = {}) => devEnv({
  NODE_ENV: 'production',
  APP_ORIGIN: 'https://order.nagarajurestaurant.in',
  MEDIA_PUBLIC_BASE_URL: 'https://media.nagarajurestaurant.in',
  CASHFREE_ADAPTER: 'cashfree',
  CASHFREE_ENV: 'production',
  CASHFREE_CLIENT_ID: `cf_${hex(8)}`,
  CASHFREE_CLIENT_SECRET: `cfsk_${hex(16)}`,
  WA_ADAPTER: 'meta',
  META_WA_ACCESS_TOKEN: `EAA${hex(16)}`,
  META_WA_PHONE_NUMBER_ID: '123456789012345',
  META_WA_APP_SECRET: hex(16),
  META_WEBHOOK_VERIFY_TOKEN: hex(16),
  TURNSTILE_SECRET_KEY: `0x${hex(16)}`,
  ...o,
});

function problems(env: Record<string, string | undefined>): string[] {
  try { loadConfig(env); } catch (e) { if (e instanceof ConfigError) return e.problems; throw e; }
  return [];
}

describe('loadConfig (DX §4.2)', () => {
  it('accepts the development catalog and types it', () => {
    const c = loadConfig(devEnv());
    expect(c.NODE_ENV).toBe('development');
    expect(c.PORT).toBe(3000);
    expect(c.CASHFREE_ADAPTER).toBe('mock');
    expect(c.CASHFREE_DOORSTEP_QR_MODE).toBe('hosted_url'); // BD-78: works without Cashfree's S2S approval
    expect(c.SMS_FALLBACK_ENABLED).toBe(false);
    expect(c.JWT_SECRET_PREV).toBeUndefined();
    expect(c.OTP_ENC_KEY_PREV).toBeUndefined();
    expect(c.R2_ENDPOINT).toBeUndefined();
  });

  it('accepts a real production config', () => {
    expect(problems(prodEnv())).toEqual([]);
  });

  it.each([
    ['JWT_SECRET', 'replace_with_64_hex_chars_from_node_crypto'],
    ['JWT_SECRET', hex(16)],
    ['OTP_ENC_KEY', hex(32)],
    ['OTP_ENC_KEY', 'v1:replace_with_64_hex_chars_from_node_crypto'],
    ['APP_ORIGIN', 'not a url'],
    ['PORT', '70000'],
    ['CASHFREE_ADAPTER', 'stripe'],
    ['CASHFREE_DOORSTEP_QR_MODE', 'upi'],
    ['WA_ADAPTER', 'twilio'],
    ['LOG_LEVEL', 'verbose'],
    ['DATABASE_URL', ''],
    ['CASHFREE_CLIENT_SECRET', undefined],
  ])('rejects %s = %s', (name, value) => {
    expect(problems(devEnv({ [name]: value })).some((p) => p.startsWith(`${name}:`))).toBe(true);
  });

  it('rejects a previous key equal to the current one (dual-key rotation, DX:L80-L83)', () => {
    const j = hex(32);
    expect(problems(devEnv({ JWT_SECRET: j, JWT_SECRET_PREV: j }))).toContain('JWT_SECRET_PREV: must differ from JWT_SECRET');
    const k = hex(32);
    expect(problems(devEnv({ OTP_ENC_KEY: `v1:${k}`, OTP_ENC_KEY_PREV: `v1:${hex(32)}` }))).toContain('OTP_ENC_KEY_PREV: must carry a different key id than OTP_ENC_KEY');
    expect(problems(devEnv({ OTP_ENC_KEY: `v2:${k}`, OTP_ENC_KEY_PREV: `v1:${hex(32)}` }))).toEqual([]);
  });

  describe('production refuses development values', () => {
    it.each([
      ['CASHFREE_ADAPTER', 'mock'],
      ['WA_ADAPTER', 'mock'],
      ['TURNSTILE_SECRET_KEY', '1x0000000000000000000000000000000AA'],
      ['TURNSTILE_SECRET_KEY', '2x0000000000000000000000000000000AA'],
      ['CASHFREE_CLIENT_SECRET', 'dev_cf_client_secret'],
      ['META_WA_APP_SECRET', 'dev_meta_app_secret'],
      ['META_WEBHOOK_VERIFY_TOKEN', 'dev_meta_verify_token'],
      ['APP_ORIGIN', 'http://order.nagarajurestaurant.in'],
      ['LOG_LEVEL', 'debug'],
    ])('%s = %s', (name, value) => {
      expect(problems(prodEnv({ [name]: value })).some((p) => p.startsWith(`${name}:`))).toBe(true);
    });
  });

  it('never echoes a value in its error (secrets, URLs with passwords)', () => {
    const secret = `leak_${hex(12)}`;
    let msg = '';
    try {
      loadConfig(prodEnv({ CASHFREE_CLIENT_SECRET: `dev_${secret}`, DATABASE_URL: `postgres://u:${secret}@h`, JWT_SECRET: secret }));
    } catch (e) { msg = `${(e as Error).message} ${JSON.stringify(e)} ${(e as ConfigError).problems.join(' ')}`; }
    expect(msg).toContain('JWT_SECRET');
    expect(msg).not.toContain(secret);
  });
});
