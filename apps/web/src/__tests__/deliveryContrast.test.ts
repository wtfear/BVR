import { describe, expect, it } from 'vitest';

// Slice 3.6b audit fix (P2, BD-92): the Delivery Boy PWA is the AAA tier, text >= 7:1 (UX:L75, CLAUDE.md §8), read in
// direct sun. Every dark text token used in the delivery portal must reach 7:1 on every light surface token of the
// theme. Light text tokens (for dark fills) are checked against the dark fills they are allowed on.
async function loadNode() {
  const fs = (await import(/* @vite-ignore */ 'node:fs')) as {
    readFileSync: (p: string, enc: 'utf8') => string;
    readdirSync: (p: string) => string[];
  };
  const path = (await import(/* @vite-ignore */ 'node:path')) as { resolve: (...s: string[]) => string };
  const testPath = expect.getState().testPath!;
  return { fs, path, src: path.resolve(testPath, '..', '..') };
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

const LIGHT_SURFACES = ['crisp-white', 'royal-ivory', 'soft-cream', 'warm-ivory', 'danger-soft', 'cod-fill', 'prepaid-soft'];
// The dark fills light text sits on in this portal. prepaid-green carries only the white PREPAID badge, pinned below.
const DARK_FILLS = ['dark-espresso', 'burnt-brown', 'offline-bg'];

describe('Delivery PWA text contrast is AAA, >= 7:1 (UX:L75, BD-92)', () => {
  it('every text-<token> in portals/delivery reaches 7:1 on the surfaces it can sit on', async () => {
    const { fs, path, src } = await loadNode();
    const theme = fs.readFileSync(path.resolve(src, 'styles', 'theme.css'), 'utf8');
    const tokens = new Map<string, string>();
    for (const m of theme.matchAll(/--color-([a-z-]+):\s*(#[0-9A-Fa-f]{6})/g)) tokens.set(m[1]!, m[2]!.toUpperCase());

    const dir = path.resolve(src, 'portals', 'delivery');
    const used = new Set<string>();
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.tsx'))) {
      const code = fs.readFileSync(path.resolve(dir, file), 'utf8');
      for (const m of code.matchAll(/(?<![\w:-])text-([a-z]+(?:-[a-z]+)*)(?![\w/-])/g)) {
        if (tokens.has(m[1]!)) used.add(m[1]!);
      }
    }
    expect(used.size).toBeGreaterThan(3); // the scan really found the portal's text colours

    const failures: string[] = [];
    for (const token of used) {
      const hex = tokens.get(token)!;
      const surfaces = luminance(hex) > 0.4 ? DARK_FILLS : LIGHT_SURFACES;
      for (const surface of surfaces) {
        const ratio = contrast(hex, tokens.get(surface)!);
        if (ratio < 7) failures.push(`text-${token} on ${surface}: ${ratio.toFixed(2)}:1`);
      }
    }
    expect(failures).toEqual([]);
    // UX:L84 Rider Prepaid Solid Badge: white on the solid green.
    expect(contrast(tokens.get('crisp-white')!, tokens.get('prepaid-green')!)).toBeGreaterThanOrEqual(7);
  });
});
