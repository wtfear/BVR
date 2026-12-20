// BD-147: deploy-prod #29 failed because the deploy job builds only the web, and a screen imported a value from
// @bvr/contracts/types, which resolved to a packages/contracts/dist that only exists after a full build.
// Every value (not type) import of a workspace package must be read from its source by vite.config.ts.
import { describe, expect, it } from 'vitest';
import viteConfig from '../../vite.config.ts?raw';

const sources = import.meta.glob(['../**/*.{ts,tsx}', '!../__tests__/**'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const contractsEntry = import.meta.glob('../../../../packages/contracts/src/types.ts', { query: '?raw', import: 'default', eager: true });

describe('web build reads workspace code from source (BD-147)', () => {
  it('every value import of @bvr/* in apps/web/src is aliased to an existing source file', () => {
    expect(Object.keys(sources).length).toBeGreaterThan(50);
    const valueImports = new Set<string>();
    for (const text of Object.values(sources)) {
      for (const m of text.matchAll(/^import\s+(?!type\b)[^;]*?from\s+'(@bvr\/[^']+)'/gm)) valueImports.add(m[1]!);
    }
    expect([...valueImports]).toEqual(['@bvr/contracts/types']); // the zod-free entry only (BD-33)
    for (const spec of valueImports) expect(viteConfig).toContain(`/^${spec.replace(/\//g, '\\/')}$/`);
    expect(viteConfig).toContain("'../../packages/contracts/src/types.ts'");
    expect(Object.keys(contractsEntry)).toHaveLength(1);
  });
});
