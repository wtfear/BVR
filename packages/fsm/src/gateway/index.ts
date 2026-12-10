// Slice 1.10a transition gateway core: transaction + post-commit effects, lock ranks, version CAS,
// order_state_events sequencing, Class A / Class B idempotency, BD-26(a) checkout expiry extension.
export { LOCK_RANK, LockTracker, LockOrderError, type LockTable } from './locks.js';
export { GatewayError, type RowState } from './errors.js';
export {
  runTransition, type TxCtx, type GatewayPorts, type PostCommitEffects, type RealtimePublisher, type CacheInvalidator, type JobEnqueuer,
} from './transaction.js';
export { lockRows, casTransition, type VersionedTable, type CasInput } from './cas.js';
export { appendEvent, assertEventMetadata, EVENT_METADATA_KEYS, type EventInput, type EventMetadata, type EventMetadataKey } from './events.js';
export {
  runClassA, runClassB, IDEMPOTENCY_TTL_MS, CLASS_B_LEASE_S,
  type IdempotencyClaim, type StoredResponse, type IdempotentResult, type ExternalOutcome, type ClassBSpec,
} from './idempotency.js';
export { extendCheckoutForClassB, CLASS_B_CHECKOUT_EXTENSION_MIN } from './checkout.js';
