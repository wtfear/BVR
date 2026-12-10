import { describe, expect, it } from 'vitest';
import { parseInitialAssets, sizes } from '../lib/bundle-size.mjs';

describe('parseInitialAssets', () => {
  it('collects module entry, modulepreloads and stylesheets, ignoring icons and non-module scripts', () => {
    const html = `
      <link rel="icon" href="/favicon.svg">
      <script type="module" crossorigin src="/assets/index-abc.js"></script>
      <link rel="modulepreload" crossorigin href="/assets/vendor-def.js">
      <link rel="stylesheet" crossorigin href="/assets/index-123.css">
      <script src="/legacy.js"></script>`;
    expect(parseInitialAssets(html).sort()).toEqual(['/assets/index-123.css', '/assets/index-abc.js', '/assets/vendor-def.js']);
  });
});

describe('sizes', () => {
  it('gzip of highly repetitive input is far below raw size', () => {
    const s = sizes(Buffer.from('a'.repeat(10_000)));
    expect(s.raw).toBe(10_000);
    expect(s.gzip).toBeLessThan(200);
  });
});
