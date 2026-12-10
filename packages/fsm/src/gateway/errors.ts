// Errors the gateway raises with an API error code (contracts ERROR_CATALOG). The route layer (Slice 2) maps
// them to HTTP; VERSION_CONFLICT carries the row's latest {status, version} (C1:L297, C2 §5.3).
import type { ErrorCode } from '@bvr/contracts/types';

export interface RowState { status: string; version: number }

export class GatewayError extends Error {
  override readonly name = 'GatewayError';
  readonly code: ErrorCode;
  readonly current: RowState | undefined;
  readonly retryAfterS: number | undefined;
  readonly detail: string | undefined;

  constructor(code: ErrorCode, o: { current?: RowState; retryAfterS?: number; detail?: string } = {}) {
    super(o.detail ? `${code}: ${o.detail}` : code);
    this.code = code;
    this.current = o.current;
    this.retryAfterS = o.retryAfterS;
    this.detail = o.detail;
  }
}
