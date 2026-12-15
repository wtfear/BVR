// API environment (DX §4.2 L71-L116). Parsed once at boot; a bad value stops the process before it listens.
// Production refuses development values: mock adapters, Cloudflare Turnstile test secrets, `dev_*` placeholders,
// a plain-http origin and debug logging. A ConfigError names variables and rules, never a value (secrets, URLs).
import { z } from 'zod';
import { parseDsn } from './observability/sentry.js';

const HEX64 = /^[0-9a-f]{64}$/i;
const OTP_KEY = /^(v[1-9]\d{0,2}):[0-9a-f]{64}$/i; // same shape as fsm secretKeys (BD-48 b)
// Cloudflare's published Turnstile test secrets share this shape; DX:L104 documents the always-pass one.
const TURNSTILE_TEST_SECRET = /^\dx0+AA$/;

const blankToUndefined = (v: unknown) => (v === '' ? undefined : v);
const optional = <T extends z.ZodType>(t: T) => z.preprocess(blankToUndefined, t.optional());

const ApiEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  HOST: z.string().min(1).default('127.0.0.1'),
  APP_ORIGIN: z.url(),
  MEDIA_PUBLIC_BASE_URL: z.url(),
  DATABASE_URL: z.string().min(1),

  JWT_SECRET: z.string().regex(HEX64, 'must be 64 hex characters'),
  JWT_SECRET_PREV: optional(z.string().regex(HEX64, 'must be 64 hex characters')),
  OTP_ENC_KEY: z.string().regex(OTP_KEY, 'must be v<n>:<64 hex>'),
  OTP_ENC_KEY_PREV: optional(z.string().regex(OTP_KEY, 'must be v<n>:<64 hex>')),

  CASHFREE_ADAPTER: z.enum(['mock', 'cashfree']),
  CASHFREE_API_VERSION: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD'),
  CASHFREE_ENV: z.enum(['sandbox', 'production']),
  CASHFREE_CLIENT_ID: z.string().min(1),
  CASHFREE_CLIENT_SECRET: z.string().min(1),
  /** What the rider's doorstep QR opens (BD-78). `s2s_qrcode` needs Cashfree's server-to-server approval. */
  CASHFREE_DOORSTEP_QR_MODE: z.preprocess(blankToUndefined, z.enum(['hosted_url', 's2s_qrcode']).default('hosted_url')),

  WA_ADAPTER: z.enum(['mock', 'meta']),
  META_WA_ACCESS_TOKEN: z.string().min(1),
  META_WA_PHONE_NUMBER_ID: z.string().regex(/^\d+$/, 'must be digits'),
  META_WA_APP_SECRET: z.string().min(1),
  META_WEBHOOK_VERIFY_TOKEN: z.string().min(1),

  SMS_FALLBACK_ENABLED: z.preprocess(blankToUndefined, z.enum(['true', 'false']).default('false')).transform((v) => v === 'true'),
  SMS_PROVIDER_API_KEY: optional(z.string()),
  SMS_SENDER_ID: z.string().min(1).default('NGRJRS'),

  TURNSTILE_SECRET_KEY: z.string().min(1),

  R2_ENDPOINT: optional(z.url()),
  R2_BUCKET_MEDIA: z.string().min(1).default('nagaraju-media'),
  R2_ACCESS_KEY_ID: optional(z.string()),
  R2_SECRET_ACCESS_KEY: optional(z.string()),

  /** Menu photos (Slice 4.6, BD-99 g, BD-113): all three or none; none keeps local disk in dev, 503 uploads in production. */
  CLOUDINARY_CLOUD_NAME: optional(z.string().regex(/^[a-z0-9_-]{1,64}$/i, 'must be letters, digits, - or _')),
  CLOUDINARY_API_KEY: optional(z.string().regex(/^[A-Za-z0-9]{1,64}$/, 'must be letters or digits')),
  CLOUDINARY_API_SECRET: optional(z.string().min(1)),

  /** Error reports (Slice 4.6, BD-114): https://<public key>@<host>/<project id>; blank = no reporting. */
  SENTRY_DSN: optional(z.string().refine((v) => { try { parseDsn(v); return true; } catch { return false; } }, 'must look like https://<public key>@<host>/<project id>')),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

export type ApiConfig = z.infer<typeof ApiEnvSchema>;

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
  constructor(readonly problems: string[]) {
    super(`invalid api environment: ${problems.join('; ')}`);
  }
}

const DEV_PLACEHOLDER_SECRETS = ['CASHFREE_CLIENT_ID', 'CASHFREE_CLIENT_SECRET', 'META_WA_ACCESS_TOKEN',
  'META_WA_APP_SECRET', 'META_WEBHOOK_VERIFY_TOKEN'] as const;

function crossChecks(c: ApiConfig): string[] {
  const p: string[] = [];
  if (c.JWT_SECRET_PREV !== undefined && c.JWT_SECRET_PREV.toLowerCase() === c.JWT_SECRET.toLowerCase()) p.push('JWT_SECRET_PREV: must differ from JWT_SECRET');
  if (c.OTP_ENC_KEY_PREV !== undefined && c.OTP_ENC_KEY_PREV.split(':')[0]!.toLowerCase() === c.OTP_ENC_KEY.split(':')[0]!.toLowerCase()) {
    p.push('OTP_ENC_KEY_PREV: must carry a different key id than OTP_ENC_KEY');
  }
  const cld = [c.CLOUDINARY_CLOUD_NAME, c.CLOUDINARY_API_KEY, c.CLOUDINARY_API_SECRET].filter((v) => v !== undefined).length;
  if (cld !== 0 && cld !== 3) p.push('CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET: set all three or none');
  if (c.NODE_ENV === 'production') {
    if (c.CASHFREE_ADAPTER === 'mock') p.push('CASHFREE_ADAPTER: mock is not allowed in production');
    if (c.WA_ADAPTER === 'mock') p.push('WA_ADAPTER: mock is not allowed in production');
    if (TURNSTILE_TEST_SECRET.test(c.TURNSTILE_SECRET_KEY)) p.push('TURNSTILE_SECRET_KEY: a Cloudflare test secret is not allowed in production');
    for (const k of DEV_PLACEHOLDER_SECRETS) if (/^dev_/i.test(c[k])) p.push(`${k}: a dev_ placeholder is not allowed in production`);
    if (!c.APP_ORIGIN.startsWith('https://')) p.push('APP_ORIGIN: must be https in production');
    if (c.LOG_LEVEL === 'debug' || c.LOG_LEVEL === 'trace') p.push('LOG_LEVEL: debug/trace is not allowed in production');
  }
  return p;
}

export function loadConfig(env: Record<string, string | undefined>): ApiConfig {
  const r = ApiEnvSchema.safeParse(env, { reportInput: false });
  if (!r.success) {
    // Issue paths and zod's own rule text only; never `input` (it would be the secret itself).
    throw new ConfigError(r.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.code === 'invalid_type' ? 'is required or has the wrong type' : i.message}`));
  }
  const problems = crossChecks(r.data);
  if (problems.length > 0) throw new ConfigError(problems);
  return r.data;
}
