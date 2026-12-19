// BD-138 g (owner, 19 Dec 2026): the WhatsApp channel invite lives on the website only (never in Meta messages),
// never blocks an order, and stops asking on this phone once the customer taps Join. Hidden until the link is set.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18nProvider';
import {
  channelJoined, channelUrlFrom, WhatsAppChannelButton, WhatsAppChannelPrompt,
} from '../portals/customer/whatsappChannel';

const URL_OK = 'https://whatsapp.com/channel/0029VaAbCdEfGhIjKlMnOp12';

describe('channelUrlFrom', () => {
  it('takes only an https WhatsApp channel link; anything else hides the feature', () => {
    expect(channelUrlFrom(` ${URL_OK} `)).toBe(URL_OK);
    expect(channelUrlFrom('https://www.whatsapp.com/channel/0029VaAbCd')).toBe('https://www.whatsapp.com/channel/0029VaAbCd');
    expect(channelUrlFrom(undefined)).toBeNull();
    expect(channelUrlFrom('')).toBeNull();
    expect(channelUrlFrom('http://whatsapp.com/channel/x')).toBeNull();
    expect(channelUrlFrom('https://evil.example/channel/x')).toBeNull();
    expect(channelUrlFrom('https://whatsapp.com.evil.example/channel/x')).toBeNull();
    expect(channelUrlFrom('javascript:alert(1)')).toBeNull();
  });
});

describe('the invite before a cash order', () => {
  beforeEach(() => window.localStorage.clear());

  it('"Place my order" goes on without joining, and the invite comes back next time', async () => {
    const onPlace = vi.fn();
    const user = userEvent.setup();
    render(<I18nProvider><WhatsAppChannelPrompt url={URL_OK} onPlace={onPlace} onClose={vi.fn()} /></I18nProvider>);
    expect(screen.getByRole('dialog', { name: /WhatsApp channel/i })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Place my order' }));
    expect(onPlace).toHaveBeenCalledTimes(1);
    expect(channelJoined()).toBe(false);
  });

  it('"Join" opens the channel in a new tab, is remembered on this phone, and the order can still be placed', async () => {
    const onPlace = vi.fn();
    const user = userEvent.setup();
    render(<I18nProvider><WhatsAppChannelPrompt url={URL_OK} onPlace={onPlace} onClose={vi.fn()} /></I18nProvider>);
    const join = screen.getByRole('link', { name: /Join our WhatsApp channel/i });
    expect(join).toHaveAttribute('href', URL_OK);
    expect(join).toHaveAttribute('target', '_blank');
    expect(join).toHaveAttribute('rel', expect.stringContaining('noopener'));
    await user.click(join);
    expect(channelJoined()).toBe(true);
    expect(onPlace).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Place my order' }));
    expect(onPlace).toHaveBeenCalledTimes(1);
  });

  it('the order page button shows only when a link is set', () => {
    const { rerender } = render(<I18nProvider><WhatsAppChannelButton url={null} /></I18nProvider>);
    expect(screen.queryByRole('link', { name: /WhatsApp channel/i })).toBeNull();
    rerender(<I18nProvider><WhatsAppChannelButton url={URL_OK} /></I18nProvider>);
    expect(screen.getByRole('link', { name: /Join our WhatsApp channel/i })).toHaveAttribute('href', URL_OK);
  });
});
