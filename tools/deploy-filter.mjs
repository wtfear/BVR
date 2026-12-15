#!/usr/bin/env node
// Slice 4.7 deploy filter (SLICE_4_PLAN 4.7, owner D10, BD-112). GitHub ignores `paths` / `paths-ignore` on
// `workflow_run` triggers, so deploy-prod.yml asks this script whether a commit needs deploying. It compares the commit
// with the last SUCCESSFUL `production` deployment (GitHub Deployments API), not with the previous push: a code change
// is never skipped because a docs-only push came after it. Skipped only when every changed file is under `docs/`,
// is a `.md` file, or is under `apps/print-agent/` (the agent ships through its own signed release, 4.8).
//   node tools/deploy-filter.mjs --head <sha>     in Actions: needs GITHUB_TOKEN + GITHUB_REPOSITORY, a full clone,
//                                                 and writes deploy=true|false + reason to $GITHUB_OUTPUT
// Tested by tools/test/deploy-filter.test.mjs.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SKIP = [/^docs\//, /\.md$/, /^apps\/print-agent\//];

/** @param {string[]} files repo-relative paths with forward slashes */
export function classify(files) {
  if (files.length === 0) return { deploy: false, reason: 'no files changed' };
  const code = files.find((f) => !SKIP.some((re) => re.test(f)));
  return code ? { deploy: true, reason: `deployable change: ${code}` } : { deploy: false, reason: `only docs / print-agent files changed (${files.length})` };
}

/** @param {Array<{ sha: string, state: string | null }>} deployments newest first; state = latest status of each */
export function lastDeployedSha(deployments) {
  return deployments.find((d) => d.state === 'success')?.sha ?? null;
}

/** @param {{ base: string | null, head: string, cwd?: string }} o */
export function decide({ base, head, cwd }) {
  if (!base) return { deploy: true, reason: 'first deploy: no successful production deployment yet' };
  if (base === head) return { deploy: false, reason: 'already deployed' };
  const git = (...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    git('merge-base', '--is-ancestor', base, head);
  } catch {
    return { deploy: true, reason: `deployed commit ${base.slice(0, 12)} is not an ancestor of ${head.slice(0, 12)} (or unknown here): deploy` };
  }
  const files = git('diff', '--name-only', '--no-renames', base, head).split('\n').map((l) => l.trim()).filter(Boolean);
  return classify(files);
}

async function fromGitHub(head) {
  const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repo } = process.env;
  if (!token || !repo) throw new Error('GITHUB_TOKEN and GITHUB_REPOSITORY are required');
  const api = async (path) => {
    const r = await fetch(`https://api.github.com/repos/${repo}/${path}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' } });
    if (!r.ok) throw new Error(`GitHub API ${path}: HTTP ${r.status}`);
    return r.json();
  };
  const list = await api('deployments?environment=production&per_page=30');
  const withState = [];
  for (const d of list) {
    const [latest] = await api(`deployments/${d.id}/statuses?per_page=1`);
    withState.push({ sha: d.sha, state: latest?.state ?? null });
    if (latest?.state === 'success') break; // newest first: the first success is the answer
  }
  return decide({ base: lastDeployedSha(withState), head });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const i = process.argv.indexOf('--head');
  const head = i > 0 ? process.argv[i + 1] : '';
  if (!/^[0-9a-f]{40}$/.test(head ?? '')) { console.error('usage: deploy-filter.mjs --head <40-hex sha>'); process.exit(2); }
  const out = await fromGitHub(head);
  console.log(`deploy=${out.deploy} (${out.reason})`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `deploy=${out.deploy}\nreason=${out.reason.replace(/\n/g, ' ')}\n`);
}
