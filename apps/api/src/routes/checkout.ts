// Checkout routes #4–#6 (API §4.1 L138–L140; C1 SM1 L170–L175; Slice 2.6a, BD-67). Every state change is an SM1
// command through the bridge. A request that needs several transitions (EDIT_BACK walks, CART → DETAILS →
// ADDRESS_CHECK → PAYMENT_METHOD) runs them as separate transactions: each event appends its own state event last
// (BD-07a), so two commands cannot share one. Every intermediate state is one C1 allows a customer to sit in, and
// a request that finds a session left in ADDRESS_CHECK (crash or STORE_CLOSED between steps) finishes that check
// first. Business time (store hours) is the injected clock; session expiry is the database clock, like the sweep.
import { createHash } from 'node:crypto';
import { uuidv7 } from 'uuidv7';
import { sql, type DB, type Kysely } from '@bvr/db';
import {
  CartBodySchema, DetailsBodySchema, EmptyBodySchema, SessionIdParamsSchema,
  type CheckoutSessionStatus, type CheckoutSummary, type DetailsResponse,
} from '@bvr/contracts';
import { cleanAddressWords, computeEta, GatewayError, sanitizeFreeText, type Command, type CommandData, type ExecResult, type Facts } from '@bvr/fsm';
import type { Registry } from '../registry.js';
import type { Adapters } from '../adapters/index.js';
import { clientIp } from '../plugins/clientIp.js';
import { commandPlain, type BridgeDeps } from '../bridge.js';
import { ApiError } from '../plugins/errorHandler.js';
import {
  activeKotCount, activeZones, cartFees, checkZone, currentMenuVersion, lookupCart, onlinePricing, priceLines, publicLine, storeNow, zoneById, zoneFees,
  type PricedLine, type ZoneCheck, type ZoneRow,
} from '../checkout/catalog.js';

interface SessionRow {
  status: CheckoutSessionStatus; expired: boolean; expires_at: Date; zone_id: string | null; menu_version: number;
  cart_snapshot_json: unknown; delivery_addr_json: Record<string, unknown> | null; special_instructions: string | null;
}

