// BD-134: the pre-push hook runs the suites a push can break, and never fewer than it can know about. What it leaves
// out is run by GitHub CI, whose every job must pass before a deploy (ci-jobs.test.mjs).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { changedFiles, plan } from '../smart-prepush.mjs';

// Inside a hook Git sets GIT_DIR, which beats cwd: without this, the throwaway repository below would be the real one
// (2026-12-17: its `git init` marked the real repository as bare).
for (const k of Object.keys(process.env)) if (k.startsWith('GIT_')) delete process.env[k];

const DOCS = ['verify:docs', 'verify:eol'];
const ALL = [...DOCS, 'verify:fast', 'build:web', 'check:bundle-budget', 'test:pg16', 'agent:test', 'caddy:check', 'host-scripts:check', 'actionlint'];
const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
const forFiles = (...files) => plan({ files });

describe('smart pre-push', () => {
  it.each([
    [['docs/DECISIONS.md', 'README.md', 'docs/brand/logo.png', 'apps/web/README.md'], []],
    [[], []], // nothing new against origin/main
    [['apps/web/src/App.tsx'], ['verify:fast', 'build:web', 'check:bundle-budget']],
    [['packages/contracts/src/menu.ts'], ['verify:fast', 'build:web', 'check:bundle-budget', 'test:pg16']],
    [['apps/api/src/app.ts'], ['verify:fast', 'test:pg16']],
    [['packages/db/migrations/0009_x.sql'], ['verify:fast', 'test:pg16']],
    [['packages/fsm/src/pure/pricing.ts'], ['verify:fast', 'test:pg16']],
    [['infra/dev/init-roles.sql'], ['verify:fast', 'test:pg16']],
    [['apps/print-agent/cmd/agent/main.go'], ['verify:fast', 'agent:test']],
    [['infra/prod/Caddyfile'], ['verify:fast', 'caddy:check', 'host-scripts:check']],
    [['tools/host-scripts-check.mjs'], ['verify:fast', 'host-scripts:check']],
    [['tools/measure-bundle.mjs'], ['verify:fast', 'build:web', 'check:bundle-budget']],
    [['.github/workflows/ci.yml'], ['verify:fast', 'actionlint']],
    [['some/new/place.ts'], ['verify:fast']],
    [['docs/x.md', 'apps/web/src/App.tsx', 'apps/api/src/app.ts'], ['verify:fast', 'build:web', 'check:bundle-budget', 'test:pg16']],
  ])('%j runs the docs checks and %j', (files, more) => {
    expect(forFiles(...files).suites).toEqual([...DOCS, ...more]);
  });

  it.each(['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'tsconfig.base.json', '.nvmrc'])(
    '%s reaches every JavaScript package: web and database suites both run', (f) => {
      for (const s of ['verify:fast', 'build:web', 'test:pg16']) expect(forFiles(f).suites).toContain(s);
    });

  it('an unknown base runs every suite, never none; --full runs verify:slice4', () => {
    expect(plan({ files: null }).suites).toEqual(ALL);
    expect(plan({ files: ['docs/x.md'], full: true }).suites).toEqual(['verify:slice4']);
    expect(plan({ files: null, full: true }).suites).toEqual(['verify:slice4']);
  });

  it('every suite is a real package script; the hook calls the tool and passes its exit code on', () => {
    for (const s of [...ALL.filter((x) => x !== 'actionlint'), 'verify:slice4']) expect(pkg.scripts[s], s).toBeTruthy();
    expect(readFileSync(new URL('../../.githooks/pre-push', import.meta.url), 'utf8')).toMatch(/^#!\/bin\/sh[\s\S]*exec node tools\/smart-prepush\.mjs\s*$/);
  });

  it('reads the branch from real Git: both sides of a move, odd names, not what main did meanwhile, null without a base', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'bvr-prepush-'));
    const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.hooksPath=/dev/null', ...a], { cwd, stdio: 'pipe' });
    const save = (m) => { git('add', '-A'); git('commit', '-qm', m); };
    try {
      git('init', '-q', '-b', 'main');
      writeFileSync(join(cwd, 'old.ts'), 'export const a = 1;\n'); save('base');
      expect(changedFiles(cwd)).toBeNull();
      git('checkout', '-qb', 'work');
      git('mv', 'old.ts', 'new.md'); writeFileSync(join(cwd, 'మెను.ts'), 'x\n'); save('work');
      git('checkout', '-q', 'main'); writeFileSync(join(cwd, 'theirs.ts'), 'x\n'); save('main moved on');
      git('update-ref', 'refs/remotes/origin/main', 'HEAD'); git('checkout', '-q', 'work');
      expect(changedFiles(cwd).sort()).toEqual(['new.md', 'old.ts', 'మెను.ts'].sort());
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }, 30_000); // a dozen real Git processes: over 5 s on a busy Windows PC
});
