// BD-131: Admin, Delivery, Counter and Kitchen are four installable apps on one origin. Each has its own manifest in
// the first HTML, signs in inside its own scope, and offers an install button on its sign-in page.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { ApiClientError, apiClient } from '../api/client';
import { I18nProvider } from '../i18n/I18nProvider';
import AuthPortal from '../portals/auth';
import { captureInstallPrompt } from '../pwa/installPrompt';
import { STAFF_APPS, changePinPath, manifestHref, signInPath, staffAppFor } from '../pwa/staffApps';
import { STAFF_PAGES, renderStaffDocument } from '../pwa/staffDocument';

type Fs = { readFileSync(p: string, e: 'utf8'): string; readFileSync(p: string): Uint8Array };
async function files() {
  const spec = ['node:fs', 'node:path'];
  const fs = (await import(/* @vite-ignore */ spec[0]!)) as Fs;
  const path = (await import(/* @vite-ignore */ spec[1]!)) as { resolve(...s: string[]): string };
  const web = path.resolve(expect.getState().testPath!, '..', '..', '..');
  return { text: (p: string) => fs.readFileSync(path.resolve(web, p), 'utf8'), bytes: (p: string) => fs.readFileSync(path.resolve(web, p)) };
}

const open = (path: string) => window.history.replaceState(null, '', path);
const auth = (path: string, view: 'staff-login' | 'pair') => {
  open(path);
  return render(<I18nProvider><AuthPortal view={view} /></I18nProvider>);
};

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.head.querySelectorAll('link[rel="manifest"]').forEach((l) => l.remove());
  open('/');
});

describe('each staff app’s manifest', () => {
  it('has its own id, start page, scope and icon, and its scope holds every page of that portal in App.tsx', async () => {
    const { text, bytes } = await files();
    const routes = [...text('src/App.tsx').matchAll(/<Route path="([^"]+)"/g)].map((m) => m[1]!);
    const seen = new Set<string>();
    for (const app of STAFF_APPS) {
      const m = JSON.parse(text(`public${manifestHref(app)}`));
      expect(m).toMatchObject({ id: app.base, start_url: app.base, scope: app.base, name: app.name, short_name: app.shortName, display: 'standalone' });
      expect(m.short_name.length, 'fits under a phone icon').toBeLessThanOrEqual(12);
      expect(m.icons.map((i: { sizes: string; purpose: string }) => `${i.sizes} ${i.purpose}`)).toEqual(['192x192 any', '512x512 any', '512x512 maskable']);
      for (const icon of m.icons as Array<{ src: string; sizes: string }>) {
        const png = bytes(`public${icon.src}`);
        const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
        expect([...png.slice(0, 4)], icon.src).toEqual([0x89, 0x50, 0x4e, 0x47]);
        expect(`${view.getUint32(16)}x${view.getUint32(20)}`, icon.src).toBe(icon.sizes);
      }
      const own = routes.filter((r) => r === app.base || r.startsWith(`${app.base}/`));
      expect(own, app.key).toEqual(expect.arrayContaining([app.base, app.signIn]));
      // Pre-built pages and routes are the same list: a new page without its own HTML would offer the customer app.
      expect(STAFF_PAGES.filter((p) => p.app === app).map((p) => p.path).sort(), app.key).toEqual([...own].sort());
      seen.add(String.fromCharCode(...bytes(`public${m.icons[0].src}`).slice(-400)));
    }
    expect(seen.size, 'four different icons').toBe(4);
    expect(JSON.parse(text('public/manifest-delivery.webmanifest')).orientation).toBe('portrait-primary');
    expect(JSON.parse(text('public/manifest-counter.webmanifest')).orientation).toBe('any');
  });

  it('is in the page’s first HTML, alone; the old shared sign-in pages offer no app; a changed template fails the build', async () => {
    const { text } = await files();
    const template = text('index.html');
    const manifests = (html: string) => [...html.matchAll(/<link rel="manifest" href="([^"]+)"/g)].map((m) => m[1]);
    expect(manifests(template)).toEqual(['/manifest.webmanifest']);
    for (const { path, app } of STAFF_PAGES) {
      const html = renderStaffDocument(template, app);
      expect(manifests(html), path).toEqual(app ? [manifestHref(app)] : []);
      expect(html).toContain('<div id="root"></div>');
      if (app) expect(html).toContain(`<title>${app.name}</title>`);
    }
    expect(STAFF_PAGES.filter((p) => !p.app).map((p) => p.path).sort()).toEqual(['/kds', '/pair', '/staff/change-pin', '/staff/login']);
    expect(() => renderStaffDocument(template.replace('rel="manifest"', 'rel="other"'), null)).toThrow(/manifest/);
  });
});

