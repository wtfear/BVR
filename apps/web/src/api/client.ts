import type { ApiErrorResponse, ErrorCode } from './types';

export const API_BASE = (import.meta.env.VITE_API_BASE_URL || '/api').replace(/\/+$/, '');

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: ErrorCode | (string & {});
  readonly details?: Record<string, unknown>;
  readonly retryable: boolean;
  readonly requestId?: string;
  readonly retryAfterSec?: number;

  constructor(
    status: number,
    code: ErrorCode | (string & {}),
    message: string,
    details?: Record<string, unknown>,
    retryable = false,
    requestId?: string,
    retryAfterSec?: number,
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.retryable = retryable;
    this.requestId = requestId;
    this.retryAfterSec = retryAfterSec;
  }
}

export interface ApiRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  idempotent?: boolean;
  idempotencyKey?: string;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  /** Set true on staff routes; auto-detected for staff prefixes/portals when omitted. */
  staffAuth?: boolean;
}

type UnauthorizedHandler = () => void;

let unauthorizedHandler: UnauthorizedHandler | null = null;
let refreshInFlight: Promise<boolean> | null = null;

export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  unauthorizedHandler = handler;
}

const SKIP_REFRESH_PATHS = new Set([
  '/auth/staff/login',
  '/auth/staff/login/verify',
  '/auth/staff/login/resend',
  '/auth/staff/refresh',
  '/auth/device/pair',
]);

function normalizePath(path: string): string {
  let clean = path.startsWith('/') ? path : `/${path}`;
  if (API_BASE === '/api' && (clean === '/api' || clean.startsWith('/api/'))) {
    clean = clean.slice(4) || '/';
  }
  return clean;
}

function buildUrl(path: string): string {
  const normalized = normalizePath(path);
  return `${API_BASE}${normalized}`;
}

function isStaffPortalPathname(): boolean {
  if (typeof window === 'undefined') return false;
  const p = window.location.pathname;
  return (
    p.startsWith('/counter') ||
    p.startsWith('/kds') ||
    p.startsWith('/kot') ||
    p.startsWith('/delivery') ||
    p.startsWith('/admin') ||
    p.startsWith('/staff') ||
    p.startsWith('/pair')
  );
}

function shouldAttemptStaffRefresh(normalizedPath: string, explicitFlag?: boolean): boolean {
  const pathOnly = normalizedPath.split('?')[0] ?? normalizedPath;
  if (SKIP_REFRESH_PATHS.has(pathOnly)) {
    return false;
  }
  if (explicitFlag === false) {
    return false;
  }
  if (explicitFlag === true) {
    return true;
  }
  if (
    pathOnly.startsWith('/auth/staff/') ||
    pathOnly.startsWith('/admin') ||
    pathOnly.startsWith('/counter') ||
    pathOnly.startsWith('/delivery') ||
    pathOnly.startsWith('/assignments') ||
    pathOnly.startsWith('/riders') ||
    pathOnly.startsWith('/refunds') ||
    pathOnly.startsWith('/sse') ||
    (pathOnly.startsWith('/menu/') && pathOnly.endsWith('/availability'))
  ) {
    return true;
  }
  return isStaffPortalPathname();
}

/** RT-08 (C2:L611): every tab of this origin takes this Web Lock before rotating the refresh token. */
const REFRESH_LOCK = 'bvr:staff-refresh';
/** Time of the last successful refresh in any tab (not a secret: the tokens stay in HttpOnly cookies). */
export const STAFF_REFRESHED_AT_KEY = 'bvr_staff_refreshed_at';

export function lastStaffRefreshAt(): number {
  try {
    return Number(window.localStorage.getItem(STAFF_REFRESHED_AT_KEY)) || 0;
  } catch {
    return 0;
  }
}

