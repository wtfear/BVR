// The Fastify app factory (C2 §4.1 L196). Everything the app touches is injected, so tests build it over a
// throwaway database with captured logs, and server.ts (2.16) builds it over the real pools.
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import websocket from '@fastify/websocket';
import { uuidv7 } from 'uuidv7';
import type { DB, Kysely } from '@bvr/db';
import type { ApiConfig } from './config.js';
import { ApiError, errorKind, registerErrorHandling } from './plugins/errorHandler.js';
import { registerHealthRoutes } from './routes/health.js';
import { createRegistry, routePolicy, type AuthenticateStaff } from './registry.js';
import { clientIp } from './plugins/clientIp.js';
import { createStaffAuth, type Semaphore } from './plugins/auth.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerDeviceRoutes } from './routes/devices.js';
import { registerStoreRoutes } from './routes/store.js';
import { registerCheckoutRoutes } from './routes/checkout.js';
import { registerPaymentRoutes } from './routes/payments.js';
import { registerWebhookRoutes } from './routes/webhooks.js';
import { registerWaWebhookRoutes } from './routes/waWebhook.js';
import { registerDevRoutes } from './routes/dev.js';
import { registerOrderRoutes } from './routes/orders.js';
import { registerCustomerRoutes } from './routes/customer.js';
import { registerStaffOrderRoutes } from './routes/staffOrders.js';
import { registerRiderRoutes } from './routes/riders.js';
import { registerAssignmentRoutes } from './routes/assignments.js';
import { registerRefundRoutes } from './routes/refunds.js';
import { registerMenuAvailabilityRoutes } from './routes/menuAvailability.js';
import { registerAdminMenuRoutes } from './routes/adminMenu.js';
import { registerAdminZoneRoutes } from './routes/adminZones.js';
import { registerAdminStoreRoutes } from './routes/adminStore.js';
import { registerAdminStaffRoutes } from './routes/adminStaff.js';
import { registerAdminSettingsRoutes } from './routes/adminSettings.js';
import { registerAdminReportRoutes } from './routes/adminReports.js';
import { registerAdminCustomerRoutes } from './routes/adminCustomers.js';
import { registerAdminCouponRoutes } from './routes/adminCoupons.js';
import { registerAdminDishOfferRoutes } from './routes/adminDishOffers.js';
import { LocalMedia } from './adapters/media.js';
import { registerPrintAgentRoute } from './routes/printAgent.js';
import { createPrintHub, MAX_FRAME_BYTES, type PrintHub, type PrintHubTimings } from './realtime/printWssHub.js';
import type { StaffEventSink } from './realtime/staffEvents.js';
import { createSseHub, type SseHub, type SseHubTimings } from './realtime/sseHub.js';
import { registerStreamRoute } from './routes/stream.js';
import { createReauthStore } from './customer/reauthStore.js';
import { createReconciler, type ReconResult } from './workers/cfRecon.js';
import { createWaDispatcher } from './workers/waDispatch.js';
import { createRefundWorker, type RefundJob } from './workers/cfRefund.js';
import { createSlaTimers } from './workers/slaTimers.js';
import { createMaintenance, type Maintenance } from './workers/maintenance.js';
import { createOverlay, type Overlay } from './realtime/overlay.js';
import { MockWhatsApp } from './adapters/whatsapp.js';
import type { OutboxStatus } from '@bvr/contracts';
import { custSessMinter, orderSessMinter } from './plugins/customerSessions.js';
import { secretKeys, type JobEnqueuer, type RealtimePublisher } from '@bvr/fsm';
import { CacheStore } from './cache/store.js';
import { createSlipRenderer } from './print/layouts.js';
import { buildPorts } from './ports.js';
import { buildAdapters, type Adapters } from './adapters/index.js';
import type { BridgeDeps } from './bridge.js';

