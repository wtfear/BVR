// BD-155 (owner, 20 Dec 2026: "check do we handle all the error properly"): a page that crashes while drawing must never
// leave a blank white screen. React 19 empties the root on an uncaught render error; the app then shows a short
// message and a Reload link instead.
import { waitFor } from '@testing-library/react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { rootOptions } from '../crashScreen';

function Broken(): never {
  throw new Error('boom');
}

type ActFlag = { IS_REACT_ACT_ENVIRONMENT?: boolean };

describe('crash screen', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('a crash while drawing shows "Something went wrong" and a Reload link, not a blank page', async () => {
    const flag = globalThis as ActFlag;
    const before = flag.IS_REACT_ACT_ENVIRONMENT;
    flag.IS_REACT_ACT_ENVIRONMENT = false; // as in a real browser: no test helper catches the error first
    vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const el = document.createElement('div');
      document.body.appendChild(el);
      createRoot(el, rootOptions(el)).render(<Broken />);
      await waitFor(() => expect(el.querySelector('[role="alert"]')).not.toBeNull());
      const alert = el.querySelector('[role="alert"]')!;
      expect(alert.textContent).toMatch(/Something went wrong/);
      expect(alert.textContent).toMatch(/ఏదో పొరపాటు జరిగింది/);
      // a plain link to this same page: it reloads even with every script broken, and needs no inline handler (CSP)
      const link = el.querySelector('a')!;
      expect(link.textContent).toBe('Reload');
      expect(link.getAttribute('href')).toBe('');
    } finally {
      flag.IS_REACT_ACT_ENVIRONMENT = before;
    }
  });
});