describe('signing in stays inside the app', () => {
  it('knows the app, sign-in page and change-PIN page for a path, and is not fooled by a look-alike', () => {
    expect(['/admin/menu', '/counter', '/kot/pair', '/delivery/'].map((p) => staffAppFor(p)?.key)).toEqual(['admin', 'counter', 'kot', 'delivery']);
    expect(['/', '/order/1', '/administrator', '/staff/login', '/pair'].map(staffAppFor)).toEqual([null, null, null, null, null]);
    expect(['/admin/menu', '/delivery', '/counter/history', '/kot', '/kds', '/staff/change-pin'].map(signInPath)).toEqual(['/admin/login', '/delivery/login', '/counter/pair', '/kot/pair', '/kot/pair', '/staff/login']);
    expect(['/admin', '/delivery/login', '/counter', '/staff/login'].map(changePinPath)).toEqual(['/admin/change-pin', '/delivery/change-pin', '/staff/change-pin', '/staff/change-pin']);
  });

  it.each(STAFF_APPS.map((a) => [a.base, a.signIn] as const))('%s with no session goes to %s, once', async (base, signIn) => {
    vi.spyOn(apiClient, 'get').mockRejectedValue(new ApiClientError(401, 'UNAUTHORIZED', 'no session', undefined, false));
    open(base);
    render(<App />);
    await waitFor(() => expect(window.location.pathname).toBe(signIn));
    expect(await screen.findByRole('button', { name: /Sign In|Pair & Launch/ })).toBeEnabled();
  });

  it('a rider whose PIN must change stays in the Delivery app for it', async () => {
    const me = { id: 'r1', name: 'Rider', role: 'DELIVERY_BOY', is_on_duty: false, phone_e164: '+919848000003', pin_change_required: true };
    vi.spyOn(apiClient, 'post').mockResolvedValueOnce({ user: me });
    vi.spyOn(apiClient, 'get').mockResolvedValue(me);
    open('/delivery/login');
    render(<App />);
    fireEvent.change(await screen.findByPlaceholderText('98480 00000'), { target: { value: '9848000003' } });
    fireEvent.change(screen.getByPlaceholderText('••••••'), { target: { value: '123456' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Sign In' }).closest('form')!);
    await waitFor(() => expect(window.location.pathname).toBe('/delivery/change-pin'));
    expect(await screen.findByText('Change 6-Digit Staff PIN')).toBeInTheDocument();
  });

  it('a sign-in page inside an app has no link out of it; the old shared pages keep theirs', () => {
    const links = () => screen.queryAllByRole('link').map((a) => a.getAttribute('href'));
    const { unmount } = auth('/delivery/login', 'staff-login');
    expect(links()).toEqual([]);
    unmount();
    auth('/staff/login', 'staff-login');
    expect(links()).toEqual(['/', '/pair']);
  });
});

describe('the install button', () => {
  captureInstallPrompt(); // as main.tsx does, before any portal code has loaded
  const offer = (outcome: 'accepted' | 'dismissed') => {
    const e = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt: vi.fn(async () => {}), userChoice: Promise.resolve({ outcome }) });
    act(() => void window.dispatchEvent(e));
    return e;
  };

  it('uses a prompt that came before the page’s code, opens it once, then shows the manual steps', async () => {
    open('/delivery/login');
    const e = offer('dismissed');
    expect(e.defaultPrevented).toBe(true);
    const link = document.head.appendChild(Object.assign(document.createElement('link'), { rel: 'manifest', href: '/manifest-delivery.webmanifest' }));
    auth('/delivery/login', 'staff-login');
    expect(screen.getByText('Install Bangaru Vakili Delivery')).toBeInTheDocument();
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Install app' })));
    expect(e.prompt).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Install app' })).toBeNull(); // a prompt works only once
    expect(screen.getByText(/browser menu/i)).toBeInTheDocument();
    link.remove();
  });

  it('leaves the customer’s page alone, and gives no card on the old shared page', () => {
    open('/');
    expect(offer('accepted').defaultPrevented).toBe(false);
    auth('/staff/login', 'staff-login');
    expect(screen.queryByText(/^Install /)).toBeNull();
  });

  it('never installs the app of the page the person came from: the manifest is corrected and the old prompt dropped', async () => {
    document.head.appendChild(Object.assign(document.createElement('link'), { rel: 'manifest', href: '/manifest-admin.webmanifest' }));
    open('/admin');
    offer('accepted');
    auth('/counter/pair', 'pair');
    await waitFor(() => expect(document.head.querySelector('link[rel="manifest"]')!.getAttribute('href')).toBe('/manifest-counter.webmanifest'));
    expect(screen.queryByRole('button', { name: 'Install app' })).toBeNull();
  });

  it('gives an iPhone the Share steps, in Telugu when chosen, and nothing inside the installed app', () => {
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)');
    const first = auth('/delivery/login', 'staff-login');
    expect(screen.getByText(/Share/)).toHaveTextContent('Add to Home Screen');
    fireEvent.click(screen.getByRole('button', { name: 'తెలుగు' }));
    expect(screen.getByText(/ఇన్‌స్టాల్/)).toBeInTheDocument();
    first.unmount();
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(display-mode: standalone)' }));
    auth('/delivery/login', 'staff-login');
    expect(screen.queryByText(/ఇన్‌స్టాల్/)).toBeNull();
  });
});
