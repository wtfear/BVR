import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const ROOT_DIR = process.cwd();
const OUT_DIR = path.resolve(ROOT_DIR, 'qa-screenshots');
const BASE_URL = 'http://127.0.0.1:4173';

const UUID_ZONE_1 = '44444444-4444-4444-8444-444444444401';
const UUID_ZONE_2 = '44444444-4444-4444-8444-444444444402';
const UUID_SID = '11111111-1111-4111-8111-111111111111';
const UUID_AID = '22222222-2222-4222-8222-222222222222';
const UUID_ORDER_CUST = '33333333-3333-4333-8333-333333333333';
const UUID_VAR_HALF = '55555555-5555-4555-8555-555555555501';
const UUID_VAR_FULL = '55555555-5555-4555-8555-555555555502';
const UUID_VAR_FAMILY = '55555555-5555-4555-8555-555555555503';
const UUID_VAR_PARTY1 = '55555555-5555-4555-8555-555555555511';
const UUID_VAR_PARTY2 = '55555555-5555-4555-8555-555555555512';
const UUID_VAR_PARTY3 = '55555555-5555-4555-8555-555555555513';
const UUID_VAR_PARTY4 = '55555555-5555-4555-8555-555555555514';
const UUID_VAR_PANEER = '55555555-5555-4555-8555-555555555521';

fs.mkdirSync(OUT_DIR, { recursive: true });

