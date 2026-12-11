// The api's GatewayPorts (C2 §5.3 L258-L296). Effects run only after commit. A job send is a best-effort fast
// path: a failure is logged and swallowed, never failing a request whose transaction already committed; the 30 s
// outbox reconciliation sweep (2.13) re-enqueues what was lost (C2:L291-L293). Realtime is a no-op until the SSE
// hub (2.12) and the print hub (2.9) plug in.
import type { GatewayPorts, JobEnqueuer, RealtimePublisher } from '@bvr/fsm';
import type { CacheStore } from './cache/store.js';

export interface PortsInput {
  cache: CacheStore;
  log: { warn(obj: unknown, msg?: string): void };
  jobs?: JobEnqueuer;
  rt?: RealtimePublisher;
}

const NO_REALTIME: RealtimePublisher = { emitEvents: () => {}, pushPrintJob: () => {} };

export function buildPorts(o: PortsInput): GatewayPorts {
  return {
    cache: o.cache,
    rt: o.rt ?? NO_REALTIME,
    jobs: {
      async send(queue, data, opts) {
        if (!o.jobs) return undefined;
        try {
          return await o.jobs.send(queue, data, opts);
        } catch (e) {
          // Name only: a driver message can carry connection details.
          o.log.warn({ queue, err: e instanceof Error ? e.name : typeof e }, 'job send failed; the outbox sweep re-enqueues it');
          return undefined;
        }
      },
    },
  };
}