export interface AppDeps {
  config: ApiConfig;
  db: Kysely<DB>;
  /** Flipped by the SIGTERM drain (C2:L474); readyz answers 503 from then on. */
  isShuttingDown?: () => boolean;
  /** Test override of the staff credential check; default: the ngr_staff_at JWT (plugins/auth.ts). */
  authenticateStaff?: AuthenticateStaff;
  /** Business clock in epoch ms (JWT expiry, refresh grace, login lockout). Default Date.now. */
  now?: () => number;
  /** Test hook: how a login that skips Argon2 waits. */
  authDelay?: (ms: number) => Promise<void>;
  /** Test hook: the Argon2 Semaphore (default 2 running, 4 waiting, 1.5 s), so a test can hold it full. */
  argonSlots?: Semaphore;
  /** Rows per batch of the nightly purge (BD-86 d); tests use a small one. */
  maintenanceBatch?: number;
  /** pg-boss enqueuer (server.ts, 2.16); absent = jobs dropped (the outbox sweep recovers). */
  jobs?: JobEnqueuer;
  /** Test override: where staff events (PRINTER_HEALTH, KOT_PRINT_ALERT, …) go instead of the SSE hub. */
  staffEvents?: StaffEventSink;
  /** Test override of the SSE heartbeat and session re-check times. */
  sse?: SseHubTimings;
  /** Test override of the print socket's ping, pong and ACK times. */
  printHub?: PrintHubTimings;
  /** Cashfree / WhatsApp / Turnstile; default from config (mocks in dev, BD-65). */
  adapters?: Adapters;
  /**
   * Test seam, default true: false leaves the Group A–G business routes unregistered so registry, rate-limit and
   * CSRF tests can mount stub handlers on those manifest numbers. Auth, device and health routes always register.
   */
  businessRoutes?: boolean;
  /** Tests capture log lines here; production writes to stdout. */
  logStream?: { write(line: string): void };
}

declare module 'fastify' {
  interface FastifyInstance {
    commandDeps: BridgeDeps; cache: CacheStore; adapters: Adapters; printHub: PrintHub; sseHub: SseHub;
    /** cf-recon for one attempt (worker jobs and the #12 live sync; BD-69). */
    reconcileAttempt(attemptId: string): Promise<ReconResult>;
    /** wa-dispatch for one outbox row (BD-80). */
    dispatchWa(outboxId: string): Promise<OutboxStatus | 'NONE'>;
    /** cf-refund for one refund; returns its status, or NONE (BD-81). */
    runRefundJob(job: RefundJob): Promise<string>;
    /** One round of sla-timers (BD-81). */
    slaTick(): Promise<void>;
    maintenance: Maintenance;
    overlay: Overlay;
  }
}

/** Exactly C2:L579. Fastify's default request serializer logs no headers; these are defence in depth. */
export const REDACT_PATHS = ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]', '*.pin', '*.delivery_pin', '*.otp',
  '*.otp_ciphertext', '*.token_hash', '*.password', '*.utr', '*.customer_phone_e164', '*.phone_e164', '*.recipient_phone', '*.delivery_address_json'];

/**
 * JSON bodies are small (the largest one, the #64 menu import, has its own limit); 64 KiB
 * bounds parse cost per request. Recorded in BD-60.
 */
export const JSON_BODY_LIMIT = 64 * 1024;

/** `?t=<status_token>` is a bearer secret (G2) and other query values may be personal: log names, not values. */
export function redactUrl(url: string): string {
  const q = url.indexOf('?');
  if (q < 0) return url;
  const names = url.slice(q + 1).split('&').filter(Boolean).map((p) => `${p.split('=')[0]}=[REDACTED]`);
  return `${url.slice(0, q)}?${names.join('&')}`;
}

