// Only reuse emulator evidence from a successful PR testing the exact tree
// now on main. Never trust a branch name, timestamp, or a successful partial run.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const SHA = /^[0-9a-f]{40}$/;
export const artifactName = tree => 'emulator-tested-tree-' + tree;
export const emulatorShards = 10;
const expectedJobs = ['checks', 'emulator (smoke)', ...Array.from({length:emulatorShards},(_,i)=>`emulator (${i+1}/${emulatorShards})`)];

export async function findTestedTree({ repo, parents, tree, api }) {
  // A normal two-parent PR merge preserves the PR head. Squash/rebase/direct
  // pushes have no reliable PR identity, so they always run the full suite.
  if (parents.length !== 2 || !parents.every(p => SHA.test(p)) || !SHA.test(tree)) return null;
  const head = parents[1];
  try {
    const { workflow_runs: runs } = await api(
      `repos/${repo}/actions/workflows/test.yml/runs?event=pull_request&status=success&head_sha=${head}&per_page=10`,
    );
    for (const run of runs.slice(0, 5)) {
      if (run.event !== 'pull_request' || run.status !== 'completed' || run.conclusion !== 'success'
          || run.head_sha !== head || run.repository?.full_name !== repo || run.head_repository?.full_name !== repo
          || run.path?.split('@')[0] !== '.github/workflows/test.yml' || !Number.isSafeInteger(run.id)) continue;
      const { artifacts } = await api(`repos/${repo}/actions/runs/${run.id}/artifacts?per_page=100`);
      if (!artifacts.some(a => a.name === artifactName(tree) && a.expired === false)) continue;
      // A green overall status alone is insufficient: skipped jobs are green too.
      const { jobs } = await api(`repos/${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`);
      if (expectedJobs.every(name => jobs.some(j => j.name === name && j.status === 'completed' && j.conclusion === 'success'))) return run.id;
    }
  } catch (error) {
    // Fail closed: a missing artifact, permission/network error, or unknown
    // API shape is a reason to test normally, not a reason to bypass tests.
    console.warn('Could not reuse PR emulator evidence:', error instanceof Error ? error.message : String(error));
  }
  return null;
}

async function main() {
  const git = (...args) => execFileSync('git', args, {encoding:'utf8',timeout:5000}).trim();
  let run = null;
  try {
    const [, ...parents] = git('rev-list','--parents','-n','1','HEAD').split(' ');
    const tree = git('rev-parse','HEAD^{tree}');
    const api = async route => JSON.parse(execFileSync('gh',['api',route],{
      encoding:'utf8',timeout:8000,stdio:['ignore','pipe','pipe'],
    }));
    run = await findTestedTree({repo:process.env.GITHUB_REPOSITORY,parents,tree,api});
  } catch (error) {
    console.warn('Running the full emulator suite:', error instanceof Error ? error.message : String(error));
  }
  console.log(run === null ? 'No exact successful PR tree; running full emulator suite.'
    : `Exact tree already passed emulator tests in PR workflow run ${run}; reusing those results.`);
  appendFileSync(process.env.GITHUB_OUTPUT, `reuse=${run !== null}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
