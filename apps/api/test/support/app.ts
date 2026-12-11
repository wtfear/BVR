// Shared api test helpers: a valid development env (DX §4.2 L71-L116 shapes, freshly generated secrets) and an
// app whose log lines are captured in memory.
import { randomBytes } from 'node:crypto';
import { createKysely, type DB, type Kysely } from '@bvr/db';
import { loadConfig, type ApiConfig } from '../../src/config.js';
import { buildApp, type AppDeps } from '../../src/app.js';

const hex = (n: number) => randomBytes(n).toString('hex');

export function devEnv(overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    NODE_ENV: 'development',
    PORT: '3000',
    HOST: '127.0.0.1',
    APP_ORIGIN: 'http://localhost:5173',
    MEDIA_PUBLIC_BASE_URL: 'http://127.0.0.1:3000/dev-media',
    DATABASE_URL: 'postgres://app_runtime:dev_runtime_pw@127.0.0.1:5433/nagaraju_bvr?sslmode=disable',
    JWT_SECRET: hex(32),
    JWT_SECRET_PREV: '',
    OTP_ENC_KEY: `v1:${hex(32)}`,
    OTP_ENC_KEY_PREV: '',
    CASHFREE_ADAPTER: 'mock',
    CASHFREE_API_VERSION: '2026-01-01',
    CASHFREE_ENV: 'sandbox',
    CASHFREE_CLIENT_ID: 'dev_cf_client_id',
    CASHFREE_CLIENT_SECRET: 'dev_cf_client_secret',
    CASHFREE_WEBHOOK_SECRET: 'dev_cf_webhook_secret',
    WA_ADAPTER: 'mock',
    META_WA_ACCESS_TOKEN: 'dev_meta_token',
    META_WA_PHONE_NUMBER_ID: '000000000000000',
    META_WA_APP_SECRET: 'dev_meta_app_secret',
    META_WEBHOOK_VERIFY_TOKEN: 'dev_meta_verify_token',
    SMS_FALLBACK_ENABLED: 'false',
    SMS_PROVIDER_API_KEY: '',
    SMS_SENDER_ID: 'NGRJRS',
    TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
    R2_ENDPOINT: '',
    R2_BUCKET_MEDIA: 'nagaraju-media',
    R2_ACCESS_KEY_ID: '',
    R2_SECRET_ACCESS_KEY: '',
    SENTRY_DSN: '',
    LOG_LEVEL: 'info',
    ...overrides,
  };
}

export const devConfig = (overrides: Record<string, string | undefined> = {}): ApiConfig => loadConfig(devEnv(overrides));

/** A Kysely that cannot connect (nothing listens on port 1): for routes that must survive a database outage. */
export const unreachableDb = (): Kysely<DB> => createKysely<DB>('api', 'postgres://app_runtime:x@127.0.0.1:1/none');

export interface TestApp { app: Awaited<ReturnType<typeof buildApp>>; logs: string[]; json(): Record<string, unknown>[] }

export async function testApp(deps: Partial<AppDeps> = {}): Promise<TestApp> {
  const logs: string[] = [];
  const app = await buildApp({
    config: devConfig({ LOG_LEVEL: 'debug' }),
    db: unreachableDb(),
    logStream: { write: (line: string) => { logs.push(line); } },
    businessRoutes: false, // stub-mounting tests; the live-route suites pass true
    ...deps,
  });
  return { app, logs, json: () => logs.map((l) => JSON.parse(l) as Record<string, unknown>) };
}

/**
 * Test-only staff authenticator: `x-test-staff: <ROLE>:<id>`. It exists only in tests (injected through
 * AppDeps); the real one (2.3) verifies the ngr_staff_at JWT.
 */
export const stubStaffAuth: NonNullable<AppDeps['authenticateStaff']> = async (req) => {
  const h = req.headers['x-test-staff'];
  if (typeof h !== 'string') return null;
  const [role, id, flag] = h.split(':');
  return { id: id ?? 'u', role: role as 'COUNTER' | 'KOT' | 'DELIVERY_BOY' | 'ADMIN', tokenVersion: 1, sessionId: 'test', mustChangePin: flag === 'mustchange' };
};

export const ORIGIN = 'http://localhost:5173';
/** Headers a same-origin JSON client sends on a state-changing request (C2:L577). */
export const jsonHeaders = { origin: ORIGIN, 'content-type': 'application/json' } as const;