function startPreviewServer() {
  const viteBin = path.resolve(ROOT_DIR, 'node_modules', 'vite', 'bin', 'vite.js');
  const child = spawn(process.execPath, [viteBin, 'preview', '--port', '4173', '--host', '127.0.0.1', '--strictPort'], {
    cwd: ROOT_DIR,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return child;
}

async function waitForServer(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Preview server at ${url} did not respond within ${timeoutMs}ms`);
}

function makeMockState() {
  const nowIso = new Date().toISOString();
  const tenMinAgoIso = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const fourMinAgoIso = new Date(Date.now() - 4 * 60 * 1000).toISOString();
  const expiresIso = new Date(Date.now() + 9 * 60 * 1000).toISOString();

  return {
    storeClosed: false,
    staffRole: 'COUNTER',
    includeKdsCancel: false,
    deliveryModalPhase: 'cod_qr', // 'cod_qr' | 'pin_otp'
    counterOrders: [
      {
        id: 'ord-new-1',
        display_code: 'NLG-261213-101',
        area_tag: 'Ramagiri',
        status: 'ORDER_PLACED',
        version: 1,
        kitchen_mode_snapshot: 'PRINTER_KOT',
        kot_emergency_flagged: false,
        created_at: fourMinAgoIso,
        updated_at: fourMinAgoIso,
        kot_printed_at: null,
        kds_cancel_acked_at: null,
        special_instructions: 'Extra mirchi ka salan and double raita please.',
        exception_reasons: [],
        payment_mode: 'PREPAID',
        delivered_at: null,
        failure_fault_class: null,
        refund_eligibility: null,
        customer: {
          name: 'Srinivas Rao',
          phone_e164: '+919848011223',
          address: { house_no: '4-2-118', colony_or_street: 'Ramagiri Main Road', landmark: 'Near SBI' },
        },
        items: [
          { name: 'Chicken Dum Biryani', name_te: 'చికెన్ దమ్ బిర్యానీ', variant_label: 'Full', variant_label_te: 'ఫుల్', diet_type: 'NON_VEG', qty: 2, unit_price_paise: 29900, line_total_paise: 59800 },
        ],
        pricing: { subtotal_paise: 59800, packaging_fee_paise: 0, delivery_fee_paise: 0, taxable_value_paise: 56952, cgst_paise: 1424, sgst_paise: 1424, round_off_paise: 0, total_paise: 59800, gst_mode: 'INCLUSIVE' },
        assignment: null,
        cod: null,
        refund: null,
        print_jobs: [],
      },
      {
        id: 'ord-prep-1',
        display_code: 'NLG-261213-102',
        area_tag: 'Clock Tower',
        status: 'KOT_PREPARING',
        version: 3,
        kitchen_mode_snapshot: 'PRINTER_KOT',
        kot_emergency_flagged: false,
        created_at: tenMinAgoIso,
        updated_at: fourMinAgoIso,
        kot_printed_at: null,
        kds_cancel_acked_at: null,
        special_instructions: 'Less spicy.',
        exception_reasons: [],
        payment_mode: 'COD',
        delivered_at: null,
        failure_fault_class: null,
        refund_eligibility: null,
        customer: {
          name: 'Lakshmi Devi',
          phone_e164: '+919848055667',
          address: { house_no: '7-1-44', colony_or_street: 'Clock Tower Circle', landmark: 'Opposite Park' },
        },
        items: [
          { name: 'Paneer Dum Biryani', name_te: 'పనీర్ దమ్ బిర్యానీ', variant_label: 'Full', variant_label_te: 'ఫుల్', diet_type: 'VEG', qty: 1, unit_price_paise: 24900, line_total_paise: 24900 },
        ],
        pricing: { subtotal_paise: 24900, packaging_fee_paise: 1500, delivery_fee_paise: 2500, taxable_value_paise: 27524, cgst_paise: 688, sgst_paise: 688, round_off_paise: 0, total_paise: 28900, gst_mode: 'INCLUSIVE' },
        assignment: null,
        cod: { status: 'UNCOLLECTED', expected_paise: 28900 },
        refund: null,
        print_jobs: [],
      },
      {
        id: 'ord-disp-1',
        display_code: 'NLG-261213-103',
        area_tag: 'Sagar Road',
        status: 'DISPATCHED',
        version: 5,
        kitchen_mode_snapshot: 'PRINTER_KOT',
        kot_emergency_flagged: false,
        created_at: tenMinAgoIso,
        updated_at: nowIso,
        kot_printed_at: tenMinAgoIso,
        kds_cancel_acked_at: null,
        special_instructions: null,
        exception_reasons: [],
        payment_mode: 'COD',
        delivered_at: null,
        failure_fault_class: null,
        refund_eligibility: null,
        customer: {
          name: 'Venkatesh Goud',
          phone_e164: '+919848077889',
          address: { house_no: '12-4-9', colony_or_street: 'Sagar Road', landmark: 'Near Petrol Bunk' },
        },
        items: [
          { name: 'Chicken Dum Biryani', name_te: 'చికెన్ దమ్ బిర్యానీ', variant_label: 'Family Pack', variant_label_te: 'ఫ్యామిలీ ప్యాక్', diet_type: 'NON_VEG', qty: 1, unit_price_paise: 54900, line_total_paise: 54900 },
        ],
        pricing: { subtotal_paise: 54900, packaging_fee_paise: 0, delivery_fee_paise: 0, taxable_value_paise: 52286, cgst_paise: 1307, sgst_paise: 1307, round_off_paise: 0, total_paise: 54900, gst_mode: 'INCLUSIVE' },
        assignment: { id: 'asg-disp-1', status: 'ASSIGNED', version: 4, rider_id: 'r-1', rider_name: 'Raju', rider_phone_e164: '+919900001122', otp_attempts: 1, otp_resend_count: 0 },
        cod: { status: 'UNCOLLECTED', expected_paise: 54900 },
        refund: { id: 'ref-row-1', refund_id: 'ref-row-1', status: 'REFUND_DUE', amount_paise: 29900, refund_speed: 'STANDARD', reason: 'Cancelled Prepaid Order', failure_reason: null },
        print_jobs: [],
      },
    ],
    kdsOrders: [
      {
        id: 'kds-1',
        display_code: 'NLG-261213-201',
        area_tag: 'Ramagiri',
        status: 'KOT_SENT',
        version: 2,
        kitchen_mode_snapshot: 'KDS',
        kot_emergency_flagged: false,
        created_at: fourMinAgoIso,
        updated_at: fourMinAgoIso,
        kot_printed_at: null,
        kds_cancel_acked_at: null,
        special_instructions: 'Extra mirchi ka salan, pack gravy separately.',
        note_withheld: false,
        items: [
          { name: 'Chicken Dum Biryani', name_te: 'చికెన్ దమ్ బిర్యానీ', variant_label: 'Full', variant_label_te: 'ఫుల్', diet_type: 'NON_VEG', qty: 2 },
          { name: 'Paneer Dum Biryani', name_te: 'పనీర్ దమ్ బిర్యానీ', variant_label: 'Full', variant_label_te: 'ఫుల్', diet_type: 'VEG', qty: 1 },
        ],
      },
      {
        id: 'kds-2',
        display_code: 'NLG-261213-202',
        area_tag: 'Clock Tower',
        status: 'KOT_PREPARING',
        version: 4,
        kitchen_mode_snapshot: 'KDS',
        kot_emergency_flagged: true,
        created_at: tenMinAgoIso,
        updated_at: nowIso,
        kot_printed_at: tenMinAgoIso,
        kds_cancel_acked_at: null,
        special_instructions: null,
        note_withheld: true,
        items: [
          { name: 'Party Biryani Combo', name_te: 'పార్టీ బిర్యానీ కాంబో', variant_label: 'Jumbo 4', variant_label_te: 'జంబో 4', diet_type: 'NON_VEG', qty: 1 },
        ],
      },
    ],
    cancelledKdsOrder: {
      id: 'kds-cancel-1',
      display_code: 'NLG-261213-203',
      area_tag: 'Sagar Road',
      status: 'CANCELLED_BY_COUNTER',
      version: 6,
      kitchen_mode_snapshot: 'KDS',
      kot_emergency_flagged: false,
      created_at: tenMinAgoIso,
      updated_at: nowIso,
      kot_printed_at: tenMinAgoIso,
      kds_cancel_acked_at: null,
      special_instructions: null,
      note_withheld: false,
      items: [
        { name: 'Chicken Dum Biryani', name_te: 'చికెన్ దమ్ బిర్యానీ', variant_label: 'Half', variant_label_te: 'హాఫ్', diet_type: 'NON_VEG', qty: 1 },
      ],
    },
    expiresIso,
  };
}

async function setupRoutes(page, state) {
  await page.route('https://challenges.cloudflare.com/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/javascript',
      body: 'window.turnstile = { render: function(_, opts){ setTimeout(function(){ opts.callback && opts.callback("mock-ts-token"); }, 20); return "w1"; }, reset: function(){}, remove: function(){} };',
    }),
  );
  await page.route('https://sdk.cashfree.com/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/javascript',
      body: 'window.Cashfree = function(){ return { checkout: function(){} }; };',
    }),
  );

  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    const method = req.method();
    const ok = (data) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(data),
      });

    if (p === '/api/sse/stream') {
      const ch = url.searchParams.get('channel') ?? 'counter';
      let body = 'retry: 60000\n\nevent: HEARTBEAT\ndata: {}\n\n';
      if (ch === 'counter') {
        body = [
          'retry: 60000',
          '',
          'event: PRINTER_HEALTH',
          `data: ${JSON.stringify({ device_name: 'ST-13 Counter', printers: { COUNTER_BILL: 'ONLINE', KITCHEN_KOT: 'ONLINE' }, audio_muted: false, last_seen_at: new Date().toISOString() })}`,
          '',
          'event: KOT_PRINT_ALERT',
          `data: ${JSON.stringify({ order_id: 'ord-prep-1', display_code: 'NLG-261213-102', job_id: 'pj-kot-91', job_type: 'KOT_SLIP', printer_role: 'KITCHEN_KOT', elapsed_sec: 108, severity: 'RED' })}`,
          '',
          '',
        ].join('\n');
      }
      return route.fulfill({
        status: 200,
        headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
        body,
      });
    }

    if (p === '/api/store/availability') {
      return ok(
        state.storeClosed
          ? { state: 'CLOSED_SCHEDULED', checkout_allowed: false, next_open_ist: 'Tomorrow 11:00 AM IST' }
          : { state: 'OPEN', checkout_allowed: true },
      );
    }

    if (p === '/api/menu') {
      return ok({
        menu_version: 14,
        eta_base_min: 30,
        categories: [
          {
            id: 'cat-1',
            name: 'Signature Biryanis',
            name_te: 'స్పెషల్ బిర్యానీలు',
            items: [
              {
                id: 'item-1',
                name: 'Chicken Dum Biryani',
                name_te: 'చికెన్ దమ్ బిర్యానీ',
                description: 'Nalgonda aromatic saffron basmati dum cooked with tender spiced chicken & raita.',
                description_te: 'సుగంధ ద్రవ్యాలతో వండిన చికెన్ దమ్ బిర్యానీ మరియు రైతా.',
                diet_type: 'NON_VEG',
                prep_time_min: 20,
                image_url: null,
                packaging_fee_paise: 0,
                variants: [
                  { id: UUID_VAR_HALF, label: 'Half', label_te: 'హాఫ్', price_paise: 19900, is_default: false },
                  { id: UUID_VAR_FULL, label: 'Full', label_te: 'ఫుల్', price_paise: 29900, is_default: true },
                  { id: UUID_VAR_FAMILY, label: 'Family', label_te: 'ఫ్యామిలీ', price_paise: 54900, is_default: false },
                ],
              },
              {
                id: 'item-2',
                name: 'Party Biryani Combo',
                name_te: 'పార్టీ బిర్యానీ కాంబో',
                description: 'Shareable feast pack with mirchi ka salan, double masala, and gulab jamun.',
                description_te: 'కుటుంబ మరియు పార్టీల కోసం స్పెషల్ బిర్యానీ కాంబో.',
                diet_type: 'NON_VEG',
                prep_time_min: 30,
                image_url: null,
                packaging_fee_paise: 2000,
                variants: [
                  { id: UUID_VAR_PARTY1, label: 'Regular', label_te: 'రెగ్యులర్', price_paise: 32000, is_default: true },
                  { id: UUID_VAR_PARTY2, label: 'Large', label_te: 'లార్జ్', price_paise: 58000, is_default: false },
                  { id: UUID_VAR_PARTY3, label: 'Jumbo 4', label_te: 'జంబో 4', price_paise: 96000, is_default: false },
                  { id: UUID_VAR_PARTY4, label: 'Feast 8', label_te: 'ఫీస్ట్ 8', price_paise: 179000, is_default: false },
                ],
              },
              {
                id: 'item-3',
                name: 'Paneer Dum Biryani',
                name_te: 'పనీర్ దమ్ బిర్యానీ',
                description: 'Charcoal-kissed malai paneer cubes layered in saffron dum rice.',
                description_te: 'మలాయ్ పనీర్ దమ్ బిర్యానీ.',
                diet_type: 'VEG',
                prep_time_min: 18,
                image_url: null,
                packaging_fee_paise: 0,
                variants: [
                  { id: UUID_VAR_PANEER, label: 'Full', label_te: 'ఫుల్', price_paise: 24900, is_default: true },
                ],
              },
            ],
          },
        ],
      });
    }

    if (p === '/api/zones') {
      return ok({
        zones: [
          { id: UUID_ZONE_1, name: 'Ramagiri & Clock Tower', zone_type: 'RADIUS', delivery_fee_paise: 2500, min_order_value_paise: 14900, free_delivery_above_paise: 39900, est_delivery_min: 30 },
          { id: UUID_ZONE_2, name: 'Sagar Road & Miryalaguda Cross', zone_type: 'RADIUS', delivery_fee_paise: 3500, min_order_value_paise: 19900, free_delivery_above_paise: 49900, est_delivery_min: 40 },
        ],
      });
    }

    if (p === '/api/customer/me') {
      return ok({
        customer_id: 'cust-nalgonda-1',
        name: 'Srinivas Rao',
        phone_masked: '+91******1223',
        saved_addresses: [
          { id: 'addr-1', label: 'Home', house_no: '4-2-118', colony_or_street: 'Ramagiri Main Road', landmark: 'Near SBI', area_tag: 'Ramagiri & Clock Tower', zone_id: UUID_ZONE_1 },
        ],
        cod_eligible: true,
      });
    }
    if (p === '/api/customer/addresses') {
      return ok({
        addresses: [
          { id: 'addr-1', label: 'Home', house_no: '4-2-118', colony_or_street: 'Ramagiri Main Road', landmark: 'Near SBI', area_tag: 'Ramagiri & Clock Tower', zone_id: UUID_ZONE_1 },
        ],
      });
    }
    if (p === '/api/customer/orders') {
      return ok({
        items: [{ order_id: UUID_ORDER_CUST, display_code: 'NLG-261213-101', created_at: new Date().toISOString(), public_stage: 'OUT_FOR_DELIVERY', total_paise: 29900, payment_mode: 'COD' }],
        next_cursor: null,
      });
    }

    if (p === '/api/checkout/sessions' && method === 'POST') {
      return ok({ session_id: UUID_SID, status: 'MENU', menu_version: 14, expires_at: state.expiresIso });
    }
    if (p === `/api/checkout/sessions/${UUID_SID}/cart` && method === 'PATCH') {
      return ok({
        session_id: UUID_SID,
        status: 'CART',
        menu_version: 14,
        lines: [{ item_id: 'item-1', variant_id: UUID_VAR_FULL, name: 'Chicken Dum Biryani', name_te: 'చికెన్ దమ్ బిర్యానీ', variant_label: 'Full', variant_label_te: 'ఫుల్', diet_type: 'NON_VEG', qty: 1, unit_price_paise: 29900, line_total_paise: 29900 }],
        special_instructions: null,
        zone_id: UUID_ZONE_1,
        pricing: { subtotal_paise: 29900, packaging_fee_paise: 0, delivery_fee_paise: 2500, taxable_value_paise: 30857, cgst_paise: 771, sgst_paise: 772, round_off_paise: 0, total_paise: 32400, gst_mode: 'INCLUSIVE' },
        eta_min: 30,
        eta_label: '30 min',
        expires_at: state.expiresIso,
      });
    }
    if (p === `/api/checkout/sessions/${UUID_SID}/details` && method === 'POST') {
      return ok({
        status: 'PAYMENT_METHOD',
        zone_id: UUID_ZONE_1,
        area_tag: 'Ramagiri & Clock Tower',
        pricing: { subtotal_paise: 29900, packaging_fee_paise: 0, delivery_fee_paise: 2500, taxable_value_paise: 30857, cgst_paise: 771, sgst_paise: 772, round_off_paise: 0, total_paise: 32400, gst_mode: 'INCLUSIVE' },
        cod_unlocked_via_cookie: true,
      });
    }

    if (p === `/api/orders/${UUID_ORDER_CUST}/public-status`) {
      return ok({
        display_code: 'NLG-261213-101',
        status: 'OUT_FOR_DELIVERY',
        public_stage: 'OUT_FOR_DELIVERY',
        kitchen_mode_snapshot: 'PRINTER_KOT',
        payment_mode: 'COD',
        estimated_delivery_min: 12,
        items_count: 2,
        total_paise: 59800,
        rider_first_name: 'Raju',
        can_rate: true,
      });
    }
    if (p === `/api/orders/${UUID_ORDER_CUST}/pin`) {
      return ok({ delivery_pin: '4829', expires_at: state.expiresIso });
    }
    if (p === `/api/orders/${UUID_ORDER_CUST}/receipt`) {
      return ok({
        invoice_type: 'TAX_INVOICE',
        merchant: { legal_name: 'Demo Legal Name Pvt Ltd', trade_name: 'Bangaru Vakili', address_line: 'Demo Address, Nalgonda', gstin: '36AAAAA0000A1Z5', fssai_number: '00000000000000', sac_code: '996331', support_phone_e164: '+919000000000' },
        display_code: 'NLG-261213-101',
        ordered_at: new Date().toISOString(),
        items: [{ name: 'Chicken Dum Biryani', variant_label: 'Full', qty: 2, unit_price_paise: 29900, line_total_paise: 59800 }],
        subtotal_paise: 59800,
        packaging_fee_paise: 0,
        delivery_fee_paise: 0,
        taxable_value_paise: 56952,
        cgst_paise: 1424,
        sgst_paise: 1424,
        round_off_paise: 0,
        total_paise: 59800,
        gst_mode: 'INCLUSIVE',
        payment_mode: 'PREPAID',
        utr: '434890112233',
      });
    }
    if (p === `/api/payments/${UUID_AID}/doorstep`) {
      return ok({ status: 'OPEN', payment_session_id: 'cf_doorstep_sess_1', amount_paise: 59800, expires_at: state.expiresIso });
    }

    // Staff auth & role
    if (p === '/api/auth/staff/me') {
      const names = { COUNTER: 'ST-13 Counter Desk', DELIVERY_BOY: 'Raju Rider', KOT: 'Kitchen Display ST-A18', ADMIN: 'Nagaraju Owner' };
      return ok({ id: 'staff-1', name: names[state.staffRole] ?? 'Staff', role: state.staffRole, is_on_duty: true, phone_e164: '+919900001100', pin_change_required: false });
    }
    if (p === '/api/auth/staff/logout') return ok({ ok: true });

    // Orders shared between Counter, KDS, Admin Refunds
    if (p === '/api/orders') {
      if (state.staffRole === 'KOT') {
        const data = state.includeKdsCancel ? [...state.kdsOrders, state.cancelledKdsOrder] : state.kdsOrders;
        return ok({ data, pagination: { limit: 100, next_cursor: null, has_more: false } });
      }
      return ok({ data: state.counterOrders, pagination: { limit: 100, next_cursor: null, has_more: false } });
    }
    if (p === '/api/riders/dispatchable') {
      return ok({ on_duty: [{ rider_id: 'r-1', name: 'Raju', active_bags: 2 }, { rider_id: 'r-2', name: 'Kiran', active_bags: 0 }], off_duty: [{ rider_id: 'r-3', name: 'Mahesh', active_bags: 0 }] });
    }
    if (p === '/api/counter/settlements') {
      return ok({
        riders: [
          { rider_id: 'r-1', name: 'Raju', expected_paise: 84000, pg_upi_settled_paise: 59800, pending_orders: [{ order_id: 'ord-1', display_code: 'NLG-261213-095', amount_paise: 54000, collected_at: new Date().toISOString() }, { order_id: 'ord-2', display_code: 'NLG-261213-099', amount_paise: 30000, collected_at: new Date().toISOString() }] },
        ],
      });
    }

    // Delivery Boy
    if (p === '/api/delivery/assignments') {
      return ok({
        cash_in_hand_paise: 84000,
        assignments: [
          {
            assignment_id: 'asg-cod-1',
            order_id: 'ord-cod-1',
            display_code: 'NLG-261213-301',
            area_tag: 'Ramagiri',
            status: 'ASSIGNED',
            version: 1,
            assigned_at: new Date().toISOString(),
            payment_mode: 'COD',
            collect_paise: 59800,
            cod_status: 'UNCOLLECTED',
            doorstep_attempt_id: null,
            otp_attempts_left: 5,
            customer: { name: 'Ramesh Babu', phone_e164: '+919848022334', address: { house_no: '4-2-118', colony_or_street: 'Ramagiri Main Road', landmark: 'Near SBI Branch' } },
          },
          {
            assignment_id: 'asg-prepaid-1',
            order_id: 'ord-prepaid-1',
            display_code: 'NLG-261213-302',
            area_tag: 'Clock Tower',
            status: 'ASSIGNED',
            version: 1,
            assigned_at: new Date().toISOString(),
            payment_mode: 'PREPAID',
            collect_paise: 0,
            cod_status: null,
            doorstep_attempt_id: null,
            otp_attempts_left: 5,
            customer: { name: 'Swathi Reddy', phone_e164: '+919848044556', address: { house_no: '8-3-12', colony_or_street: 'Clock Tower Colony', landmark: 'Near Police Control Room' } },
          },
        ],
      });
    }
    if (p.endsWith('/start-handover')) {
      return ok({
        assignment_id: 'asg-cod-1',
        order_id: 'ord-cod-1',
        display_code: 'NLG-261213-301',
        area_tag: 'Ramagiri',
        status: state.deliveryModalPhase === 'pin_otp' ? 'AWAITING_OTP' : 'AWAITING_COD_SETTLEMENT',
        version: 2,
        assigned_at: new Date().toISOString(),
        payment_mode: state.deliveryModalPhase === 'pin_otp' ? 'PREPAID' : 'COD',
        collect_paise: state.deliveryModalPhase === 'pin_otp' ? 0 : 59800,
        cod_status: state.deliveryModalPhase === 'pin_otp' ? 'CASH_COLLECTED' : 'UNCOLLECTED',
        doorstep_attempt_id: UUID_AID,
        otp_attempts_left: 5,
        customer: { name: 'Ramesh Babu', phone_e164: '+919848022334', address: { house_no: '4-2-118', colony_or_street: 'Ramagiri Main Road', landmark: 'Near SBI Branch' } },
      });
    }
    if (p.endsWith('/doorstep-qr')) {
      return ok({
        attempt_id: UUID_AID,
        gateway_order_id: 'cf_doorstep_1',
        qr_mode: 'HOSTED_URL',
        payment_link_url: `https://bvr.test/pay/doorstep?aid=${UUID_AID}`,
        qr_payload: `https://bvr.test/pay/doorstep?aid=${UUID_AID}`,
        expires_at: state.expiresIso,
      });
    }
    if (p === '/api/delivery/history') {
      return ok({
        data: [
          { assignment_id: 'asg-h1', display_code: 'NLG-261213-290', area_tag: 'Ramagiri', status: 'COMPLETED', payment_mode: 'COD', cash_collected_paise: 54000, assigned_at: new Date().toISOString(), finished_at: new Date().toISOString() },
          { assignment_id: 'asg-h2', display_code: 'NLG-261213-288', area_tag: 'Sagar Road', status: 'COMPLETED', payment_mode: 'PREPAID', cash_collected_paise: 0, assigned_at: new Date().toISOString(), finished_at: new Date().toISOString() },
        ],
        pagination: { limit: 20, next_cursor: null, has_more: false },
      });
    }

    // Admin routes
    if (p === '/api/admin/store/overrides') return ok({ overrides: [] });
    if (p === '/api/admin/store/schedules') return ok({ shifts: [{ day_of_week: 0, shift_number: 1, open_time_ist: '11:00', close_time_ist: '23:00', crosses_midnight: false, cutoff_minutes: 15 }] });
    if (p === '/api/admin/store/date-overrides') return ok({ date_overrides: [{ date_ist: '2026-12-25', is_closed: true, reason: 'Festival Cleaning', open_time_ist: null, close_time_ist: null }] });
    if (p === '/api/admin/settings') {
      return ok({
        settings: {
          kitchen_mode: { mode: 'PRINTER_KOT', kot_print_sla_sec: 90, kot_reprint_max_age_min: 180 },
          pricing_defaults: { mov_paise: 14900, delivery_fee_paise: 2500, free_delivery_threshold_paise: 39900, cod_cap_paise: 150000 },
          tax_config: { gst_mode: 'INCLUSIVE', rate_pct: 5 },
          print_slip_config: { bill: { header_name: 'BANGARU VAKILI', address_line: 'Demo Address, Nalgonda', phone_line: '+91 90000 00000', footer_lines: ['Thank you for dining with us!'] }, kot: { title: 'KITCHEN ORDER', footer_line: 'Check Spicy Note' } },
        },
      });
    }
    if (p === '/api/admin/menu') {
      return ok({
        menu_version: 14,
        categories: [
          {
            id: 'cat-1',
            slug: 'signature-biryanis',
            name: 'Signature Biryanis',
            name_te: 'స్పెషల్ బిర్యానీలు',
            sort_order: 1,
            is_available: true,
            archived_at: null,
            items: [
              {
                id: 'item-1',
                category_id: 'cat-1',
                sku: 'BV-BIR-01',
                name: 'Chicken Dum Biryani',
                name_te: 'చికెన్ దమ్ బిర్యానీ',
                description: 'Nalgonda aromatic saffron basmati dum',
                description_te: null,
                diet_type: 'NON_VEG',
                prep_time_min: 20,
                packaging_fee_paise: 0,
                allergens: [],
                image_url: null,
                sort_order: 1,
                is_available: true,
                archived_at: null,
                price_paise: 29900,
                variants: [
                  { id: UUID_VAR_HALF, sku_suffix: 'H', label: 'Half', label_te: 'హాఫ్', price_paise: 19900, is_default: false, sort_order: 1, is_available: true, archived_at: null },
                  { id: UUID_VAR_FULL, sku_suffix: 'F', label: 'Full', label_te: 'ఫుల్', price_paise: 29900, is_default: true, sort_order: 2, is_available: true, archived_at: null },
                ],
              },
            ],
          },
        ],
      });
    }
    if (p === '/api/admin/zones') {
      return ok({
        zones: [
          { id: UUID_ZONE_1, name: 'Ramagiri 3.5 km', zone_type: 'RADIUS', geojson: { type: 'Feature', geometry: { type: 'Point', coordinates: [79.2684, 17.0575] }, properties: { radius_m: 3500 } }, delivery_fee_paise: 2500, min_order_value_paise: 14900, free_delivery_above_paise: 39900, est_delivery_min: 30, allow_manual_verify: true, is_active: true, updated_at: new Date().toISOString() },
          { id: UUID_ZONE_2, name: 'Sagar Road 5.0 km', zone_type: 'RADIUS', geojson: { type: 'Feature', geometry: { type: 'Point', coordinates: [79.282, 17.042] }, properties: { radius_m: 5000 } }, delivery_fee_paise: 3500, min_order_value_paise: 19900, free_delivery_above_paise: 49900, est_delivery_min: 40, allow_manual_verify: true, is_active: true, updated_at: new Date().toISOString() },
        ],
      });
    }
    if (p === '/api/admin/staff') {
      return ok({
        staff: [
          { id: 'st-1', name: 'Nagaraju Owner', phone_e164: '+919848000001', role: 'ADMIN', is_active: true, is_on_duty: true },
          { id: 'st-2', name: 'Raju Rider', phone_e164: '+919900001122', role: 'DELIVERY_BOY', is_active: true, is_on_duty: true },
          { id: 'st-3', name: 'Kiran Rider', phone_e164: '+919900001133', role: 'DELIVERY_BOY', is_active: true, is_on_duty: false },
        ],
      });
    }
    if (p === '/api/admin/devices') {
      return ok({
        devices: [
          { id: 'dev-1', name: 'ST-13 Counter PC', role: 'COUNTER', is_active: true, paired: true, last_seen_at: new Date().toISOString(), pairing_code_expires_at: null, created_at: new Date().toISOString() },
          { id: 'dev-2', name: 'ST-A18 Kitchen Tablet', role: 'KOT', is_active: true, paired: true, last_seen_at: new Date().toISOString(), pairing_code_expires_at: null, created_at: new Date().toISOString() },
        ],
      });
    }
    if (p === '/api/admin/device-tokens') {
      return ok({
        tokens: [{ id: 'tok-1', device_name: 'ST-13 Print Agent', created_at: new Date().toISOString(), expires_at: null, revoked_at: null }],
      });
    }
    if (p === '/api/refunds') {
      return ok({
        refunds: [
          { refund_id: 'ref-row-1', order_id: 'ord-disp-1', display_code: 'NLG-261213-103', amount_paise: 29900, status: 'REFUND_DUE', refund_speed: 'STANDARD', reason: 'Cancelled Prepaid Order', failure_reason: null, created_at: new Date().toISOString() },
          { refund_id: 'ref-row-2', order_id: 'ord-old-9', display_code: 'NLG-261212-088', amount_paise: 54900, status: 'REFUND_CONFIRMED', refund_speed: 'INSTANT', reason: 'Item out of stock', cf_refund_id: 'cf_ref_88', refund_arn: '434890991122', created_at: new Date().toISOString() },
        ],
      });
    }
    if (p === '/api/admin/reports/daily-ledger') {
      return ok({
        days: [
          { date_ist: '2026-12-13', delivered_count: 42, gross_prepaid_paise: 1420000, cod_cash_paise: 685000, doorstep_qr_paise: 210000, refunds_confirmed_paise: 29900 },
          { date_ist: '2026-12-12', delivered_count: 38, gross_prepaid_paise: 1180000, cod_cash_paise: 590000, doorstep_qr_paise: 185000, refunds_confirmed_paise: 0 },
        ],
        shift_discrepancies: [
          { settlement_id: 'set-1', rider_id: 'r-2', rider_name: 'Kiran', expected_paise: 42000, actual_collected_paise: 40000, discrepancy_paise: -2000, discrepancy_note: 'Short ₹20 change returned at Ramagiri', settled_at: new Date().toISOString() },
        ],
      });
    }
    if (p === '/api/admin/ratings') {
      return ok({
        avg_score: 4.7,
        rated_pct: 68,
        tag_counts: { HOT_AND_FRESH: 44, TASTY: 51, FAST_DELIVERY: 36, POLITE_RIDER: 29, SPILL_OR_PACKING: 2 },
        low_ratings: [
          { order_id: 'ord-rate-1', display_code: 'NLG-261212-077', rating_score: 2, rating_tags: ['LATE_DELIVERY'], rating_note: 'Took 50 min during rain rush', rated_at: new Date().toISOString(), customer_name: 'Karthik' },
        ],
      });
    }
    if (p === '/api/admin/health') {
      return ok({
        db_ok: true,
        boss_ok: true,
        st13_printers_health: { COUNTER_BILL: 'ONLINE', KITCHEN_KOT: 'ONLINE' },
        st13_last_seen_at: new Date().toISOString(),
        kitchen_mode: 'PRINTER_KOT',
        wa_billing_blocked: false,
        lru_keys: 148,
        rss_mb: 162,
      });
    }
    if (p === '/api/admin/customers/lookup' && method === 'POST') {
      return ok({
        customer: {
          id: 'cust-nalgonda-1',
          name: 'Srinivas Rao',
          phone_masked: '+91******1223',
          delivered_orders_count: 12,
          open_orders: 1,
          is_blocked: false,
          created_at: '2026-10-01T10:00:00Z',
          last_order_at: new Date().toISOString(),
        },
      });
    }
    const custPatchMatch = p.match(/^\/api\/admin\/customers\/([^/]+)$/);
    if (custPatchMatch && method === 'PATCH') {
      let body = {};
      try {
        body = req.postDataJSON() ?? {};
      } catch {
        // ignore invalid body
      }
      return ok({
        id: decodeURIComponent(custPatchMatch[1]),
        is_blocked: Boolean(body.is_blocked),
      });
    }

    return ok({ ok: true });
  });
}

