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

// Measured durations (seconds), from CI run 49374898694 (emulated depth
// sensing off, persistent MCP input). Parts include their own cold setup and
// are scheduled independently.
const SECONDS = {
  'ai-setup.mjs': 36, 'ai-workspace.mjs:artifacts': 128, 'ai-workspace.mjs:attachments': 49, 'ai-workspace.mjs:camera': 144,
  'ai-workspace.mjs:camera-monitor': 84, 'ai-workspace.mjs:colors': 49, 'ai-workspace.mjs:conversation': 179, 'ai-workspace.mjs:hidden': 93,
  'ai-workspace.mjs:layout': 121, 'ai-workspace.mjs:materials': 126, 'ai-workspace.mjs:reasoning': 178, 'ai-workspace.mjs:surface-review': 59, 'ai-workspace.mjs:couch-move': 100,
  'ai-workspace.mjs:surfaces': 127, 'ai-workspace.mjs:voice-camera': 60, 'ai-workspace.mjs:workspace-grip': 50, 'ask-ai-items.mjs': 90, 'auto-align.mjs': 57,
  'auto-walls.mjs': 26, 'busy-delete.mjs': 63, 'capture-align.mjs': 47, 'capture-import.mjs': 24,
  'ceiling.mjs': 65, 'cut-status.mjs': 25, 'dock.mjs': 123, 'edit-snapping.mjs': 18,
  'far-drag.mjs': 22, 'furniture-finishes.mjs': 60, 'first-steps.mjs': 45, 'fixtures-and-review.mjs': 83, 'handles.mjs': 34, 'inspector.mjs:editing': 133,
  'inspector.mjs:hidden': 141, 'inspector.mjs:hidden-edit': 44, 'measure-and-door.mjs': 54, 'menu-over-walls.mjs': 17,
  'menu-up-tools.mjs': 155, 'new-user-flow.mjs': 27, 'pin-drag.mjs': 21, 'plan-a-bar.mjs': 120, 'plan-a-bathroom.mjs': 90, 'plan-a-bedroom.mjs': 120, 'reentry.mjs': 53,
  'room-flow.mjs': 27, 'see-through.mjs:geometry': 148, 'see-through.mjs:history': 123, 'show-layers.mjs': 43,
  'space-setup.mjs': 57, 'start-over.mjs': 57, 'wall-controls.mjs': 30,
};
const DEFAULT_S = 60;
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
    : file === 'inspector.mjs' ? ['editing','hidden','hidden-edit']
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
  for (const f of [...scenarios].sort((a, b) => cost(b) - cost(a) || a.label.localeCompare(b.label))) {
    // Keep costly AI parts on separate runners when there are enough shards.
    const eligible = f.file === 'ai-workspace.mjs' ? groups.filter(g => !g.files.some(x => x.file === f.file)) : groups;
    const g = (eligible.length ? eligible : groups).reduce((best, x) => (x.s < best.s ? x : best));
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
