// BD-33: apps/web may value-import only @bvr/contracts/types; type-only imports of the root are allowed.
import { describe, it, expect } from 'vitest';
import { ESLint } from 'eslint';
import { fileURLToPath } from 'node:url';

const lint = async (code) => {
  const eslint = new ESLint({ cwd: fileURLToPath(new URL('../../', import.meta.url)) });
  const [r] = await eslint.lintText(code, { filePath: 'apps/web/src/guard-probe.ts' });
  return r.messages.filter((m) => m.ruleId === '@typescript-eslint/no-restricted-imports').map((m) => m.message);
};

// A cold type-aware ESLint start can exceed vitest's 5 s default on a busy machine (seen in a fresh-clone gate run, 2026-12-11).
describe('apps/web contracts import guard (BD-33)', { timeout: 60_000 }, () => {
  it('rejects a value import of the root entry (it pulls zod into the customer bundle)', async () => {
    expect(await lint("import { ROUTES } from '@bvr/contracts';\nexport const x = ROUTES;\n")).toHaveLength(1);
  });
  it('allows the zod-free entry and type-only imports of the root', async () => {
    expect(await lint("import { ERROR_CODES } from '@bvr/contracts/types';\nexport const x = ERROR_CODES;\n")).toEqual([]);
    expect(await lint("import type { ErrorCode } from '@bvr/contracts';\nexport type X = ErrorCode;\n")).toEqual([]);
  });
});
