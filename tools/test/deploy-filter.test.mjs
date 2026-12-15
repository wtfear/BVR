// Slice 4.7 deploy filter (SLICE_4_PLAN 4.7, owner D10, BD-112): GitHub ignores `paths-ignore` on workflow_run, so the
// deploy compares the new commit with the last SUCCESSFUL production deployment and skips only when every changed
// file is docs-only or print-agent-only. Comparing with the last deployed commit (not the previous push) means a code
// change is never skipped because a docs-only push came after it.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { classify, decide, lastDeployedSha } from '../deploy-filter.mjs';

describe('classify (owner D10: docs/**, **/*.md, apps/print-agent/** never deploy)', () => {
  it('skips when every file is docs, markdown or print agent', () => {
    expect(classify(['docs/DECISIONS.md', 'README.md', 'apps/web/NOTES.md', 'docs/ops/x.csv', 'apps/print-agent/main.go'])).toEqual({ deploy: false, reason: 'only docs / print-agent files changed (5)' });
  });
  it('deploys when any file is code, infra, workflow or lockfile', () => {
    for (const f of ['apps/api/src/app.ts', 'infra/prod/Caddyfile', '.github/workflows/deploy-prod.yml', 'pnpm-lock.yaml', 'packages/db/migrations/0009_x.sql', 'apps/web/index.html']) {
      expect(classify(['docs/a.md', f])).toEqual({ deploy: true, reason: `deployable change: ${f}` });
    }
  });
  it('does not treat look-alikes as docs (a folder named docs inside an app, a .md.ts file, print-agent-x)', () => {
    for (const f of ['apps/web/src/docs/page.tsx', 'apps/web/src/x.md.ts', 'apps/print-agent-tools/a.ts', 'docsite/a.html']) expect(classify([f]).deploy).toBe(true);
  });
  it('an empty change list deploys nothing', () => {
    expect(classify([])).toEqual({ deploy: false, reason: 'no files changed' });
  });
});

describe('lastDeployedSha (GitHub Deployments, newest first)', () => {
  it('is the newest deployment whose latest status is success; failed, in-progress and inactive ones are skipped', () => {
    expect(lastDeployedSha([{ sha: 'c3', state: 'failure' }, { sha: 'c2', state: 'in_progress' }, { sha: 'c1', state: 'success' }, { sha: 'c0', state: 'success' }])).toBe('c1');
  });
  it('is null when nothing ever deployed successfully', () => {
    expect(lastDeployedSha([])).toBeNull();
    expect(lastDeployedSha([{ sha: 'c1', state: 'failure' }, { sha: 'c0', state: null }])).toBeNull();
  });
});

describe('decide against a real git history', () => {
  let repo;
  // Inside a git hook (pre-commit runs this suite) git exports GIT_DIR / GIT_INDEX_FILE / GIT_WORK_TREE: a child git
  // would then act on the REAL repository, not the scratch one (it did on 2026-12-15: core.bare and user.* were
  // written to .git/config). Drop every GIT_* variable before any git runs, and check where git thinks it is.
  for (const k of Object.keys(process.env)) if (k.startsWith('GIT_')) delete process.env[k];
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' }).trim();
  const commit = (files, msg) => {
    for (const f of files) { mkdirSync(dirname(join(repo, f)), { recursive: true }); writeFileSync(join(repo, f), `${msg}\n`); }
    git('add', '-A'); git('commit', '-q', '-m', msg);
    return git('rev-parse', 'HEAD');
  };
  const sha = {};
  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), 'bvr-deploy-filter-'));
    git('init', '-q');
    const top = git('rev-parse', '--show-toplevel').replace(/\\/g, '/').toLowerCase();
    if (!top.endsWith(repo.replace(/\\/g, '/').toLowerCase().split('/').pop())) throw new Error(`git is not in the scratch repo (${top}); refusing to configure it`);
    git('config', 'user.email', 't@example.invalid'); git('config', 'user.name', 't'); git('config', 'commit.gpgsign', 'false');
    sha.base = commit(['apps/api/a.ts'], 'base');
    sha.code = commit(['apps/api/b.ts'], 'code');
    sha.docs = commit(['docs/c.md'], 'docs');
    sha.agent = commit(['apps/print-agent/d.go', 'README.md'], 'agent');
    git('checkout', '-q', '-b', 'other', sha.base);
    sha.diverged = commit(['docs/e.md'], 'other line');
  });
  afterAll(() => rmSync(repo, { recursive: true, force: true }));
  const run = (base, head) => decide({ base, head, cwd: repo });

  it('first deploy (no successful deployment yet) deploys', () => {
    expect(run(null, sha.docs)).toEqual({ deploy: true, reason: 'first deploy: no successful production deployment yet' });
  });
  it('docs-only and print-agent-only commits after the deployed one are skipped', () => {
    expect(run(sha.code, sha.docs).deploy).toBe(false);
    expect(run(sha.code, sha.agent).deploy).toBe(false);
  });
  it('a code change is never skipped because a docs-only push came after it (compares with the deployed commit)', () => {
    expect(run(sha.base, sha.agent)).toEqual({ deploy: true, reason: 'deployable change: apps/api/b.ts' });
  });
  it('the deployed commit itself is a no-op', () => {
    expect(run(sha.code, sha.code)).toEqual({ deploy: false, reason: 'already deployed' });
  });
  it('deploys when the deployed commit is not an ancestor (history rewritten) or unknown to this clone', () => {
    expect(run(sha.code, sha.diverged).deploy).toBe(true);
    expect(run('0'.repeat(40), sha.docs).deploy).toBe(true);
  });
});