async function postRefresh(): Promise<boolean> {
  try {
    const res = await fetch(buildUrl('/auth/staff/refresh'), {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    if (res.ok) {
      try {
        window.localStorage.setItem(STAFF_REFRESHED_AT_KEY, String(Date.now()));
      } catch {
        // Private mode: other tabs just refresh for themselves (the API's 10 s grace still covers them).
      }
    }
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Rotates the staff session once across all tabs (RT-08, C2:L611). One flight per tab; across tabs the Web Lock
 * serialises the calls, and a tab that waited skips its own call when another tab succeeded after it asked (the
 * cookies are shared, so it already holds the new tokens). Without Web Locks (old WebView) each tab refreshes alone
 * and the API's 10 s replay grace (C2:L576) absorbs the overlap.
 */
export function refreshStaffSession(): Promise<boolean> {
  if (!refreshInFlight) {
    const askedAt = Date.now();
    const locks = typeof navigator !== 'undefined' ? (navigator as Navigator & { locks?: LockManager }).locks : undefined;
    const run = locks
      ? locks.request(REFRESH_LOCK, () => (lastStaffRefreshAt() >= askedAt ? true : postRefresh()))
      : postRefresh();
    refreshInFlight = Promise.resolve(run)
      .catch(() => false)
      .finally(() => {
        refreshInFlight = null;
      });
  }
  return refreshInFlight;
}

const singleFlightRefresh = refreshStaffSession;

function parseRetryAfter(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined;
  const parsed = Number(headerValue.trim());
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

async function parseErrorResponse(res: Response): Promise<ApiClientError> {
  const retryAfterSec = parseRetryAfter(res.headers.get('Retry-After'));
  try {
    const raw = (await res.json()) as Partial<ApiErrorResponse> | null;
    if (raw && raw.error && typeof raw.error === 'object') {
      return new ApiClientError(
        res.status,
        raw.error.code || 'INTERNAL_ERROR',
        raw.error.message || 'Something went wrong. Please try again.',
        raw.error.details,
        Boolean(raw.error.retryable),
        raw.error.request_id,
        retryAfterSec,
      );
    }
  } catch {
    // Not JSON: a proxy's page, judged by its status below.
  }
  return notOurAnswer(res.status, retryAfterSec);
}

/** Cloudflare or Caddy answered instead of our API: its text is never shown, only what its status means (BD-132). */
function notOurAnswer(status: number, retryAfterSec: number | undefined): ApiClientError {
  const [code, message]: [ErrorCode, string] =
    status === 401
      ? ['UNAUTHENTICATED', 'Please sign in again.']
      : status === 403
        ? ['FORBIDDEN_ROLE', 'You cannot do this from here.']
        : status === 404
          ? ['NOT_FOUND', 'We could not find this.']
          : status === 413
            ? ['PAYLOAD_TOO_LARGE', 'This file is too big. Choose one under 2 MB.']
            : status === 429
              ? ['RATE_LIMITED', 'Too many tries. Please wait a minute and try again.']
              : status >= 502 && status <= 504
                ? ['SERVICE_UNAVAILABLE', 'The service is busy right now. Please try again in a minute.']
                : ['INTERNAL_ERROR', 'Something went wrong on our side. Please try again.'];
  return new ApiClientError(status, code, message, undefined, status >= 500 || status === 429, undefined, retryAfterSec);
}

async function executeRequest<T>(
  path: string,
  options: ApiRequestOptions,
  idempotencyKey: string | undefined,
  retriedAfterRefresh: boolean,
): Promise<T> {
  const normalized = normalizePath(path);
  const method = options.method ?? 'GET';
  const headers = new Headers(options.headers);

  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  let bodyPayload: BodyInit | undefined;

  if (options.body !== undefined) {
    if (isFormData) {
      // Omit Content-Type so the browser attaches the multipart boundary automatically (#63).
      headers.delete('Content-Type');
      bodyPayload = options.body as FormData;
    } else if (typeof options.body === 'string') {
      if (!headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
      }
      bodyPayload = options.body;
    } else {
      if (!headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
      }
      bodyPayload = JSON.stringify(options.body);
    }
  }

  if (idempotencyKey && !headers.has('Idempotency-Key')) {
    headers.set('Idempotency-Key', idempotencyKey);
  }

  const res = await fetch(buildUrl(normalized), {
    method,
    credentials: 'include',
    headers,
    body: bodyPayload,
    signal: options.signal,
  });

  if (res.status === 401 && !retriedAfterRefresh && shouldAttemptStaffRefresh(normalized, options.staffAuth)) {
    const refreshed = await singleFlightRefresh();
    if (refreshed) {
      return executeRequest<T>(normalized, options, idempotencyKey, true);
    }
    unauthorizedHandler?.();
  }

  if (!res.ok) {
    throw await parseErrorResponse(res);
  }

  if (res.status === 204) {
    return undefined as T;
  }

  const contentType = res.headers.get('Content-Type') ?? '';
  if (contentType.includes('application/json')) {
    return (await res.json()) as T;
  }

  return (await res.text()) as unknown as T;
}

export async function apiRequest<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const key = options.idempotent
    ? (options.idempotencyKey ?? crypto.randomUUID())
    : options.idempotencyKey;
  return executeRequest<T>(path, options, key, false);
}

export const apiClient = {
  get: <T>(path: string, options?: Omit<ApiRequestOptions, 'method' | 'body'>) =>
    apiRequest<T>(path, { ...options, method: 'GET' }),

  post: <T>(path: string, body?: unknown, options?: Omit<ApiRequestOptions, 'method' | 'body'>) =>
    apiRequest<T>(path, { ...options, method: 'POST', body: body ?? {} }),

  put: <T>(path: string, body?: unknown, options?: Omit<ApiRequestOptions, 'method' | 'body'>) =>
    apiRequest<T>(path, { ...options, method: 'PUT', body }),

  patch: <T>(path: string, body?: unknown, options?: Omit<ApiRequestOptions, 'method' | 'body'>) =>
    apiRequest<T>(path, { ...options, method: 'PATCH', body }),

  delete: <T = void>(path: string, options?: Omit<ApiRequestOptions, 'method'>) =>
    apiRequest<T>(path, { ...options, method: 'DELETE', body: options?.body ?? {} }),

  upload: <T>(
    path: string,
    formData: FormData,
    options?: Omit<ApiRequestOptions, 'method' | 'body'>,
  ) => apiRequest<T>(path, { ...options, method: 'POST', body: formData }),
};
