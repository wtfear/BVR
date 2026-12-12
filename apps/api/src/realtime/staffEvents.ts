// Live staff-screen events that are not order_state_events (API §6): the SSE hub (2.12) implements this sink.
import type { SSE_PAYLOAD_SCHEMAS, SsePayload } from '@bvr/contracts';

export interface StaffEventSink { publish<T extends keyof typeof SSE_PAYLOAD_SCHEMAS>(type: T, payload: SsePayload<T>): void }
export const NO_STAFF_EVENTS: StaffEventSink = { publish: () => {} };