/** Development only: the photos LocalMedia stored, where MEDIA_PUBLIC_BASE_URL points (DX:L80). R2 serves them in production. */
function serveDevMedia(app: FastifyInstance, media: LocalMedia): void {
  app.get<{ Params: { file: string } }>('/dev-media/menu/:file', async (req, reply) => {
    const bytes = req.params.file.endsWith('.webp') ? await media.read(`menu/${req.params.file}`) : null;
    if (bytes === null) throw new ApiError('NOT_FOUND');
    return reply.type('image/webp').header('x-content-type-options', 'nosniff').send(bytes);
  });
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: deps.config.LOG_LEVEL,
      redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
      serializers: {
        req: (req: FastifyRequest) => ({ method: req.method, url: redactUrl(req.url), remoteAddress: clientIp(req) }),
      },
      ...(deps.logStream ? { stream: deps.logStream } : {}),
    },
    genReqId: () => uuidv7(),
    requestIdHeader: false, // never trust a client-chosen id (log/trace injection)
    bodyLimit: JSON_BODY_LIMIT,
    onProtoPoisoning: 'error',
    onConstructorPoisoning: 'error',
  });

  // Only application/json is parsed. Fastify also parses text/plain by default, which a cross-site form can send
  // without a CORS preflight; removing it turns that into 415 UNSUPPORTED_CONTENT_TYPE (BD-60c). Multipart is
  // parsed only when a handler asks (#63), and the registry refuses it on every other route before that.
  app.removeContentTypeParser('text/plain');

  app.addHook('onRequest', async (req, reply) => { void reply.header('x-request-id', req.id); });
  registerErrorHandling(app);
  // Rate limits are per route, built by the registry from the manifest cells (global: false).
  await app.register(rateLimit, { global: false });
  await app.register(multipart);
  await app.register(cookie); // parses Cookie in onRequest, before the registry's per-route hooks
  // permessage-deflate stays off (ws default): frames are small and a compressed bomb is one less thing to bound
  await app.register(websocket, {
    options: { maxPayload: MAX_FRAME_BYTES },
    preClose: function (done) { app.printHub.close(); this.websocketServer.close(() => done()); },
    // ws has already started the right close (1009, 1002, …) for a protocol error; only our own failure needs one
    errorHandler: (err, socket, req) => { req.log.warn({ error: errorKind(err) }, 'websocket error'); if (socket.readyState === 1) socket.close(1011); },
  });
  app.decorateRequest('staff', null);
  app.decorateRequest('idempotencyKey', null);
  app.decorate('adapters', deps.adapters ?? buildAdapters(deps.config));
  const staffAuth = createStaffAuth({
    db: deps.db, config: deps.config, now: deps.now ?? Date.now, whatsapp: app.adapters.whatsapp, ...(deps.authDelay ? { delay: deps.authDelay } : {}), ...(deps.argonSlots ? { slots: deps.argonSlots } : {}),
  });
  app.decorate('staffAuth', staffAuth);
  app.decorate('bvrRoutes', createRegistry(app, { appOrigin: deps.config.APP_ORIGIN, authenticateStaff: deps.authenticateStaff ?? staffAuth.authenticate }));
  registerAuthRoutes(app.bvrRoutes, staffAuth);
  registerDeviceRoutes(app.bvrRoutes, { db: deps.db, auth: staffAuth, now: deps.now ?? Date.now });
  const cache = new CacheStore();
  app.decorate('cache', cache);
  const sseHub = createSseHub({ db: deps.db, auth: staffAuth, log: app.log, maxConnections: routePolicy(83).rate.maxConnections!, ...(deps.sse ? { timings: deps.sse } : {}) });
  app.decorate('sseHub', sseHub);
  app.addHook('preClose', async () => { sseHub.close(); });
  const staffEvents = deps.staffEvents ?? sseHub;
  const overlay = createOverlay({ db: deps.db, send: (f) => printHub.broadcast(f), online: () => printHub.online(), now: deps.now ?? Date.now, log: app.log });
  app.decorate('overlay', overlay);
  app.addHook('onClose', () => overlay.idle());
  const printHub: PrintHub = createPrintHub({
    overlay,
    db: deps.db, ports: () => app.commandDeps.ports, events: staffEvents, log: app.log, maxConnections: routePolicy(84).rate.maxConnections!,
    ...(deps.printHub ? { timings: deps.printHub } : {}),
  });
  app.decorate('printHub', printHub);
  const rt: RealtimePublisher = { emitEvents: (e) => { sseHub.emitEvents(e); overlay.sync(); }, pushPrintJob: (id) => printHub.pushPrintJob(id) };
  app.decorate('commandDeps', {
    db: deps.db,
    ports: buildPorts({ cache, log: app.log, rt, ...(deps.jobs ? { jobs: deps.jobs } : {}) }),
    exec: { keys: secretKeys(deps.config.OTP_ENC_KEY, deps.config.OTP_ENC_KEY_PREV ?? null), slips: createSlipRenderer({ supportHost: new URL(deps.config.APP_ORIGIN).host }) },
    minters: { ngr_order_sess: orderSessMinter(deps.db), ngr_cust_sess: custSessMinter(deps.db) }, // BD-68
  });
  app.decorate('reconcileAttempt', createReconciler({ db: deps.db, bridge: app.commandDeps, cashfree: app.adapters.cashfree, now: deps.now ?? Date.now }));
  app.decorate('dispatchWa', createWaDispatcher({
    db: deps.db, ports: app.commandDeps.ports, keys: app.commandDeps.exec.keys, whatsapp: app.adapters.whatsapp, events: staffEvents, now: deps.now ?? Date.now, log: app.log,
  }));
  const refundDeps = { db: deps.db, bridge: app.commandDeps, events: staffEvents, now: deps.now ?? Date.now };
  app.decorate('runRefundJob', createRefundWorker({ ...refundDeps, cashfree: app.adapters.cashfree, log: app.log }));
  app.decorate('slaTick', createSlaTimers({ ...refundDeps, overlay, log: app.log }));
  app.decorate('maintenance', createMaintenance({ db: deps.db, ports: app.commandDeps.ports, now: deps.now ?? Date.now, log: app.log, ...(deps.maintenanceBatch ? { batch: deps.maintenanceBatch } : {}) }));
  registerHealthRoutes(app.bvrRoutes, { db: deps.db, isShuttingDown: deps.isShuttingDown ?? (() => false) });
  if (deps.businessRoutes !== false) {
    registerStoreRoutes(app.bvrRoutes, { db: deps.db, now: deps.now ?? Date.now });
    registerCheckoutRoutes(app.bvrRoutes, { db: deps.db, bridge: app.commandDeps, adapters: app.adapters, now: deps.now ?? Date.now });
    registerPaymentRoutes(app.bvrRoutes, { db: deps.db, bridge: app.commandDeps, adapters: app.adapters, now: deps.now ?? Date.now, reconcile: (id) => app.reconcileAttempt(id) });
    registerOrderRoutes(app.bvrRoutes, { db: deps.db, keys: app.commandDeps.exec.keys });
    registerCustomerRoutes(app.bvrRoutes, { db: deps.db, adapters: app.adapters, reauth: createReauthStore({ keys: app.commandDeps.exec.keys, now: deps.now ?? Date.now }) });
    registerStaffOrderRoutes(app.bvrRoutes, { db: deps.db, bridge: app.commandDeps, events: staffEvents });
    registerRiderRoutes(app.bvrRoutes, { db: deps.db, bridge: app.commandDeps, events: staffEvents });
    registerRefundRoutes(app.bvrRoutes, { ...refundDeps, adapters: app.adapters });
    registerAssignmentRoutes(app.bvrRoutes, { db: deps.db, bridge: app.commandDeps, adapters: app.adapters, now: deps.now ?? Date.now, reconcile: (id) => app.reconcileAttempt(id),
      qrMode: deps.config.CASHFREE_DOORSTEP_QR_MODE, appOrigin: deps.config.APP_ORIGIN });
    registerMenuAvailabilityRoutes(app.bvrRoutes, { db: deps.db, events: staffEvents });
    registerAdminMenuRoutes(app.bvrRoutes, { db: deps.db, bridge: app.commandDeps, events: staffEvents, media: app.adapters.media });
    registerAdminZoneRoutes(app.bvrRoutes, { db: deps.db });
    registerAdminStoreRoutes(app.bvrRoutes, { db: deps.db, events: staffEvents, now: deps.now ?? Date.now });
    registerAdminStaffRoutes(app.bvrRoutes, { db: deps.db, auth: staffAuth, events: staffEvents, now: deps.now ?? Date.now });
    registerAdminSettingsRoutes(app.bvrRoutes, { db: deps.db, printHub });
    registerAdminReportRoutes(app.bvrRoutes, { db: deps.db, now: deps.now ?? Date.now, printHub, cacheKeys: () => cache.keys(), bossAttached: deps.jobs !== undefined });
    registerAdminCustomerRoutes(app.bvrRoutes, { db: deps.db, ports: app.commandDeps.ports });
    registerAdminCouponRoutes(app.bvrRoutes, { db: deps.db }); // BD-159
    registerAdminDishOfferRoutes(app.bvrRoutes, { db: deps.db }); // BD-160
    registerPrintAgentRoute(app.bvrRoutes, printHub);
    registerStreamRoute(app.bvrRoutes, sseHub);
    registerWebhookRoutes(app.bvrRoutes, { db: deps.db, bridge: app.commandDeps, adapters: app.adapters, events: staffEvents, clientSecret: deps.config.CASHFREE_CLIENT_SECRET, closeFailedDoorstep: deps.config.CASHFREE_DOORSTEP_QR_MODE === 'hosted_url', now: deps.now ?? Date.now });
    registerWaWebhookRoutes(app.bvrRoutes, {
      db: deps.db, ports: () => app.commandDeps.ports, appSecret: deps.config.META_WA_APP_SECRET, verifyToken: deps.config.META_WEBHOOK_VERIFY_TOKEN,
      events: staffEvents, now: deps.now ?? Date.now, log: app.log,
    });
    if (deps.config.NODE_ENV !== 'production' && app.adapters.whatsapp instanceof MockWhatsApp) registerDevRoutes(app.bvrRoutes, app.adapters.whatsapp);
    if (deps.config.NODE_ENV !== 'production' && app.adapters.media instanceof LocalMedia) serveDevMedia(app, app.adapters.media);
  }
  return app;
}
