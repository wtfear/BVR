import '@testing-library/jest-dom/vitest';
import 'fake-indexeddb/auto';
import { cleanup, configure } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

// The root `pnpm test:unit` runs ~70 files in parallel; the 1 s default for findBy*/waitFor timed out under that
// load (seen in Slice 3.3: adminPortal #58 PATCH, passing alone). More time changes no assertion.
configure({ asyncUtilTimeout: 5_000 });

if (!globalThis.crypto) {
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: {},
  });
}

if (typeof globalThis.crypto.randomUUID !== 'function') {
  let uuidSeq = 0;
  Object.defineProperty(globalThis.crypto, 'randomUUID', {
    configurable: true,
    value: () => {
      uuidSeq += 1;
      const tail = String(uuidSeq).padStart(12, '0');
      return `00000000-0000-4000-8000-${tail}`;
    },
  });
}

if (typeof window !== 'undefined' && typeof window.matchMedia !== 'function') {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }),
  });
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.sessionStorage.clear();
});
