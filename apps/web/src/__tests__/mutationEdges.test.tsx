// Mutation run 2026-12-20 (Stryker, owner: "do mutation test on all the new features"): edges of the 19 Dec change list
// that the first tests never reached. BD-138 f (map links), BD-138 g (WhatsApp channel), BD-141 (price change), BD-142.
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { repriceBody } from '../api/menuReprice';
import { I18nProvider } from '../i18n/I18nProvider';
import { validatePrintSlipConfig } from '../portals/admin/adminUtils';
import { pinFromMapLink } from '../portals/customer/mapLink';
import { channelJoined, channelUrlFrom, WhatsAppChannelButton, WhatsAppChannelPrompt } from '../portals/customer/whatsappChannel';

const NO_PIN = { ok: false, reason: 'NO_PIN' };
const at = (lat: number, lng: number) => ({ ok: true, lat, lng });

describe('map links: only Google, only real coordinates (BD-138 f)', () => {
  it('refuses look-alike hosts and accepts Google on any country domain', () => {
    expect(pinFromMapLink('https://evilgoogle.com/maps/@17.05,79.26,15z')).toEqual(NO_PIN);
    expect(pinFromMapLink('https://google.com.evil.in/maps/@17.05,79.26,15z')).toEqual(NO_PIN);
    expect(pinFromMapLink('https://maps.google.com/@17.05,79.26,15z')).toEqual(at(17.05, 79.26));
    expect(pinFromMapLink('https://www.google.co.in/maps/@17.05,79.26,15z')).toEqual(at(17.05, 79.26));
    expect(pinFromMapLink('https://www.google.de/maps/@17.05,79.26,15z')).toEqual(at(17.05, 79.26));
    expect(pinFromMapLink('http://maps.google.com/@17.05,79.26')).toEqual(at(17.05, 79.26));
  });
  it('both short-link hosts ask for the long link', () => {
    for (const s of ['https://maps.app.goo.gl/AbC123', 'https://goo.gl/maps/AbC123']) expect(pinFromMapLink(s)).toEqual({ ok: false, reason: 'SHORT_LINK' });
  });
  it('the poles and the date line are allowed, one step past them is not', () => {
    expect(pinFromMapLink('90,180')).toEqual(at(90, 180));
    expect(pinFromMapLink('-90,-180')).toEqual(at(-90, -180));
    expect(pinFromMapLink('90.1,79')).toEqual(NO_PIN);
    expect(pinFromMapLink('17,180.5')).toEqual(NO_PIN);
    expect(pinFromMapLink('17.05,')).toEqual(NO_PIN);
  });
  it('whole-number coordinates in the marker, the centre and geo: links; six decimals kept', () => {
    expect(pinFromMapLink('https://www.google.com/maps/place/X/data=!3d17!4d79')).toEqual(at(17, 79));
    expect(pinFromMapLink('https://www.google.com/maps/@17,79,15z')).toEqual(at(17, 79));
    expect(pinFromMapLink('https://www.google.com/maps/dir/?api=1&destination=17.05,79.26')).toEqual(at(17.05, 79.26));
    expect(pinFromMapLink('  geo:17.05,79.26')).toEqual(at(17.05, 79.26));
    expect(pinFromMapLink('mygeo:17.05,79.26')).toEqual(NO_PIN);
    expect(pinFromMapLink('17.0512345678,79.2')).toEqual(at(17.051235, 79.2));
  });
  it('empty, too long or broken % codes give no pin and never throw', () => {
    expect(pinFromMapLink('')).toEqual(NO_PIN);
    const pad = ' '.repeat(2048 - '17.05,79.26'.length);
    expect(pinFromMapLink(`17.05,79.26${pad}`)).toEqual(at(17.05, 79.26)); // exactly the limit
    expect(pinFromMapLink(`17.05,79.26${pad} `)).toEqual(NO_PIN);
    expect(pinFromMapLink('geo:%E0%A4%A')).toEqual(NO_PIN);
    expect(pinFromMapLink('https://www.google.com/maps/%E0%A4%A/@17.05,79.26')).toEqual(NO_PIN);
    expect(pinFromMapLink('see https://[bad')).toEqual(NO_PIN);
  });
});

