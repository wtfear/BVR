// tools/deploy-values.mjs (BD-115 setup guide): the owner's filled-in copy never contains a secret.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { FILLABLE, fill } from '../deploy-values.mjs';

const GUIDE = readFileSync(new URL('../../docs/ops/FIRST_DEPLOY_SETUP.md', import.meta.url), 'utf8');

describe('deploy-values', () => {
  it('every {{NAME}} in the guide is on the non-secret list, and the list holds no secret-looking name', () => {
    const asked = [...new Set([...GUIDE.matchAll(/\{\{([A-Z0-9_]+)\}\}/g)].map((m) => m[1]))];
    expect(asked.length).toBeGreaterThan(10);
    for (const n of asked) expect(FILLABLE, n).toContain(n);
    for (const n of FILLABLE) expect(n).not.toMatch(/SECRET|PASSWORD|_PW$|TOKEN|PRIVATE_KEY|ACCESS_KEY|DSN/);
  });
  it('fills known values, marks missing ones, and refuses a secret placeholder', () => {
    const r = fill('host {{RDS_HOST}} ip {{YOUR_PUBLIC_IP}}', { RDS_HOST: 'db.example' });
    expect(r.text).toBe('host db.example ip ‹YOUR_PUBLIC_IP: fill in›');
    expect(r.missing).toEqual(['YOUR_PUBLIC_IP']);
    expect(() => fill('{{RDS_MASTER_PASSWORD}}', { RDS_MASTER_PASSWORD: 'x' })).toThrow(/non-secret/);
  });
  it('the filled-in copy can never be committed (*.local.md is git-ignored)', () => {
    const out = execFileSync('git', ['check-ignore', 'docs/ops/FIRST_DEPLOY_VALUES.local.md'], { encoding: 'utf8', env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))) });
    expect(out.trim()).toBe('docs/ops/FIRST_DEPLOY_VALUES.local.md');
  });
});
