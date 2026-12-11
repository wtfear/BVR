// Shared outbound HTTP for the adapters (C2:L503: undici, 5 s connect/headers/body timeout). A response is
// returned as status + parsed JSON (null when the body is not JSON); anything that throws (timeout, reset, DNS,
// abort) becomes `null`, which every adapter treats as an ambiguous ("unknown") outcome. Nothing is logged here:
// request bodies carry secrets and PII.
import { Agent, request, type Dispatcher } from 'undici';

export const EXTERNAL_TIMEOUT_MS = 5000;
const MAX_RESPONSE_BYTES = 256 * 1024;

export interface HttpDeps {
  /** Test seam (undici MockAgent); default: one shared Agent with the C2 timeouts. */
  dispatcher?: Dispatcher;
  /** Whole-call budget; default 5 s. */
  timeoutMs?: number;
}

let shared: Agent | undefined;
const defaultAgent = (): Agent =>
  (shared ??= new Agent({ connectTimeout: EXTERNAL_TIMEOUT_MS, headersTimeout: EXTERNAL_TIMEOUT_MS, bodyTimeout: EXTERNAL_TIMEOUT_MS }));

export interface HttpReply { status: number; json: unknown }

export async function callJson(
  url: string, init: { method: 'GET' | 'POST' | 'PATCH'; headers: Record<string, string>; body?: string }, deps: HttpDeps,
): Promise<HttpReply | null> {
  try {
    const res = await request(url, {
      method: init.method,
      headers: init.body === undefined ? init.headers : { ...init.headers, 'content-type': 'application/json' },
      ...(init.body === undefined ? {} : { body: init.body }),
      dispatcher: deps.dispatcher ?? defaultAgent(),
      signal: AbortSignal.timeout(deps.timeoutMs ?? EXTERNAL_TIMEOUT_MS),
    });
    const text = await res.body.text();
    let json: unknown = null;
    if (text.length > 0 && text.length <= MAX_RESPONSE_BYTES) {
      try { json = JSON.parse(text) as unknown; } catch { json = null; }
    }
    return { status: res.statusCode, json };
  } catch {
    return null;
  }
}

export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
/** 429 and 5xx are transient: the request may or may not have been processed. */
export const transient = (s: number): boolean => s === 429 || s >= 500;
