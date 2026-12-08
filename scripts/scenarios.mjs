// Run every emulator scenario in scripts/scenarios (or the ones named).
//
//   node scripts/scenarios.mjs                 all of them
//   node scripts/scenarios.mjs dock inspector  the ones whose file names match
//   node scripts/scenarios.mjs --shard=2/6     the second of six balanced groups
//   node scripts/scenarios.mjs --list --shard=2/6   print a group's files only
//
// Shards let CI run the scenarios on several machines at once. Groups are
// balanced by how long each scenario took in CI (seconds, below); a new
// scenario counts as DEFAULT_S until it is added there.
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';

const SECONDS = {
  'space-setup.mjs': 45,
  'far-drag.mjs': 40,
  'wall-controls.mjs': 40,
  'pin-drag.mjs': 40,
  'show-layers.mjs': 45,
  'reentry.mjs': 50,
  'auto-align.mjs': 85,
  'auto-walls.mjs': 85,
  'busy-delete.mjs': 111,
  'capture-align.mjs': 132,
  'capture-import.mjs': 43,
  'ceiling.mjs': 114,
  'dock.mjs': 71,
  'edit-snapping.mjs': 51,
  'handles.mjs': 75,
  'inspector.mjs': 44,
  'measure-and-door.mjs': 50,
  'menu-over-walls.mjs': 31,
  'menu-up-tools.mjs': 200,
  'new-user-flow.mjs': 90,
  'room-flow.mjs': 102,
  'see-through.mjs': 232,
  'start-over.mjs': 90,
};
const DEFAULT_S = 90;

const args = process.argv.slice(2);
const shardArg = args.find((a) => a.startsWith('--shard='));
const listOnly = args.includes('--list');
const names = args.filter((a) => !a.startsWith('--'));
let files = readdirSync(new URL('./scenarios/', import.meta.url))
  .filter((f) => f.endsWith('.mjs'))
  .filter((f) => !names.length || names.some((n) => f.includes(n)))
  .sort();

if (shardArg) {
  const [k, n] = shardArg.slice('--shard='.length).split('/').map(Number);
  if (!(n >= 1 && k >= 1 && k <= n)) throw new Error(`bad --shard ${shardArg}`);
  // Longest first, each onto the group with the least time so far.
  const groups = Array.from({ length: n }, () => ({ s: 0, files: [] }));
  const cost = (f) => SECONDS[f] ?? DEFAULT_S;
  for (const f of [...files].sort((a, b) => cost(b) - cost(a) || a.localeCompare(b))) {
    const g = groups.reduce((best, x) => (x.s < best.s ? x : best));
    g.files.push(f);
    g.s += cost(f);
  }
  files = groups[k - 1].files.sort();
  console.log(`shard ${k}/${n}: ${files.join(', ')} (about ${Math.round(groups[k - 1].s / 60)} min)`);
}
if (listOnly) process.exit(0);

let failed = 0;
for (const f of files) {
  const t0 = Date.now();
  console.log(`\n# ${f}`);
  try {
    execFileSync('node', [new URL(`./scenarios/${f}`, import.meta.url).pathname], { stdio: 'inherit', timeout: 600000 });
  } catch {
    failed++;
    console.log(`FAILED ${f}`);
  }
  console.log(`# ${f} took ${Math.round((Date.now() - t0) / 1000)} s`);
}
process.exit(failed ? 1 : 0);
