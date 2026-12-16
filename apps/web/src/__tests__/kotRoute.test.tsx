// Slice 3.3 (BD-90 d): the Kitchen screen lives at `/kot` (UX:L133, L173, L199); `/kds` is kept only as a
// client redirect so an old bookmark on the kitchen kiosk still works.
import { render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { apiClient } from '../api/client';
import { roleHomePath } from '../api/staffSession';
import { signInPath } from '../pwa/staffApps';

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

describe('Kitchen route /kot (UX:L133, BD-90 d)', () => {
  it('a KOT terminal’s home is /kot, and /kot sends an expired session to its own pairing page (BD-131)', () => {
    expect(roleHomePath('KOT')).toBe('/kot');
    expect(signInPath('/kot')).toBe('/kot/pair');
    expect(signInPath('/kds')).toBe('/kot/pair');
  });

  it('an old /kds link (with its query) lands on /kot', async () => {
    vi.spyOn(apiClient, 'get').mockImplementation(() => new Promise(() => {}));
    window.history.replaceState(null, '', '/kds?lang=te');
    render(<App />);
    await waitFor(() => expect(window.location.pathname).toBe('/kot'));
    expect(window.location.search).toBe('?lang=te');
  });
});
