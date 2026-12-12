// Every non-2xx answer is the API §3 envelope (API:L67-L77) with a catalog code (BD-07d, BD-60). Nothing from an
// unexpected error reaches the client: no PostgreSQL message/detail (a 23505 detail carries key values, audit
// 2026-12-11), no stack, no driver text. The log keeps the error's kind (pg SQLSTATE, constraint, table), not its
// message, since pg messages can quote the input (`invalid input syntax for type uuid: "<value>"`).
import type { FastifyError, FastifyInstance, FastifyReply } from 'fastify';
import { ERROR_CATALOG, PHONE_ISSUE, errorEnvelope, type ErrorCode, type ErrorEnvelope } from '@bvr/contracts';
import { GatewayError } from '@bvr/fsm';

/** A deliberate refusal from api code (routes, plugins). */
export class ApiError extends Error {
  override readonly name = 'ApiError';
  constructor(readonly code: ErrorCode, readonly opts: { details?: Record<string, unknown>; retryAfterS?: number } = {}) {
    super(code);
  }
}

export interface Mapped { status: number; body: ErrorEnvelope; retryAfterS?: number; unexpected: boolean }

const UPPER_SNAKE = /^[A-Z][A-Z0-9_]*$/;

/** Fastify's own client errors (fastify/lib/errors.js, 5.12.8) and what they mean to a BVR client. */
const FASTIFY_CODES: Record<string, ErrorCode> = {
  FST_ERR_CTP_INVALID_JSON_BODY: 'VALIDATION_ERROR',
  FST_ERR_CTP_EMPTY_JSON_BODY: 'VALIDATION_ERROR',
  FST_ERR_CTP_INVALID_CONTENT_LENGTH: 'VALIDATION_ERROR',
  FST_ERR_VALIDATION: 'VALIDATION_ERROR',
  FST_ERR_CTP_INVALID_MEDIA_TYPE: 'UNSUPPORTED_CONTENT_TYPE',
  FST_ERR_CTP_BODY_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  FST_ERR_NOT_FOUND: 'NOT_FOUND',
};

interface ZodLike { name: string; issues: Array<{ path: PropertyKey[]; code?: string; params?: Record<string, unknown> }> }
const isZodError = (e: unknown): e is ZodLike =>
  e instanceof Error && e.name === 'ZodError' && Array.isArray((e as Partial<ZodLike>).issues);

export function mapError(err: unknown, requestId: string): Mapped {
  const build = (code: ErrorCode, details?: Record<string, unknown>, retryAfterS?: number, unexpected = false): Mapped => ({
    status: ERROR_CATALOG[code].http, body: errorEnvelope(code, requestId, details), unexpected,
    ...(retryAfterS === undefined ? {} : { retryAfterS }),
  });

  if (err instanceof ApiError) return build(err.code, err.opts.details, err.opts.retryAfterS);
  if (err instanceof GatewayError) {
    const details: Record<string, unknown> = {};
    if (err.current) details.latest = { status: err.current.status, version: err.current.version };
    if (err.detail !== undefined && UPPER_SNAKE.test(err.detail)) details.reason = err.detail; // internal names stay in the log
    return build(err.code, Object.keys(details).length > 0 ? details : undefined, err.retryAfterS);
  }
  if (isZodError(err)) {
    const fields = [...new Set(err.issues.map((i) => i.path.map(String).join('.') || '(body)'))];
    // PRD §4.2: a bad phone is its own code (API:L85), so the UI can focus the phone input.
    const code = err.issues.some((i) => i.code === 'custom' && i.params?.bvr === PHONE_ISSUE) ? 'INVALID_PHONE_NUMBER' : 'VALIDATION_ERROR';
    return build(code, { fields });
  }
  const code = (err as Partial<FastifyError> | null)?.code;
  if (typeof code === 'string' && code.startsWith('FST_ERR_') && FASTIFY_CODES[code]) return build(FASTIFY_CODES[code]);
  // Prototype-poisoning bodies: Fastify's secure-json-parse throws a plain 400 SyntaxError.
  if (err instanceof SyntaxError && (err as Partial<FastifyError>).statusCode === 400) return build('VALIDATION_ERROR');
  // Another transaction held the rows too long (or a deadlock was broken): all of this one is rolled back, so the same
  // request can simply be sent again. Still logged: it should be rare (BD-82).
  if (code === '55P03' || code === '40P01') return build('SERVICE_UNAVAILABLE', undefined, 2, true);
  return build('INTERNAL_ERROR', undefined, undefined, true);
}

/** What the log may hold about an unexpected error. */
export function errorKind(err: unknown): Record<string, unknown> {
  if (!(err instanceof Error)) return { type: typeof err };
  const e = err as Error & Record<string, unknown>;
  const isPg = typeof e.code === 'string' && /^[0-9A-Z]{5}$/.test(e.code) && 'severity' in e;
  if (isPg) {
    return { type: 'pg', sqlstate: e.code, constraint: e.constraint, table: e.table, column: e.column, routine: e.routine };
  }
  return { type: e.name, message: e.message, stack: e.stack, ...(typeof e.code === 'string' ? { code: e.code } : {}) };
}

export function registerErrorHandling(app: FastifyInstance): void {
  const send = (reply: FastifyReply, m: Mapped) => {
    if (m.retryAfterS !== undefined) void reply.header('retry-after', String(m.retryAfterS));
    return reply.code(m.status).type('application/json; charset=utf-8').send(m.body);
  };
  app.setErrorHandler((err, req, reply) => {
    const m = mapError(err, req.id);
    if (m.unexpected) req.log.error({ error: errorKind(err) }, 'unexpected error');
    else req.log.info({ code: m.body.error.code, status: m.status }, 'request refused');
    return send(reply, m);
  });
  app.setNotFoundHandler((req, reply) => send(reply, mapError(new ApiError('NOT_FOUND'), req.id)));
}