/** Cart edits walk EDIT_BACK (C1:L184) down to MENU first; a session paying or locked is not editable. */
const CART_EDITABLE: ReadonlySet<string> = new Set(['MENU', 'CART', 'DETAILS', 'PAYMENT_METHOD', 'COD_OTP_PENDING']);
const DETAILS_FROM: ReadonlySet<string> = new Set(['CART', 'DETAILS', 'ADDRESS_CHECK', 'PAYMENT_METHOD', 'COD_OTP_PENDING']);
const MAX_STEPS = 6; // the longest walk is COD_OTP_PENDING → PAYMENT_METHOD → DETAILS → CART → MENU (+ one command)

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export function registerCheckoutRoutes(routes: Registry, deps: { db: Kysely<DB>; bridge: BridgeDeps; adapters: Pick<Adapters, 'turnstile'>; now: () => number }): void {
  const { db, bridge } = deps;

  async function load(sid: string): Promise<SessionRow | undefined> {
    return (await sql<SessionRow>`
      SELECT status, expires_at <= now() AS expired, expires_at, zone_id::text AS zone_id, menu_version, cart_snapshot_json, delivery_addr_json, special_instructions
        FROM checkout_sessions WHERE id = ${sid}::uuid`.execute(db)).rows[0];
  }
  /** 404 for an unknown session, 410 SESSION_EXPIRED once it is past expires_at or ABANDONED (C1:L185). */
  async function live(sid: string): Promise<SessionRow> {
    const s = await load(sid);
    if (!s) throw new ApiError('NOT_FOUND');
    if (s.expired || s.status === 'ABANDONED') throw new ApiError('SESSION_EXPIRED');
    return s;
  }

  /** One SM1 command in its own transaction; a refusal or RESPOND becomes the route's error. */
  async function step(sid: string, event: string, o: { data?: CommandData; facts?: Facts; actor?: 'CUSTOMER' | 'SYSTEM' } = {}): Promise<ExecResult> {
    const cmd: Command = { machine: 'checkout', id: sid, event, actor: o.actor ?? 'CUSTOMER', ...(o.data ? { data: o.data } : {}), ...(o.facts ? { facts: o.facts } : {}) };
    try {
      const out = await commandPlain(bridge, cmd, async (r) => ({ status: 200, body: r }));
      if ('error' in out) throw new ApiError(out.error.code, out.error.details ? { details: out.error.details } : {});
      return out.body as ExecResult;
    } catch (e) {
      // the expiry sweep (or another tab) may have moved the session underneath this request
      if (e instanceof ApiError || e instanceof GatewayError) {
        const s = await load(sid);
        if (s && (s.expired || s.status === 'ABANDONED')) throw new ApiError('SESSION_EXPIRED');
      }
      throw e;
    }
  }
  async function walkBack(sid: string, from: string, to: CheckoutSessionStatus): Promise<void> {
    let st = from;
    for (let i = 0; st !== to; i++) {
      if (i >= MAX_STEPS) throw new Error(`walkBack: no EDIT_BACK path from ${from} to ${to}`);
      st = (await step(sid, 'EDIT_BACK')).status;
    }
  }

  const storedLines = (s: SessionRow): PricedLine[] => (Array.isArray(s.cart_snapshot_json) ? (s.cart_snapshot_json as PricedLine[]) : []);

  async function etaFor(lines: readonly PricedLine[], zone: ZoneRow | undefined) {
    const travel = zone?.est_delivery_min ?? (await activeZones(db))[0]?.est_delivery_min ?? null;
    return computeEta({ prepTimesMin: lines.map((l) => l.prep_time_min), activeKotCount: await activeKotCount(db), zoneTravelMin: travel });
  }

  /** The stock pre-check names the unavailable variants (PRD §3.3); the machine guard repeats it under lock. */
  async function stockCheck(lines: readonly PricedLine[]): Promise<void> {
    const look = await lookupCart(db, lines.map((l) => ({ variant_id: l.variant_id, qty: l.qty })));
    if (!look.ok && look.code === 'ITEM_OUT_OF_STOCK') throw new ApiError('ITEM_OUT_OF_STOCK', { details: { unavailable_variant_ids: look.unavailable } });
    if (!look.ok) throw new ApiError('ITEM_OUT_OF_STOCK', { details: { unavailable_variant_ids: look.unknown } });
  }

  async function boundary(sid: string, z: ZoneCheck): Promise<ExecResult> {
    if (z.zone === null) return step(sid, 'BOUNDARY_FAILED', { actor: 'SYSTEM', facts: { insideZone: false, manualVerifyAllowed: false } });
    const store = (await storeNow(db, deps.now())).state;
    return step(sid, 'BOUNDARY_PASSED', { actor: 'SYSTEM', data: { zoneId: z.zone.id }, facts: { insideZone: z.insideZone, manualVerifyAllowed: z.manualVerifyAllowed, store } });
  }

  // ---------------------------------------------------------------------------------------------- #4

  routes.register(4, { handler: async (req, reply) => {
    EmptyBodySchema.parse(req.body ?? {});
    const mv = await currentMenuVersion(db);
    const out = await commandPlain(bridge, { machine: 'checkout', id: null, event: 'QR_SCANNED', actor: 'CUSTOMER', data: { menuVersion: mv } },
      async (r) => ({ status: 201, body: r.id }));
    if ('error' in out) throw new ApiError(out.error.code);
    const sid = out.body as string;
    const s = (await load(sid))!;
    return reply.code(201).send({ session_id: sid, status: 'MENU', menu_version: s.menu_version, expires_at: s.expires_at.toISOString() });
  } });

  // ---------------------------------------------------------------------------------------------- #5

  routes.register(5, { handler: async (req): Promise<CheckoutSummary> => {
    const { sid } = SessionIdParamsSchema.parse(req.params);
    const body = CartBodySchema.parse(req.body);
    const s = await live(sid);
    if (!CART_EDITABLE.has(s.status)) throw new ApiError('INVALID_STATE_TRANSITION', { details: { reason: s.status } });
    const mv = await currentMenuVersion(db); // read before the prices: a change in between shows as PRICE_OR_ZONE_CHANGED later
    // BD-143: each dish note cleaned like the order note; a note that is only spaces is no note
    const look = await lookupCart(db, body.items.map((x) => ({ variant_id: x.variant_id, qty: x.qty, note: x.note === undefined ? null : sanitizeFreeText(x.note) || null })));
    if (!look.ok && look.code === 'ITEM_OUT_OF_STOCK') throw new ApiError('ITEM_OUT_OF_STOCK', { details: { unavailable_variant_ids: look.unavailable } });
    if (!look.ok) throw new ApiError('VALIDATION_ERROR', { details: { reason: 'UNKNOWN_VARIANT' } });
    const zone = s.zone_id ? await zoneById(db, s.zone_id) : undefined;
    const fees = zone ? zoneFees(zone) : cartFees(await activeZones(db));
    const p = await priceLines(db, look.lines, fees);
    if (!p.ok) throw new ApiError(p.code, { details: p.details });
    const online = await onlinePricing(db, look.lines, fees, deps.now()); // BD-160 g
    const note = body.special_instructions === undefined ? undefined : sanitizeFreeText(body.special_instructions) || null;
    await walkBack(sid, s.status, 'MENU');
    const r = await step(sid, 'UPDATE_CART', { data: { cart: look.lines, menuVersion: mv, ...(note === undefined ? {} : { specialInstructions: note }) } });
    const now = (await load(sid))!;
    const eta = await etaFor(look.lines, zone);
    return {
      session_id: sid, status: r.status, menu_version: now.menu_version, lines: look.lines.map(publicLine), special_instructions: now.special_instructions,
      zone_id: zone?.id ?? null, pricing: p.breakdown, ...(online ? { online_pricing: online } : {}), eta_min: eta.etaMin, eta_label: eta.rangeLabel, expires_at: now.expires_at.toISOString(),
    };
  } });

  // ---------------------------------------------------------------------------------------------- #6

  routes.register(6, { handler: async (req): Promise<DetailsResponse> => {
    const { sid } = SessionIdParamsSchema.parse(req.params);
    const body = DetailsBodySchema.parse(req.body);
    const a = body.address;
    // BD-138 f: with a map pin the words are optional (a missing area becomes "Map pin"); without one, the PRD minimums
    const words = cleanAddressWords(a, a.lat !== undefined && a.lng !== undefined);
    const clean = { customer_name: sanitizeFreeText(body.customer_name), ...(words ?? { house_no: '', colony_or_street: '', landmark: '', area_tag: '' }) };
    // BD-R20: a token sent is checked before anything is read or written; fail closed (an unreachable check is a failure)
    if (body.turnstile_token !== undefined && !(await deps.adapters.turnstile.verify(body.turnstile_token, clientIp(req)).catch(() => false))) {
      throw new ApiError('TURNSTILE_FAILED');
    }
    if (clean.customer_name.length < 1 || words === null) {
      throw new ApiError('VALIDATION_ERROR', { details: { reason: 'BLANK_AFTER_SANITIZING' } });
    }
    let s = await live(sid);
    if (!DETAILS_FROM.has(s.status)) throw new ApiError('INVALID_STATE_TRANSITION', { details: { reason: s.status } });
    const blocked = (await sql<{ b: boolean }>`SELECT is_blocked AS b FROM customers WHERE phone_e164 = ${body.phone}`.execute(db)).rows[0]?.b === true;
    if (blocked) throw new ApiError('CUSTOMER_BLOCKED');

    const zones = await activeZones(db);
    const pin = a.lat !== undefined && a.lng !== undefined ? { lat: a.lat, lng: a.lng } : null;
    const z = checkZone(zones, pin);
    const lines = storedLines(s);
    let pricing: DetailsResponse['pricing'] | null = null;
    let online: DetailsResponse['online_pricing'];
    if (z.zone !== null) {
      const p = await priceLines(db, lines, zoneFees(z.zone));
      if (!p.ok) throw new ApiError(p.code, { details: p.details });
      pricing = p.breakdown;
      online = await onlinePricing(db, lines, zoneFees(z.zone), deps.now()); // BD-160 g
    }

    // a session left between SUBMIT_DETAILS and the boundary check: finish it on the address it stored
    if (s.status === 'ADDRESS_CHECK') {
      const st = s.delivery_addr_json ?? {};
      const lat = st['lat'], lng = st['lng'];
      await boundary(sid, checkZone(zones, typeof lat === 'number' && typeof lng === 'number' ? { lat, lng } : null)).catch((e: unknown) => {
        if (e instanceof ApiError && e.code === 'OUT_OF_DELIVERY_ZONE') return; // back in DETAILS: carry on with the new body
        throw e;
      });
      s = await live(sid);
    }
    if (s.status === 'PAYMENT_METHOD' || s.status === 'COD_OTP_PENDING') await walkBack(sid, s.status, 'DETAILS');
    if (s.status === 'CART') {
      await stockCheck(lines);
      await step(sid, 'PROCEED_DETAILS', { facts: { store: (await storeNow(db, deps.now())).state, stockValid: true } });
    }
    const address = {
      id: uuidv7(), label: a.label, house_no: clean.house_no, colony_or_street: clean.colony_or_street, landmark: clean.landmark, area_tag: clean.area_tag,
      ...(z.zone ? { zone_id: z.zone.id } : {}), ...(pin ?? {}),
    };
    await step(sid, 'SUBMIT_DETAILS', {
      facts: { dpdpConsent: body.dpdp_consent },
      data: { customerName: clean.customer_name, phone: body.phone, address, dpdpConsentVersion: body.dpdp_consent_version },
    });
    await boundary(sid, z); // OUT_OF_DELIVERY_ZONE (RESPOND, session back in DETAILS) or PAYMENT_METHOD
    if (z.zone === null || pricing === null) throw new Error('details: boundary passed without a zone');

    // RT-07 / AT-07: the answer depends on the cookie only, never on what the database knows about the phone.
    const tok = req.cookies['ngr_cust_sess'];
    const unlocked = typeof tok === 'string' && tok.length > 0 && tok.length <= 256 && (await sql<{ ok: boolean }>`
      SELECT true AS ok FROM customer_sessions s JOIN customers c ON c.id = s.customer_id
       WHERE s.token_hash = ${sha256(tok)} AND s.revoked_at IS NULL AND s.expires_at > now() AND s.phone_e164 = ${body.phone}
         AND c.delivered_orders_count >= 1 AND NOT c.is_blocked AND c.anonymized_at IS NULL`.execute(db)).rows.length > 0;
    return { status: 'PAYMENT_METHOD', zone_id: z.zone.id, area_tag: clean.area_tag, pricing, ...(online ? { online_pricing: online } : {}), cod_unlocked_via_cookie: unlocked };
  } });
}