describe('WhatsApp channel invite edges (BD-138 g)', () => {
  afterEach(() => { vi.restoreAllMocks(); window.localStorage.clear(); });
  it('a WhatsApp link that is not a channel hides the feature', () => {
    expect(channelUrlFrom('https://whatsapp.com/x/0029Va')).toBeNull();
    expect(channelUrlFrom('https://whatsapp.com/channelx/0029Va')).toBeNull();
  });
  it('the Place button has the focus, Escape closes, and nothing listens after it is gone', async () => {
    const onClose = vi.fn();
    const { unmount } = render(<I18nProvider><WhatsAppChannelPrompt url="https://whatsapp.com/channel/abc" onPlace={vi.fn()} onClose={onClose} /></I18nProvider>);
    expect(screen.getByRole('button', { name: 'Place my order' })).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(onClose).not.toHaveBeenCalled();
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
  it('blocked storage never breaks the invite: it just shows again', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    render(<I18nProvider><WhatsAppChannelPrompt url="https://whatsapp.com/channel/abc" onPlace={vi.fn()} onClose={vi.fn()} /></I18nProvider>);
    await userEvent.click(screen.getByRole('link', { name: /Join our WhatsApp channel/i }));
    expect(channelJoined()).toBe(false);
  });
  it('speaks Telugu when the customer chose Telugu', () => {
    window.localStorage.setItem('bvr_lang', 'te');
    render(<I18nProvider><WhatsAppChannelPrompt url="https://whatsapp.com/channel/abc" onPlace={vi.fn()} onClose={vi.fn()} /></I18nProvider>);
    expect(screen.getByRole('button', { name: 'నా ఆర్డర్ ప్లేస్ చేయండి' })).toBeInTheDocument();
    // Stryker 2026-12-20 (BD-146): every line of the invite in Telugu, none left in English
    expect(screen.getByRole('heading', { name: 'మా WhatsApp ఛానల్‌లో చేరండి' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'మా WhatsApp ఛానల్‌లో చేరండి' })).toHaveAttribute('href', 'https://whatsapp.com/channel/abc');
    expect(screen.getByRole('button', { name: 'మూసివేయండి' })).toBeInTheDocument();
    expect(screen.getByText(/^మా ఆఫర్లు, పండుగ ప్రత్యేకతలు ముందుగా పొందండి/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Join|offers|Place my order/);
    window.localStorage.removeItem('bvr_lang');
  });
  it('the order page button: hidden without a link, in the chosen language, never printed', () => {
    const { container, rerender } = render(<I18nProvider><WhatsAppChannelButton url={null} /></I18nProvider>);
    expect(container.textContent).toBe('');
    rerender(<I18nProvider><WhatsAppChannelButton url="https://whatsapp.com/channel/abc" /></I18nProvider>);
    const link = screen.getByRole('link', { name: 'Join our WhatsApp channel for offers' });
    expect(link).toHaveAttribute('href', 'https://whatsapp.com/channel/abc');
    expect(link.className).toMatch(/print:hidden/);
    expect(link.className).toMatch(/bg-veg-green/);
    window.localStorage.setItem('bvr_lang', 'te');
    render(<I18nProvider><WhatsAppChannelButton url="https://whatsapp.com/channel/abc" /></I18nProvider>);
    expect(screen.getByRole('link', { name: 'ఆఫర్ల కోసం మా WhatsApp ఛానల్‌లో చేరండి' })).toBeInTheDocument();
    window.localStorage.removeItem('bvr_lang');
  });
});

describe('bill settings checks in Admin (BD-142)', () => {
  const errs = (bill: Record<string, unknown>) => validatePrintSlipConfig({ bill } as never);
  it('bill copies 1 to 3 only, whole numbers', () => {
    for (const ok of [1, 2, 3]) expect(errs({ copies: ok }), String(ok)).toEqual([]);
    for (const bad of [0, 4, 1.5]) expect(errs({ copies: bad }), String(bad)).toEqual(['Bill copies: choose 1, 2 or 3.']);
  });
  it('the QR link must be exactly a WhatsApp channel link of at most 120 characters', () => {
    const okUrl = 'https://whatsapp.com/channel/' + 'a'.repeat(120 - 29);
    expect(errs({ qr_url: okUrl })).toEqual([]);
    for (const bad of [okUrl + 'a', 'x https://whatsapp.com/channel/abc', 'https://whatsapp.com/channel/abc/', 'https://whatsapp.com/channel/']) {
      expect(errs({ qr_url: bad }), bad).toHaveLength(1);
    }
  });
});

describe('price change request (BD-141)', () => {
  it('the whole menu sends no category; one group sends its id', () => {
    expect(repriceBody(300, { menu_version: 7 }, 'ALL')).toEqual({ percent_bps: 300, expected_menu_version: 7 });
    expect(repriceBody(-200, { menu_version: 7 }, 'cat-1')).toEqual({ percent_bps: -200, expected_menu_version: 7, category_id: 'cat-1' });
  });
});
