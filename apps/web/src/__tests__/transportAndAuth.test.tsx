import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, apiClient, setUnauthorizedHandler } from '../api/client';
import { I18nProvider } from '../i18n/I18nProvider';
import AuthPortal from '../portals/auth';

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

describe('Sector 1 — Transport, CSRF, Idempotency, Auth & Terminal Pairing', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    setUnauthorizedHandler(null);
    window.history.replaceState({}, '', '/');
  });

  afterEach(() => {
    setUnauthorizedHandler(null);
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('single-flight 401 refresh calls POST /api/auth/staff/refresh once across 3 concurrent staff calls and invokes unauthorizedHandler when refresh fails', async () => {
    let resolveRefresh!: (res: Response) => void;
    const refreshGate = new Promise<Response>((resolve) => {
      resolveRefresh = resolve;
    });

    const hits: Record<string, number> = { orders: 0, devices: 0, health: 0 };
    fetchMock.mockImplementation((input) => {
      const url = String(input);
      if (url === '/api/auth/staff/refresh') return refreshGate;
      if (url === '/api/orders') {
        hits.orders = (hits.orders ?? 0) + 1;
        return Promise.resolve(
          hits.orders === 1
            ? jsonResponse({ error: { code: 'UNAUTHENTICATED', message: 'Expired', retryable: false, request_id: 'r1' } }, 401)
            : jsonResponse({ data: [{ id: 'o1' }] }, 200),
        );
      }
      if (url === '/api/admin/devices') {
        hits.devices = (hits.devices ?? 0) + 1;
        return Promise.resolve(
          hits.devices === 1
            ? jsonResponse({ error: { code: 'UNAUTHENTICATED', message: 'Expired', retryable: false, request_id: 'r2' } }, 401)
            : jsonResponse({ devices: [{ id: 'd1' }] }, 200),
        );
      }
      if (url === '/api/admin/health') {
        hits.health = (hits.health ?? 0) + 1;
        return Promise.resolve(
          hits.health === 1
            ? jsonResponse({ error: { code: 'UNAUTHENTICATED', message: 'Expired', retryable: false, request_id: 'r3' } }, 401)
            : jsonResponse({ db_ok: true }, 200),
        );
      }
      throw new Error(`Unexpected URL ${url}`);
    });

    const p1 = apiClient.get<{ data: unknown[] }>('/orders', { staffAuth: true });
    const p2 = apiClient.get<{ devices: unknown[] }>('/admin/devices', { staffAuth: true });
    const p3 = apiClient.get<{ db_ok: boolean }>('/admin/health', { staffAuth: true });

    await vi.waitFor(() => {
      expect(fetchMock.mock.calls.filter(([u]) => u === '/api/auth/staff/refresh')).toHaveLength(1);
    });

    resolveRefresh(jsonResponse({ ok: true }, 200));

    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(r1.data).toHaveLength(1);
    expect(r2.devices).toHaveLength(1);
    expect(r3.db_ok).toBe(true);
    expect(fetchMock.mock.calls.filter(([u]) => u === '/api/auth/staff/refresh')).toHaveLength(1);

    // Refresh failure invokes unauthorizedHandler
    const onUnauth = vi.fn();
    setUnauthorizedHandler(onUnauth);
    fetchMock.mockImplementation((input) => {
      if (String(input) === '/api/auth/staff/refresh') {
        return Promise.resolve(
          jsonResponse({ error: { code: 'SESSION_REVOKED', message: 'Revoked', retryable: false, request_id: 'rf' } }, 401),
        );
      }
      return Promise.resolve(
        jsonResponse({ error: { code: 'UNAUTHENTICATED', message: 'Expired', retryable: false, request_id: 'ru' } }, 401),
      );
    });

    await expect(apiClient.get('/orders', { staffAuth: true })).rejects.toBeInstanceOf(ApiClientError);
    expect(onUnauth).toHaveBeenCalledTimes(1);
  });

  it('never triggers /api/auth/staff/refresh or unauthorizedHandler on 401 for staffAuth: false customer endpoints (#14 /pin & A-10 /customer/me)', async () => {
    const onUnauth = vi.fn();
    setUnauthorizedHandler(onUnauth);
    fetchMock.mockResolvedValue(
      jsonResponse(
        { error: { code: 'UNAUTHENTICATED', message: 'Verify phone via WhatsApp', retryable: false, request_id: 'c1' } },
        401,
      ),
    );

    await expect(apiClient.get('/orders/ord-123/pin', { staffAuth: false })).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHENTICATED',
    });
    await expect(apiClient.get('/customer/me', { staffAuth: false })).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHENTICATED',
    });

    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/auth/staff/refresh'))).toBe(false);
    expect(onUnauth).not.toHaveBeenCalled();
  });

  it('attaches UUIDv4 Idempotency-Key, preserves key verbatim across 503/409 retries, omits Content-Type on FormData, sends JSON + credentials, and parses structured errors + Retry-After', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true }, 200));
    await apiClient.post('/checkout/sessions/sid-1/cod', { menu_version: 1 }, { idempotent: true, staffAuth: false });
    const autoHeaders = fetchMock.mock.calls[0]?.[1]?.headers as Headers;
    expect(autoHeaders.get('Idempotency-Key')).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );

    const attemptKey = '9f1e2d3c-4b5a-4111-8222-333344445555';
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse(
          {
            error: {
              code: 'GATEWAY_TIMEOUT_RETRY',
              message: 'Gateway busy',
              retryable: true,
              details: { attempt: 1 },
              request_id: 'req-503',
            },
          },
          503,
          { 'Retry-After': '2' },
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            error: {
              code: 'IDEMPOTENCY_IN_PROGRESS',
              message: 'In flight',
              retryable: true,
              request_id: 'req-409',
            },
          },
          409,
        ),
      );

    await expect(
      apiClient.post('/checkout/sessions/sid-1/prepaid', { menu_version: 1 }, { idempotent: true, idempotencyKey: attemptKey, staffAuth: false }),
    ).rejects.toMatchObject({
      code: 'GATEWAY_TIMEOUT_RETRY',
      retryable: true,
      retryAfterSec: 2,
      requestId: 'req-503',
      details: { attempt: 1 },
    });

    await expect(
      apiClient.post('/checkout/sessions/sid-1/prepaid', { menu_version: 1 }, { idempotent: true, idempotencyKey: attemptKey, staffAuth: false }),
    ).rejects.toMatchObject({
      code: 'IDEMPOTENCY_IN_PROGRESS',
      status: 409,
      requestId: 'req-409',
    });

    const retry1Headers = fetchMock.mock.calls[1]?.[1]?.headers as Headers;
    const retry2Headers = fetchMock.mock.calls[2]?.[1]?.headers as Headers;
    expect(retry1Headers.get('Idempotency-Key')).toBe(attemptKey);
    expect(retry2Headers.get('Idempotency-Key')).toBe(attemptKey);

    // 429 + Retry-After parsing
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many requests',
            details: { window_sec: 60 },
            retryable: true,
            request_id: 'req-429',
          },
        },
        429,
        { 'Retry-After': '45' },
      ),
    );
    await expect(apiClient.post('/auth/staff/login', { phone: '9000000000', pin: '123456' }, { staffAuth: false })).rejects.toMatchObject({
      status: 429,
      code: 'RATE_LIMITED',
      retryAfterSec: 45,
      details: { window_sec: 60 },
      requestId: 'req-429',
    });

    // FormData omits Content-Type while JSON mutation sends application/json + credentials: include
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse({ ok: true }, 200)));
    const fd = new FormData();
    fd.append('file', new Blob(['RIFF....WEBP'], { type: 'image/webp' }), 'dish.webp');
    await apiClient.upload('/admin/menu/item-1/image', fd, { staffAuth: true });
    const upInit = fetchMock.mock.calls[4]?.[1];
    expect(upInit?.credentials).toBe('include');
    expect((upInit?.headers as Headers).has('Content-Type')).toBe(false);

    await apiClient.post('/admin/zones', { name: 'Ramagiri' }, { staffAuth: true });
    const jsonInit = fetchMock.mock.calls[5]?.[1];
    expect(jsonInit?.credentials).toBe('include');
    expect((jsonInit?.headers as Headers).get('Content-Type')).toBe('application/json');

    await apiClient.delete('/customer/addresses/123');
    const [delUrl, delInit] = fetchMock.mock.calls[6] ?? [];
    expect(delUrl).toBe('/api/customer/addresses/123');
    expect(delInit?.method).toBe('DELETE');
    expect(delInit?.credentials).toBe('include');
    expect((delInit?.headers as Headers).get('Content-Type')).toBe('application/json');
    expect(delInit?.body).toBe('{}');
  });

  it('/staff/login handles AUTH_LOCKED_COOLDOWN timer, Admin 2FA OTP / Resend / 10-char Crockford recovery code, and forced pin_change_required -> /staff/change-pin', async () => {
    vi.useFakeTimers();
    window.history.replaceState({}, '', '/staff/login');

    const postSpy = vi
      .spyOn(apiClient, 'post')
      // 1. Locked cooldown error
      .mockRejectedValueOnce(
        new ApiClientError(429, 'AUTH_LOCKED_COOLDOWN', 'Too many failed PINs', { retry_after_sec: 30 }, false),
      )
      // 2. Admin login triggers 2FA OTP challenge
      .mockResolvedValueOnce({ next: 'OTP', challenge_id: 'chal-77' })
      // 3. Resend OTP A-14
      .mockResolvedValueOnce({ sent: true })
      // 4. Verify via 10-char recovery code A-13 returning pin_change_required: true
      .mockResolvedValueOnce({
        user: {
          id: 'adm-1',
          name: 'Owner',
          role: 'ADMIN',
          is_on_duty: true,
          phone_e164: '+919848000001',
          pin_change_required: true,
        },
      });

    render(
      <I18nProvider>
        <AuthPortal view="staff-login" />
      </I18nProvider>,
    );

    fireEvent.change(screen.getByPlaceholderText('98480 00000'), { target: { value: '9848000001' } });
    fireEvent.change(screen.getByPlaceholderText('••••••'), { target: { value: '123456' } });

    await act(async () => {
      fireEvent.submit(screen.getByRole('button', { name: 'Sign In' }).closest('form')!);
    });

    // Cooldown locks button and ticks down cleanly
    expect(screen.getByRole('button', { name: /Locked — Retry in 30s/i })).toBeDisabled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(screen.getByRole('button', { name: 'Sign In' })).toBeEnabled();

    // Submit again -> Admin 2FA OTP challenge
    await act(async () => {
      fireEvent.submit(screen.getByRole('button', { name: 'Sign In' }).closest('form')!);
    });
    expect(screen.getByText('Admin 2-Step Verification')).toBeInTheDocument();

    // Resend OTP (A-14)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Resend WhatsApp OTP' }));
    });
    expect(postSpy).toHaveBeenCalledWith(
      '/auth/staff/login/resend',
      { challenge_id: 'chal-77' },
      { staffAuth: false },
    );
    expect(screen.getByText('A fresh WhatsApp OTP has been sent.')).toBeInTheDocument();

    // Switch to 10-char Crockford Recovery Code mode and submit (strips lowercase / invalid chars -> uppercases)
    fireEvent.click(screen.getByRole('button', { name: /Recovery Code \(10-char\)/i }));
    const recInput = screen.getByPlaceholderText('ABCD2345EF');
    fireEvent.change(recInput, { target: { value: 'ab8k492mz1' } });
    expect((recInput as HTMLInputElement).value).toBe('AB8K492MZ1');

    await act(async () => {
      fireEvent.submit(screen.getByRole('button', { name: /Verify & Open Admin Console/i }).closest('form')!);
    });

    expect(postSpy).toHaveBeenCalledWith(
      '/auth/staff/login/verify',
      { challenge_id: 'chal-77', recovery_code: 'AB8K492MZ1' },
      { staffAuth: false },
    );
    expect(window.location.pathname).toBe('/staff/change-pin');
  });

  it('/pair (A-15) uppercases 8-char Crockford code (filtering ambiguous chars) and routes COUNTER -> /counter and KOT -> /kot (UX:L133, BD-90 d)', async () => {
    window.history.replaceState({}, '', '/pair');
    const postSpy = vi
      .spyOn(apiClient, 'post')
      .mockResolvedValueOnce({
        user: {
          id: 'term-counter',
          name: 'Counter PC',
          role: 'COUNTER',
          is_on_duty: true,
          phone_e164: '+910000000001',
          pin_change_required: false,
        },
      })
      .mockResolvedValueOnce({
        user: {
          id: 'term-kds',
          name: 'Kitchen KDS',
          role: 'KOT',
          is_on_duty: true,
          phone_e164: '+910000000002',
          pin_change_required: false,
        },
      });

    const user = userEvent.setup();
    render(
      <I18nProvider>
        <AuthPortal view="pair" />
      </I18nProvider>,
    );

    const codeInput = screen.getByPlaceholderText('9K4M2P7Q') as HTMLInputElement;
    // Lowercase + ambiguous 'i/l/o/u' should be normalized cleanly per Crockford base32
    await user.type(codeInput, '9ki4m2p7q');
    expect(codeInput.value).toBe('9K4M2P7Q');

    await user.click(screen.getByRole('button', { name: 'Pair & Launch Terminal' }));
    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith(
        '/auth/device/pair',
        { code: '9K4M2P7Q' },
        { staffAuth: false },
      );
      expect(window.location.pathname).toBe('/counter');
    });

    // Pair a KOT terminal -> /kds
    await user.clear(codeInput);
    await user.type(codeInput, 'bv7d349x');
    await user.click(screen.getByRole('button', { name: 'Pair & Launch Terminal' }));
    await waitFor(() => expect(window.location.pathname).toBe('/kot'));
  });
});