async function auditPage(page, screenId, portalType, options = {}) {
  const {
    expectCanvas = 'rgb(251, 244, 233)',
    minTouchHeight = null,
    touchSelector = null,
    checkNoCustomerBottomNav = false,
    checkZeroPii = false,
  } = options;

  await page.waitForTimeout(350);

  const metrics = await page.evaluate(
    ({ checkNoCustomerBottomNav: cNav, checkZeroPii: cPii }) => {
      const docOverflow = document.documentElement.scrollWidth > window.innerWidth;
      const bodyBg = getComputedStyle(document.body).backgroundColor;
      const rootWrapper = document.querySelector('.min-h-screen');
      const canvasBg = rootWrapper ? getComputedStyle(rootWrapper).backgroundColor : bodyBg;

      const espressoEls = [...document.querySelectorAll('header, aside')];
      const hasEspressoChrome = espressoEls.some(
        (el) => getComputedStyle(el).backgroundColor === 'rgb(48, 35, 20)',
      );

      let bottomTabNavDetected = false;
      if (cNav) {
        const navs = [...document.querySelectorAll('nav')];
        bottomTabNavDetected = navs.some((nav) => {
          const style = getComputedStyle(nav);
          const rect = nav.getBoundingClientRect();
          return (
            (style.position === 'fixed' || style.position === 'sticky') &&
            rect.height > 0 &&
            rect.bottom >= window.innerHeight - 24 &&
            rect.top >= window.innerHeight - 110
          );
        });
      }

      let piiViolation = null;
      if (cPii) {
        const txt = document.body.innerText || '';
        const hasRupee = /₹/.test(txt);
        const phoneMatch = txt.match(/(?:\+91[\s-]?)?[6-9]\d{9}/);
        if (hasRupee || phoneMatch) {
          piiViolation = `hasRupee=${hasRupee}, phone=${phoneMatch?.[0] ?? 'none'}`;
        }
      }

      return {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        docOverflow,
        bodyBg,
        canvasBg,
        hasEspressoChrome,
        bottomTabNavDetected,
        piiViolation,
      };
    },
    { checkNoCustomerBottomNav, checkZeroPii },
  );

  let minMeasuredTouchPx = null;
  const smallButtons = [];
  if (minTouchHeight && touchSelector) {
    const rects = await page.locator(touchSelector).evaluateAll((els) =>
      els
        .map((el) => {
          const r = el.getBoundingClientRect();
          return {
            height: r.height,
            width: r.width,
            label: (el.textContent || el.getAttribute('aria-label') || el.tagName).trim().slice(0, 40),
          };
        })
        .filter((x) => x.width > 0 && x.height > 0),
    );
    for (const r of rects) {
      if (minMeasuredTouchPx === null || r.height < minMeasuredTouchPx) {
        minMeasuredTouchPx = r.height;
      }
      if (r.height < minTouchHeight - 0.5) {
        smallButtons.push(`${r.label}:${r.height.toFixed(1)}px`);
      }
    }
  }

  return {
    screenId,
    portalType,
    expectCanvas,
    minMeasuredTouchPx,
    smallButtons,
    ...metrics,
  };
}

