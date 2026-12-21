// A-30 GET /api/menu/festival (BD-08.16, BD-158; owner 2026-12-19/21). The Admin saves festivals with #72; the public
// menu asks A-30 which one is on show now (server clock, IST windows). Public, so zero PII and no Admin-only field (G2);
// a damaged setting shows no festival rather than breaking the menu; a switched-off one is never shown.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { FestivalResponseSchema } from '@bvr/contracts';
import { AuthHarness, code } from './support/authHarness.js';
import { jsonHeaders } from './support/app.js';

const h = new AuthHarness();
let admin = '';
let signedInAt = 0; // saves happen at the sign-in time, so moving the clock to December never expires the token
const ID = (n: number) => `0190f5c0-0000-7000-8000-${String(n).padStart(12, '0')}`;
const fest = (n: number, over: Record<string, unknown> = {}) => ({
  id: ID(n), preset: 'CHRISTMAS', title: 'Christmas Special', title_te: 'క్రిస్మస్ స్పెషల్', text: 'Plum cake with every biryani', text_te: '',
  theme: 'CHRISTMAS_RED', badge: 'FESTIVAL_SPECIAL', starts_at: '2026-12-24T00:00:00+05:30', ends_at: '2026-12-26T00:00:00+05:30',
  enabled: true, item_ids: [ID(100)], ...over,
});
const IST = (s: string) => Date.parse(`${s}+05:30`);

beforeAll(async () => {
  await h.setup();
  await h.q('UPDATE staff_users SET pin_changed_at = now()'); // as admin-store: the seeded PIN counts as changed
  signedInAt = h.clock;
  admin = (await h.adminSession()).at;
}, 90_000);
afterAll(async () => { await h.teardown(); });
beforeEach(async () => { h.clock = signedInAt; await h.restart(); await h.q(`DELETE FROM store_settings WHERE key = 'festivals'`); });

const save = (body: unknown) => { h.clock = signedInAt; return h.t.app.inject({
  method: 'PUT', url: '/api/admin/settings', cookies: { ngr_staff_at: admin }, headers: { ...jsonHeaders, 'x-real-ip': h.ip() }, payload: body as object }); };
const get = () => h.t.app.inject({ method: 'GET', url: '/api/menu/festival', headers: { 'x-real-ip': h.ip() } });
const onShow = async (at: number) => {
  h.clock = at;
  const r = await get();
  expect(r.statusCode, r.body).toBe(200);
  return FestivalResponseSchema.parse(r.json()).festival;
};

describe('A-30 the festival on the customer menu (BD-08.16)', () => {
  it('shows the saved festival only inside its IST window, and the next one after it', async () => {
    const r = await save({ festivals: { festivals: [fest(1), fest(2, { preset: 'NEW_YEAR', theme: 'NEW_YEAR_NIGHT', title: 'Happy New Year', starts_at: '2026-12-31T18:00:00+05:30', ends_at: '2027-01-02T00:00:00+05:30' })] } });
    expect(r.statusCode, r.body).toBe(200);
    expect(await onShow(IST('2026-12-23T23:59:59'))).toBeNull();
    expect(await onShow(IST('2026-12-24T00:00:00'))).toEqual({
      id: ID(1), preset: 'CHRISTMAS', title: 'Christmas Special', title_te: 'క్రిస్మస్ స్పెషల్', text: 'Plum cake with every biryani', text_te: '',
      theme: 'CHRISTMAS_RED', badge: 'FESTIVAL_SPECIAL', ends_at: '2026-12-26T00:00:00+05:30', item_ids: [ID(100)],
    });
    expect(await onShow(IST('2026-12-26T00:00:00'))).toBeNull(); // the end is not included
    expect((await onShow(IST('2027-01-01T09:00:00')))?.title).toBe('Happy New Year');
  });

  it('the Admin switch hides it at once, and switching it back shows it again', async () => {
    expect((await save({ festivals: { festivals: [fest(1, { enabled: false })] } })).statusCode).toBe(200);
    expect(await onShow(IST('2026-12-25T12:00:00'))).toBeNull();
    expect((await save({ festivals: { festivals: [fest(1)] } })).statusCode).toBe(200);
    expect((await onShow(IST('2026-12-25T12:00:00')))?.id).toBe(ID(1));
  });

  it('a refused save changes nothing that is on show', async () => {
    expect((await save({ festivals: { festivals: [fest(1)] } })).statusCode).toBe(200);
    const r = await save({ festivals: { festivals: [fest(1), fest(2)] } }); // two switched on at once
    expect([r.statusCode, code(r)]).toEqual([400, 'VALIDATION_ERROR']);
    expect((await onShow(IST('2026-12-25T12:00:00')))?.id).toBe(ID(1));
  });

  it('a missing or damaged setting shows no festival and never fails the menu', async () => {
    expect(await onShow(IST('2026-12-25T12:00:00'))).toBeNull();
    for (const bad of ['{"festivals": "x"}', '{"festivals": [{"id": 1}]}', '"x"']) {
      await h.q(`INSERT INTO store_settings (key, value_json) VALUES ('festivals', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json`, [bad]);
      expect(await onShow(IST('2026-12-25T12:00:00'))).toBeNull();
    }
  });

  it('needs no sign-in and carries no Admin-only field', async () => {
    expect((await save({ festivals: { festivals: [fest(1)] } })).statusCode).toBe(200);
    h.clock = IST('2026-12-25T12:00:00');
    const r = await get();
    expect(r.statusCode).toBe(200);
    expect(r.body).not.toMatch(/enabled|starts_at/);
  });
});
