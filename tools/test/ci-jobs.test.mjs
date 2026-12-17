// BD-134: CI runs the checks of verify:slice4 in parallel jobs. This file proves that the split lost none of them, and
// that a deploy still waits for every job.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { JOBS, ELSEWHERE, leafSteps } from '../ci-job.mjs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const ci = read('.github/workflows/ci.yml').replace(/\r\n/g, '\n');
/** job id -> its text in ci.yml */
const jobs = Object.fromEntries(ci.split(/^jobs:$/m)[1].split(/^(?= {2}[\w-]+:$)/m).map((t) => [/^ {2}([\w-]+):$/m.exec(t)?.[1], t]).filter(([id]) => id));

describe('parallel CI', () => {
  it('every step of verify:slice1 to verify:slice4 runs in exactly one job, and no job names a step that is gone', () => {
    const planned = [...Object.values(JOBS).flat(), ...Object.keys(ELSEWHERE)];
    expect([...planned].sort()).toEqual(leafSteps().map((s) => s.id).sort());
    expect(new Set(planned).size).toBe(planned.length);
    expect(planned.length).toBeGreaterThanOrEqual(27);
  });

  it('ci.yml has those jobs and each runs its own part', () => {
    expect(Object.keys(jobs)).toEqual(['verify', 'pg16-backend', 'web-e2e', 'prod-checks', 'print-agent', 'gitleaks']);
    for (const id of Object.keys(JOBS)) expect(jobs[id], id).toContain(`- run: node tools/ci-job.mjs ${id}\n`);
  });

  it('the steps done elsewhere are really done there', () => {
    expect(ELSEWHERE).toEqual({ static: 'verify', 'agent-test': 'print-agent', gitleaks: 'gitleaks' });
    expect(jobs.verify).toContain('- run: pnpm verify:slice0\n');
    expect(jobs.verify).toMatch(/pnpm build:web\n\s+pnpm check:bundle-budget/);
    for (const s of ['runs-on: windows-latest', 'go vet ./...', 'go test -race ./...', 'govulncheck ./...', 'test-install-agent.ps1']) expect(jobs['print-agent']).toContain(s);
    expect(jobs.gitleaks).toMatch(/fetch-depth: 0[\s\S]*gitleaks" git --no-banner --redact --verbose --exit-code 1/);
  });

  it('the old single job\'s extra steps are kept: migrations twice, the seed twice, Chromium', () => {
    expect(jobs['pg16-backend']).toContain("grep -q 'OK (0 applied)' migrate2.log");
    expect(jobs['pg16-backend']).toMatch(/pnpm db:seed\n\s+pnpm db:seed\n/);
    expect(jobs['web-e2e']).toContain('playwright install --with-deps chromium');
  });

  it('a deploy needs the whole ci run: no job may be skipped, ignored or left out of it', () => {
    expect(ci).not.toMatch(/continue-on-error:/);
    expect(ci).not.toMatch(/^ {4}if:/m); // GitHub counts a skipped job as success
    const deploy = read('.github/workflows/deploy-prod.yml');
    expect(deploy).toMatch(/workflow_run:\s+workflows: \[ci\]\s+types: \[completed\]\s+branches: \[main\]/);
    expect(deploy).toContain("github.event.workflow_run.conclusion == 'success' &&");
    expect(deploy).toMatch(/needs: decide\s+if: needs\.decide\.outputs\.deploy == 'true'/);
  });
});
