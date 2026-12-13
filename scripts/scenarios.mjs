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
import { aiWorkspaceParts } from './ai-workspace-parts.mjs';

// Conservative durations (seconds), based on recent CI logs. Parts include
// their own cold setup and are scheduled independently.
const SECONDS = {
  'ai-setup.mjs': 53,
  'ai-workspace.mjs:conversation': 550, 'ai-workspace.mjs:reasoning': 400,
  'ai-workspace.mjs:artifacts': 220, 'ai-workspace.mjs:materials': 150, 'ai-workspace.mjs:colors': 130, 'ai-workspace.mjs:hidden': 180,
  'ai-workspace.mjs:layout': 320, 'ai-workspace.mjs:camera': 500, 'ai-workspace.mjs:voice-camera': 250, 'ai-workspace.mjs:surfaces': 160,
  'auto-align.mjs': 94, 'auto-walls.mjs': 76, 'busy-delete.mjs': 78,
  'capture-align.mjs': 102, 'capture-import.mjs': 39, 'ceiling.mjs': 68,
  'cut-status.mjs': 43, 'dock.mjs': 168, 'edit-snapping.mjs': 30,
  'far-drag.mjs': 65, 'fixtures-and-review.mjs': 104, 'handles.mjs': 44,
  'inspector.mjs:editing': 320, 'inspector.mjs:hidden': 310, 'inspector.mjs:hidden-proximity': 125, 'inspector.mjs:hidden-edit': 125, 'measure-and-door.mjs': 35, 'menu-over-walls.mjs': 26,
  'menu-up-tools.mjs': 157, 'new-user-flow.mjs': 50, 'pin-drag.mjs': 44,
  'reentry.mjs': 86, 'room-flow.mjs': 58, 'see-through.mjs': 373,
  'see-through.mjs:geometry': 185, 'see-through.mjs:history': 215,
  'show-layers.mjs': 61, 'space-setup.mjs': 83, 'start-over.mjs': 65,
  'wall-controls.mjs': 53,
};
const DEFAULT_S = 90;
// Each AI part has a bounded budget, not a single 40-minute serial run.
const TIMEOUT_MS = { 'ai-workspace.mjs': 15 * 60_000 };
const DEFAULT_TIMEOUT_MS = 10 * 60_000;

const args = process.argv.slice(2);
const shardArg = args.find((a) => a.startsWith('--shard='));
const listOnly = args.includes('--list');
const names = args.filter((a) => !a.startsWith('--'));
const files = readdirSync(new URL('./scenarios/', import.meta.url))
  .filter((f) => f.endsWith('.mjs'))
  .filter((f) => !names.length || names.some((n) => f.includes(n)))
  .sort();

let scenarios = files.flatMap(file => {
  const parts = file === 'ai-workspace.mjs' ? aiWorkspaceParts
    : file === 'inspector.mjs' ? ['editing','hidden','hidden-proximity','hidden-edit']
    : shardArg && file === 'see-through.mjs' ? ['geometry', 'history'] : [];
  return parts.length ? parts.map(part => ({ file, label: file+':'+part, args: ['--part='+part] }))
    : [{ file, label: file, args: [] }];
});

if (shardArg) {
  const [k, n] = shardArg.slice('--shard='.length).split('/').map(Number);
  if (!(n >= 1 && k >= 1 && k <= n)) throw new Error(`bad --shard ${shardArg}`);
  // Longest first, each onto the group with the least time so far.
  const groups = Array.from({ length: n }, () => ({ s: 0, files: [] }));
  const cost = (f) => SECONDS[f.label] ?? DEFAULT_S;
  for (const f of [...scenarios].sort((a, b) => Number(b.file==='ai-workspace.mjs')-Number(a.file==='ai-workspace.mjs') || cost(b) - cost(a) || a.label.localeCompare(b.label))) {
    const g = groups.reduce((best, x) => (x.s < best.s ? x : best));
    g.files.push(f);
    g.s += cost(f);
  }
  scenarios = groups[k - 1].files.sort((a,b)=>a.label.localeCompare(b.label));
  console.log(`shard ${k}/${n}: ${scenarios.map(s=>s.label).join(', ')} (about ${Math.round(groups[k - 1].s / 60)} min)`);
}
if (listOnly) process.exit(0);

let failed = 0;
for (const {file, label, args} of scenarios) {
  const t0 = Date.now();
  console.log(`\n# ${label}`);
  const timeout = TIMEOUT_MS[file] ?? DEFAULT_TIMEOUT_MS;
  try {
    execFileSync('node', [new URL(`./scenarios/${file}`, import.meta.url).pathname,...args], { stdio: 'inherit', timeout });
  } catch (error) {
    failed++;
    const reason = error.code === 'ETIMEDOUT' ? `exceeded ${timeout / 1000}s timeout` : error.message;
    console.log(`FAILED ${label}: ${reason}`);
  }
  console.log(`# ${label} took ${Math.round((Date.now() - t0) / 1000)} s`);
}
process.exit(failed ? 1 : 0);
