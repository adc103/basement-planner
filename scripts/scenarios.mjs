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

// Measured durations (seconds), from CI run 49213151306. Parts include
// their own cold setup and are scheduled independently.
const SECONDS = {
  'ai-setup.mjs': 36,
  'ai-workspace.mjs:conversation': 290, 'ai-workspace.mjs:reasoning': 269,
  'ai-workspace.mjs:artifacts': 206, 'ai-workspace.mjs:materials': 125, 'ai-workspace.mjs:colors': 110, 'ai-workspace.mjs:hidden': 130,
  'ai-workspace.mjs:layout': 153, 'ai-workspace.mjs:camera': 380, 'ai-workspace.mjs:camera-monitor': 175, 'ai-workspace.mjs:attachments': 120, 'ai-workspace.mjs:workspace-grip': 65, 'ai-workspace.mjs:voice-camera': 221, 'ai-workspace.mjs:surfaces': 255, 'ai-workspace.mjs:surface-review': 275,
  'auto-align.mjs': 80, 'auto-walls.mjs': 44, 'busy-delete.mjs': 76,
  'capture-align.mjs': 90, 'capture-import.mjs': 30, 'ceiling.mjs': 90,
  'cut-status.mjs': 40, 'dock.mjs': 409, 'edit-snapping.mjs': 37,
  'far-drag.mjs': 46, 'fixtures-and-review.mjs': 222, 'handles.mjs': 37,
  'inspector.mjs:editing': 246, 'inspector.mjs:hidden': 245, 'inspector.mjs:hidden-edit': 72, 'measure-and-door.mjs': 115, 'menu-over-walls.mjs': 29,
  'menu-up-tools.mjs': 272, 'new-user-flow.mjs': 43, 'pin-drag.mjs': 43,
  'reentry.mjs': 95, 'room-flow.mjs': 46, 'see-through.mjs': 373,
  'see-through.mjs:geometry': 179, 'see-through.mjs:history': 207,
  'show-layers.mjs': 61, 'space-setup.mjs': 71, 'start-over.mjs': 98,
  'wall-controls.mjs': 44,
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