async function main() {
  const server = startPreviewServer();
  let browser;
  const report = [];
  const runtimeErrors = { pageErrors: [], consoleErrors: [], failedAssets: [] };
  let activeScreenTag = 'boot';

  try {
    await waitForServer(BASE_URL);
    browser = await chromium.launch({ headless: true });

    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    const state = makeMockState();
    await setupRoutes(page, state);

    page.on('pageerror', (err) => {
      runtimeErrors.pageErrors.push(`[${activeScreenTag}] ${err.message}`);
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        runtimeErrors.consoleErrors.push(`[${activeScreenTag}] ${msg.text()}`);
      }
    });
    page.on('response', (res) => {
      const u = res.url();
      if (u.startsWith(BASE_URL) && !u.includes('/api/') && res.status() >= 400) {
        runtimeErrors.failedAssets.push(`[${activeScreenTag}] ${res.status()} ${u}`);
      }
    });

    const capture = async (fileName, screenId, portalType, opts = {}) => {
      const res = await auditPage(page, screenId, portalType, opts);
      await page.screenshot({ path: path.join(OUT_DIR, fileName), fullPage: true });
      report.push({ fileName, ...res });
    };

    // ---------------- 1. CUSTOMER MOBILE (390x844) ----------------
    await page.setViewportSize({ width: 390, height: 844 });
    activeScreenTag = '01-customer-menu-en';
    await page.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' });
    await page.waitForSelector('text=Chicken Dum Biryani');
    if (!(await page.locator('header').getByText('BVR', { exact: true }).isVisible())) {
      throw new Error('Mobile Customer header should display BVR');
    }
    if (await page.locator('header').getByText('BANGARU VAKILI', { exact: true }).isVisible()) {
      throw new Error('Mobile Customer header should hide BANGARU VAKILI below sm breakpoint');
    }
    await capture('01-customer-menu-en.png', 'Customer Menu (EN)', 'customer', {
      checkNoCustomerBottomNav: true,
      minTouchHeight: 44,
      touchSelector: 'main button:has-text("ADD +"), main a[href="/checkout"]',
    });

    activeScreenTag = '02-customer-menu-te';
    await page.getByRole('button', { name: 'తెలుగు' }).click();
    await page.waitForSelector('text=చికెన్ దమ్ బిర్యానీ');
    await capture('02-customer-menu-te.png', 'Customer Menu (తెలుగు)', 'customer', {
      checkNoCustomerBottomNav: true,
    });

    await page.getByRole('button', { name: 'EN', exact: true }).click();
    await page.waitForSelector('text=Chicken Dum Biryani');
    activeScreenTag = '03-customer-portion-sheet';
    await page.getByRole('button', { name: /Choose portion/i }).click();
    await page.waitForSelector('[role="dialog"]');
    await capture('03-customer-portion-sheet.png', 'Customer Portion Sheet', 'customer', {
      checkNoCustomerBottomNav: true,
    });
    await page.getByRole('button', { name: /Close portion selector/i }).click();

    // Add item so cart exists for checkout navigation
    await page.getByRole('button', { name: 'ADD +' }).first().click();

    activeScreenTag = '04-customer-menu-closed';
    state.storeClosed = true;
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('text=Chicken Dum Biryani');
    const closedBodyText = await page.locator('body').innerText();
    if (/IST\s+IST/i.test(closedBodyText)) {
      throw new Error('Duplicate IST suffix found on closed store banner');
    }
    await capture('04-customer-menu-closed.png', 'Customer Menu (Store Closed)', 'customer', {
      checkNoCustomerBottomNav: true,
    });
    state.storeClosed = false;

    activeScreenTag = '05-customer-checkout-step1';
    await page.goto(`${BASE_URL}/checkout`, { waitUntil: 'networkidle' });
    await page.waitForSelector('text=Checkout');
    await capture('05-customer-checkout-step1.png', 'Checkout Step 1', 'customer', {
      checkNoCustomerBottomNav: true,
      minTouchHeight: 44,
      touchSelector: 'button:has-text("Continue to Payment")',
    });

    activeScreenTag = '06-customer-checkout-step2';
    await page.getByPlaceholder('98480 12345').fill('9848011223');
    await page.getByRole('checkbox', { name: /I consent to Bangaru Vakili Family Restaurant/i }).check();
    await page.getByRole('button', { name: /Continue to Payment/i }).click();
    await page.waitForSelector('button:has-text("Pay via UPI")');
    await capture('06-customer-checkout-step2.png', 'Checkout Step 2 (Payment)', 'customer', {
      checkNoCustomerBottomNav: true,
      minTouchHeight: 44,
      touchSelector: 'button:has-text("Pay via UPI"), button:has-text("Place COD Order")',
    });

    activeScreenTag = '07-customer-order-tracker';
    await page.goto(`${BASE_URL}/order/${UUID_ORDER_CUST}?t=demo`, { waitUntil: 'networkidle' });
    await page.waitForSelector('text=NLG-261213-101');
    await page.locator('text=/4\\s+8\\s+2\\s+9/').waitFor();
    await capture('07-customer-order-tracker.png', 'Order Tracker & GST Invoice', 'customer', {
      checkNoCustomerBottomNav: true,
    });

    activeScreenTag = '08-customer-doorstep-pay';
    await page.goto(`${BASE_URL}/pay/doorstep?aid=${UUID_AID}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('text=Pay via UPI');
    await capture('08-customer-doorstep-pay.png', 'Doorstep UPI Pay', 'customer', {
      checkNoCustomerBottomNav: true,
      minTouchHeight: 44,
      touchSelector: 'button:has-text("Pay via UPI")',
    });

    activeScreenTag = '09-customer-privacy-policy';
    await page.goto(`${BASE_URL}/privacy-policy`, { waitUntil: 'networkidle' });
    await page.waitForSelector('text=Privacy Policy');
    await capture('09-customer-privacy-policy.png', 'Privacy Policy (KYC)', 'customer', {
      checkNoCustomerBottomNav: true,
    });

    // ---------------- 2. AUTH & PAIRING ----------------
    activeScreenTag = '10-auth-staff-login-mobile';
    await page.goto(`${BASE_URL}/staff/login`, { waitUntil: 'networkidle' });
    await page.waitForSelector('text=Staff Sign In');
    if (!(await page.locator('header').getByText('BVR', { exact: true }).isVisible())) {
      throw new Error('Mobile Auth header should display BVR');
    }
    await capture('10-auth-staff-login-mobile.png', 'Staff Login (Mobile)', 'auth');

    activeScreenTag = '12-auth-pair-mobile';
    await page.goto(`${BASE_URL}/pair`, { waitUntil: 'networkidle' });
    await page.waitForSelector('text=Pair Terminal Device');
    await capture('12-auth-pair-mobile.png', 'Terminal Pairing (Mobile)', 'auth');

    await page.setViewportSize({ width: 1366, height: 768 });
    activeScreenTag = '11-auth-staff-login-desktop';
    await page.goto(`${BASE_URL}/staff/login`, { waitUntil: 'networkidle' });
    await page.waitForSelector('text=Staff Sign In');
    if (!(await page.locator('header').getByText('BANGARU VAKILI', { exact: true }).isVisible())) {
      throw new Error('Desktop Auth header should display BANGARU VAKILI');
    }
    if (await page.locator('header').getByText('BVR', { exact: true }).isVisible()) {
      throw new Error('Desktop Auth header should hide BVR at >= sm');
    }
    await capture('11-auth-staff-login-desktop.png', 'Staff Login (Desktop)', 'auth');

    activeScreenTag = '13-auth-pair-desktop';
    await page.goto(`${BASE_URL}/pair`, { waitUntil: 'networkidle' });
    await page.waitForSelector('text=Pair Terminal Device');
    await capture('13-auth-pair-desktop.png', 'Terminal Pairing (Desktop)', 'auth');

    // ---------------- 3. COUNTER ST-13 (1366x768) ----------------
    state.staffRole = 'COUNTER';
    activeScreenTag = '14-counter-board';
    await page.goto(`${BASE_URL}/counter`, { waitUntil: 'networkidle' });
    await page.waitForSelector('text=NLG-261213-101');
    await capture('14-counter-board.png', 'Counter Rush Board', 'counter', {
      expectCanvas: 'rgb(239, 232, 214)',
    });

    activeScreenTag = '15-counter-cancel-modal';
    await page.getByRole('button', { name: 'Cancel Override' }).first().click();
    await page.waitForSelector('[role="dialog"]');
    await capture('15-counter-cancel-modal.png', 'Counter Cancel Override Modal', 'counter', {
      expectCanvas: 'rgb(239, 232, 214)',
    });
    await page.getByRole('button', { name: 'Close modal' }).click();

    activeScreenTag = '16-counter-quick-oos';
    await page.getByRole('button', { name: 'Quick OOS' }).click();
    await page.waitForSelector('text=Quick Out-of-Stock');
    await capture('16-counter-quick-oos.png', 'Counter Quick OOS Drawer', 'counter', {
      expectCanvas: 'rgb(239, 232, 214)',
    });
    await page.getByRole('button', { name: /Close Quick OOS/i }).click();

    activeScreenTag = '17-counter-settlements';
    await page.goto(`${BASE_URL}/counter/settlements`, { waitUntil: 'networkidle' });
    await page.waitForSelector('text=Settle Shift Cash');
    await capture('17-counter-settlements.png', 'Counter Settlements', 'counter', {
      expectCanvas: 'rgb(239, 232, 214)',
    });

    activeScreenTag = '18-counter-history';
    await page.goto(`${BASE_URL}/counter/history`, { waitUntil: 'networkidle' });
    await page.waitForSelector('text=NLG-261213-101');
    await capture('18-counter-history.png', 'Counter Order History', 'counter', {
      expectCanvas: 'rgb(239, 232, 214)',
    });

    // ---------------- 4. DELIVERY BOY PWA (390x844) ----------------
    await page.setViewportSize({ width: 390, height: 844 });
    state.staffRole = 'DELIVERY_BOY';
    state.deliveryModalPhase = 'cod_qr';
    activeScreenTag = '19-delivery-bags';
    await page.goto(`${BASE_URL}/delivery`, { waitUntil: 'networkidle' });
    await page.waitForSelector('text=NLG-261213-301');
    await capture('19-delivery-bags.png', 'Delivery Active Bags', 'delivery', {
      minTouchHeight: 56,
      touchSelector: 'main article button, main article a',
    });

    activeScreenTag = '20-delivery-doorstep-qr';
    await page.getByRole('button', { name: 'Start Handover' }).first().click();
    await page.waitForSelector('button:has-text("Show Doorstep UPI QR")');
    await page.getByRole('button', { name: 'Show Doorstep UPI QR' }).click();
    await page.waitForSelector('svg[role="img"]');
    const langHeightsQr = await page
      .locator('[role="dialog"] [aria-label="Language switcher"] button')
      .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
    if (langHeightsQr.some((h) => h < 43.5)) {
      throw new Error(`Delivery modal LanguageToggle below 44px: ${langHeightsQr.join(', ')}`);
    }
    await capture('20-delivery-doorstep-qr.png', 'Delivery Doorstep UPI QR Modal', 'delivery', {
      minTouchHeight: 56,
      touchSelector: '[role="dialog"] button:not([aria-label="Language switcher"] button)',
    });

    activeScreenTag = '21-delivery-pin-keypad';
    state.deliveryModalPhase = 'pin_otp';
    await page.goto(`${BASE_URL}/delivery`, { waitUntil: 'networkidle' });
    await page.waitForSelector('text=NLG-261213-301');
    await page.getByRole('button', { name: 'Start Handover' }).first().click();
    await page.waitForSelector('button[aria-label="Backspace"]');
    await page.getByRole('button', { name: '4', exact: true }).click();
    await page.getByRole('button', { name: '8', exact: true }).click();
    const langHeightsPin = await page
      .locator('[role="dialog"] [aria-label="Language switcher"] button')
      .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
    if (langHeightsPin.some((h) => h < 43.5)) {
      throw new Error(`Delivery PIN modal LanguageToggle below 44px: ${langHeightsPin.join(', ')}`);
    }
    await capture('21-delivery-pin-keypad.png', 'Delivery 4-Digit PIN Keypad', 'delivery', {
      minTouchHeight: 56,
      touchSelector: '[role="dialog"] button:not([aria-label="Language switcher"] button)',
    });

    activeScreenTag = '22-delivery-history';
    await page.goto(`${BASE_URL}/delivery/history`, { waitUntil: 'networkidle' });
    await page.waitForSelector('text=NLG-261213-290');
    await capture('22-delivery-history.png', 'Delivery History', 'delivery');

    // ---------------- 5. KITCHEN KDS (1366x768) ----------------
    await page.setViewportSize({ width: 1366, height: 768 });
    state.staffRole = 'KOT';
    state.includeKdsCancel = false;
    activeScreenTag = '23-kds-tickets';
    await page.goto(`${BASE_URL}/kot`, { waitUntil: 'networkidle' });
    await page.waitForSelector('text=NLG-261213-201');
    await capture('23-kds-tickets.png', 'Kitchen KDS Board', 'kds', {
      expectCanvas: 'rgb(239, 232, 214)',
      minTouchHeight: 64,
      touchSelector: 'main article button',
      checkZeroPii: true,
    });

    activeScreenTag = '24-kds-cancel-overlay';
    state.includeKdsCancel = true;
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('text=ఆర్డర్ రద్దు చేయబడింది');
    await capture('24-kds-cancel-overlay.png', 'Kitchen KDS Telugu Cancel Overlay', 'kds', {
      expectCanvas: 'rgb(239, 232, 214)',
      minTouchHeight: 72,
      touchSelector: '[role="alertdialog"] button',
      checkZeroPii: true,
    });
    state.includeKdsCancel = false;

    // ---------------- 6. ADMIN CONSOLE (1366x768) ----------------
    state.staffRole = 'ADMIN';
    const adminRoutes = [
      ['25-admin-dashboard.png', '/admin', 'Admin Dashboard & Settings', 'Quick Operations'],
      ['26-admin-menu.png', '/admin/menu', 'Admin Menu & Variants', 'Chicken Dum Biryani'],
      ['27-admin-zones.png', '/admin/zones', 'Admin Radius Zones', 'Ramagiri 3.5 km'],
      ['28-admin-staff.png', '/admin/staff', 'Admin Staff & Devices', 'Nagaraju Owner'],
      ['29-admin-refunds.png', '/admin/refunds', 'Admin Refunds Queue', 'NLG-261213-103'],
      ['30-admin-customers.png', '/admin/customers', 'Admin Customers DPDP', 'Customer Directory'],
      ['31-admin-reports.png', '/admin/reports', 'Admin Daily Ledger & GST', '2026-12-13'],
      ['32-admin-ratings.png', '/admin/ratings', 'Admin Customer Ratings', 'Took 50 min during rain rush'],
      ['33-admin-health.png', '/admin/health', 'Admin Health & Security', 'Owner Single-Use Recovery Codes'],
    ];

    for (const [fileName, routePath, label, waitText] of adminRoutes) {
      activeScreenTag = fileName.replace('.png', '');
      await page.goto(`${BASE_URL}${routePath}`, { waitUntil: 'networkidle' });
      await page.waitForSelector(`text=${waitText}`);
      if (routePath === '/admin') {
        await page.waitForSelector('text=Store Open');
        const pause1hBtns = await page.getByRole('button', { name: /Pause Store \(1h\)/i }).count();
        if (pause1hBtns !== 1) {
          throw new Error(`Expected exactly 1 Pause Store (1h) button, found ${pause1hBtns}`);
        }
      }
      if (routePath === '/admin/refunds') {
        const confirmedRow = page.locator('tr', { hasText: 'NLG-261212-088' });
        await confirmedRow.locator('text=Confirmed ✓ · ARN 434890991122').waitFor();
        if ((await confirmedRow.getByRole('button', { name: /Execute PG|Manual ARN/i }).count()) > 0) {
          throw new Error('Settled refund row NLG-261212-088 still exposed active action buttons');
        }
      }
      await capture(fileName, label, 'admin');
    }

    await context.close();

    const summary = {
      outDir: OUT_DIR,
      totalScreens: report.length,
      runtimeErrors,
      screens: report,
    };
    fs.writeFileSync(path.join(OUT_DIR, 'report.json'), JSON.stringify(summary, null, 2));

    console.log(`\nCaptured ${report.length} screenshots in ${OUT_DIR}`);
    console.log(`Runtime Errors -> pageerror: ${runtimeErrors.pageErrors.length}, console.error: ${runtimeErrors.consoleErrors.length}, failedAssets: ${runtimeErrors.failedAssets.length}`);
    for (const row of report) {
      const touchInfo = row.minMeasuredTouchPx !== null ? `minTouch=${row.minMeasuredTouchPx.toFixed(1)}px` : 'touch=N/A';
      const small = row.smallButtons.length > 0 ? ` SMALL:[${row.smallButtons.join(', ')}]` : '';
      const pii = row.piiViolation ? ` PII:[${row.piiViolation}]` : '';
      console.log(
        `${row.fileName.padEnd(32)} | overflow=${row.docOverflow} (${row.scrollWidth}/${row.innerWidth}) | canvas=${row.canvasBg} | espresso=${row.hasEspressoChrome} | bottomNav=${row.bottomTabNavDetected} | ${touchInfo}${small}${pii}`,
      );
    }
    if (runtimeErrors.pageErrors.length || runtimeErrors.consoleErrors.length || runtimeErrors.failedAssets.length) {
      console.log('\nRuntime error details:', JSON.stringify(runtimeErrors, null, 2));
      process.exitCode = 1;
    }
  } finally {
    await browser?.close();
    server.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
