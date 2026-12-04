// Presses every pressable control the user can reach and records what changed
// on screen, in the app state and in the set of controls. Each press starts
// from a fresh app, so one control's effect never hides another's.
//
// For every control it saves three frames: before the press, right after it,
// and after aiming the right controller back at the room (where most tools
// draw their pointer). It flags controls whose press changes little or nothing
// you can see. Output: artifacts/sweep/report.json and per-state contact sheets.
//
//   node scripts/sweep/control-sweep.mjs [stateFilter]
import { mkdirSync, writeFileSync, copyFileSync } from 'node:fs';
import sharp from 'sharp';
import { aim, cli, enterXR, ensureSession, freshApp, pinch, setState, sleep, state, targets, LEFT, RIGHT } from '../lib.mjs';

const OUT = 'artifacts/sweep';
mkdirSync(OUT, { recursive: true });
const only = process.argv[2] ? new RegExp(process.argv[2]) : null;
const ROOM_POINT = { x: 0.3, y: 0.0, z: -1.6 }; // floor in front: tools show their pointer here
const VIEW = { x: -0.05, y: 1.15, z: -1.0 }; // sees the wrist dock and the room ahead
// Fields that tick on their own and say nothing about a press.
const NOISY = new Set(['scanSamples', 'liveLengthIn', 'scanDrawn', 'splatState', 'roomWalls']);

let app;
async function setup() {
  app = await freshApp();
  setState(app, 'demoRequested', true);
  setState(app, 'captureFixtureFile', 'capture-room.zip');
  setState(app, 'captureFixtureRequested', true);
  for (let i = 0; i < 40 && !state(app).captureLoaded; i++) await sleep(250);
  setState(app, 'scanPoseRequested', '22.92,1.5,-0.8');
  await enterXR();
  cli(['xr', 'set-transform'], { device: 'headset', position: { x: 0, y: 1.6, z: 0 } });
  cli(['xr', 'look-at'], { device: 'headset', target: VIEW });
  cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.1, y: 1.3, z: -0.45 } });
  await aim(ROOM_POINT, RIGHT);
  await sleep(700);
}

async function shot(file) {
  let p = '';
  for (let i = 0; i < 2; i++) {
    p = cli(['browser', 'screenshot']).screenshotPath;
    await sleep(150);
  }
  copyFileSync(p, file);
  return file;
}

async function raw(file) {
  const { data, info } = await sharp(file).resize({ width: 480 }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, info };
}
/** Share (%) of pixels that changed visibly between two frames. */
async function diff(a, b) {
  const [x, y] = [await raw(a), await raw(b)];
  let n = 0;
  for (let i = 0; i < x.data.length; i += 3) {
    const d = Math.max(Math.abs(x.data[i] - y.data[i]), Math.abs(x.data[i + 1] - y.data[i + 1]), Math.abs(x.data[i + 2] - y.data[i + 2]));
    if (d > 30) n++;
  }
  return (100 * n) / (x.data.length / 3);
}

const names = () => new Set(targets().map((t) => t.name));
async function press(name) {
  let t;
  for (let i = 0; i < 8 && !t; i++) {
    t = targets().find((x) => x.name === name);
    if (!t) await sleep(250);
  }
  if (!t) throw new Error(`no target ${name}`);
  await pinch(t.position, { after: 600 });
}

// Ways to reach a state beyond plain clicks.
const SEEDS = {
  dock: async () => {},
  inspector: async () => {
    setState(app, 'tool', 'select');
    await sleep(200);
    await pinch({ x: 0.6, y: 1.2, z: -1.02 });
    cli(['xr', 'look-at'], { device: 'headset', target: VIEW });
  },
};

/** Fresh app, seed, then the clicks in `path`. */
async function reach(seed, path) {
  await setup();
  await SEEDS[seed]();
  for (const p of path) await press(p);
  await aim(ROOM_POINT, RIGHT);
  await sleep(500);
}

const report = [];
const seen = new Set();
async function explore(seed, path, depth) {
  const label = [seed, ...path].join('>');
  await reach(seed, path);
  const here = [...names()].filter((n) => !seen.has(`${seed}:${n}`));
  for (const n of here) seen.add(`${seed}:${n}`);
  console.log(`state ${label}: ${here.length} new controls`);
  const children = [];
  for (const name of here) {
    if (only && !only.test(`${label}>${name}`)) continue;
    await reach(seed, path);
    const tag = `${label}>${name}`.replace(/[^a-z0-9>-]/gi, '_').replace(/>/g, '__');
    const s0 = state(app);
    const t0 = names();
    const a = await shot(`${OUT}/${tag}_a.png`);
    let error = '';
    try {
      await press(name);
    } catch (e) {
      error = String(e.message).slice(0, 200);
    }
    const b = await shot(`${OUT}/${tag}_b.png`);
    const s1 = state(app);
    const t1 = names();
    await aim(ROOM_POINT, RIGHT);
    await sleep(400);
    const c = await shot(`${OUT}/${tag}_c.png`);
    const fields = Object.keys(s1).filter((k) => !NOISY.has(k) && JSON.stringify(s0[k]) !== JSON.stringify(s1[k]));
    const added = [...t1].filter((x) => !t0.has(x));
    const removed = [...t0].filter((x) => !t1.has(x));
    const row = {
      state: label,
      control: name,
      error,
      pressDiff: +(await diff(a, b)).toFixed(2),
      aimDiff: +(await diff(a, c)).toFixed(2),
      fields: fields.map((k) => `${k}: ${JSON.stringify(s0[k]).slice(0, 40)} -> ${JSON.stringify(s1[k]).slice(0, 40)}`),
      added,
      removed,
      message: s1.message,
      images: [a, b, c],
    };
    row.flag = error ? 'error' : !fields.length && !added.length && !removed.length && row.pressDiff < 0.3 ? 'dead' : row.pressDiff < 1 && !added.length && !removed.length ? 'tiny' : '';
    report.push(row);
    console.log(`  ${row.flag.padEnd(5)} ${name}  press ${row.pressDiff}%  aim ${row.aimDiff}%  ${fields.join(',')}  +${added.length}/-${removed.length}`);
    if (added.length && depth > 0) children.push(name);
    writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 1));
  }
  for (const c of children) await explore(seed, [...path, c], depth - 1);
}

await ensureSession();
for (const seed of Object.keys(SEEDS)) await explore(seed, [], 2);
console.log(`done: ${report.length} presses, ${report.filter((r) => r.flag).length} flagged`);
