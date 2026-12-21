// The tools keep working while the wrist menu is up. The left ray passes
// through the wrist menu whenever that wrist is raised; it used to count as
// "pointing at a menu" and switched every tool off (no floor dot, walls could
// not be selected). Checks what the tools draw and do, with the menu in view,
// and that pointing the right ray at the menu still hides the floor dot.
import sharp from 'sharp';
import { cli, clickUi, enterXR, ensureSession, errorsSinceReload, freshApp, makeChecker, pinch, aim, setState, sleep, state, targets, LEFT, RIGHT } from '../lib.mjs';

const { check, failed } = makeChecker();
await ensureSession();
const app = await freshApp();
setState(app, 'demoRequested', true);
await sleep(500);
await enterXR();
const wristUp = () => cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.1, y: 1.3, z: -0.45 } });
wristUp();
cli(['xr', 'look-at'], { device: 'headset', target: { x: -0.05, y: 1.2, z: -0.8 } });
await sleep(600);
check('wrist menu open', targets().some((t) => t.name === 'group-room'));

// The floor dot: aim at two floor points; if the dot is drawn, the frames differ where it moved.
async function frame() {
  // Headless screenshots always draw a fresh frame: one is enough.
  const p = cli(['browser', 'screenshot']).screenshotPath;
  return (await sharp(p).removeAlpha().raw().toBuffer({ resolveWithObject: true })).data;
}
function changed(a, b) {
  let n = 0;
  for (let i = 0; i < a.length; i += 3) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 90) n++;
  return n;
}
setState(app, 'tool', 'walls');
// Look between the two floor targets and the raised wrist. The original
// shallow head angle could leave the floor ring at the edge of the rendered
// view, and nearby targets can snap to the same demo-wall corner.
cli(['xr', 'look-at'], { device: 'headset', target: { x: 0.05, y: 0.55, z: -1.4 } });
await sleep(500);
const readCursor = () => cli(['browser','run','scripts/check-spatial-polish.mjs']).result.wallCursor;
async function sampleFloor(target) {
  await aim(target, RIGHT);
  // Let the smoothed right ray settle before sampling the actual mesh.
  await sleep(300);
  const cursor = readCursor();
  const pixels = await frame();
  return {cursor, pixels};
}
const a = await sampleFloor({ x: -0.35, y: 0, z: -1.35 });
const b = await sampleFloor({ x: 0.65, y: 0, z: -1.65 });
const moved = changed(a.pixels, b.pixels);
const distance = a.cursor && b.cursor ? Math.hypot(
  a.cursor.position[0]-b.cursor.position[0], a.cursor.position[2]-b.cursor.position[2]) : 0;
check('floor dot drawn and follows the ray with the menu up',
  a.cursor?.visible && b.cursor?.visible && a.cursor.mesh && b.cursor.mesh &&
  distance > .15 && moved > 30 && targets().some(t=>t.name==='group-room'),
  `${moved} px changed; ${distance.toFixed(3)} m cursor movement; ${JSON.stringify([a.cursor,b.cursor])}`);
cli(['xr', 'look-at'], { device: 'headset', target: { x: -0.05, y: 1.2, z: -0.8 } });
await sleep(300);

// Walls: two corners and a finish add a wall.
const w0 = state(app).walls;
await pinch({ x: 0.0, y: 0, z: -1.4 });
check('a single corner has no New run action', !targets().some(t => t.name === 'finish'));
await pinch({ x: 0.6, y: 0, z: -1.4 }, { after: 500 });
check('a completed segment offers New run', targets().some(t => t.name === 'finish'));
const placed = state(app).walls;
check('the current corner explains how to finish', state(app).wallHint === 'Pinch to finish', state(app).wallHint);
await clickUi('undo');
check('Undo removes the segment but preserves its start', state(app).walls === w0 && state(app).chain === 1, state(app).message);
await clickUi('redo');
check('Redo resumes at the restored endpoint', state(app).walls === placed && state(app).chain === 2, state(app).message);
await pinch({ x: 0.6, y: 0, z: -2.1 }, { after: 500 });
check('continue the restored run', state(app).chain === 3, state(app).message);
await clickUi('undo');
await aim({ x: 1.4, y: 0, z: -1.4 });
await sleep(350);
check('the replacement starts at the prior endpoint', state(app).chain === 2 &&
  Math.abs(state(app).liveLengthIn - 31.5) < 4 && state(app).wallHint.includes('Straight'), state(app).wallHint);
await pinch({ x: 1.4, y: 0, z: -1.4 }, { after: 500 });
check('the replacement extends the run', state(app).chain === 3, state(app).message);
await clickUi('undo');
check('only the replacement is removed', state(app).chain === 2 && state(app).walls === placed, state(app).message);
await pinch({ x: 0.6, y: 0, z: -1.4 }, { after: 500 });
// (It crosses a demo wall, so it may be split in two there.)
check('Wall tool adds a wall with the menu up', state(app).walls > w0 && state(app).chain === 0, `${w0} -> ${state(app).walls}`);

// An unfinished wall chain belongs to its mode, not to the next tool.
const beforeCancel = state(app).walls;
await pinch({x:0.0,y:0,z:-1.65});
await aim({x:0.8,y:0,z:-1.65});
check('wall chain paints a live pooled dimension',state(app).chain===1 && state(app).dimensionHudCount>0);
await clickUi('tool-select');
check('Select cancels unfinished wall chain and clears live dimensions',state(app).activeToolMode==='select' &&
  state(app).chain===0 && state(app).dimensionHudCount===0 && state(app).walls===beforeCancel);

// Select picks a wall.
setState(app, 'tool', 'select');
await sleep(300);
await pinch({ x: 0.6, y: 1.2, z: -1.02 });
check('Select picks a wall with the menu up', state(app).selectedKind === 'wall', state(app).selectedKind);

// Measure takes two points.
setState(app, 'selectedKind', 'none');
setState(app, 'tool', 'measure');
await sleep(300);
await pinch({ x: -0.5, y: 1.0, z: -1.02 });
await pinch({ x: 0.5, y: 1.0, z: -1.02 });
check('Measure works with the menu up', /Measured/.test(state(app).message), state(app).message);

// A menu press still works and does not also land in the room.
const w1 = state(app).walls;
setState(app, 'tool', 'walls');
await sleep(300);
await pinch(targets().find((t) => t.name === 'group-add').position, { after: 500 });
const doors = targets().find((t) => t.name === 'tool-doors');
await pinch(doors.position, { after: 500 });
check('menu press picks the tool', state(app).tool === 'doors', state(app).tool);
check('menu press adds nothing behind the menu', state(app).walls === w1);
// Opening another group to look at its tools keeps the tool you are using.
await pinch(targets().find((t) => t.name === 'group-room').position, { after: 500 });
check('opening another group keeps the current tool', state(app).tool === 'doors', `${state(app).tool}; ${state(app).message}`);

// Every room tool shows where it is aiming: moving the aim moves something on screen.
const ROOM_TOOLS = ['walls', 'doors', 'select', 'delete', 'realwall', 'realdoor', 'cutout', 'measure', 'ceiling', 'place:soffit', 'rooms', 'place:outlet'];
const AIMS = {
  wall: [{ x: -0.3, y: 1.0, z: -1.02 }, { x: 0.3, y: 1.3, z: -1.02 }],
  floor: [{ x: 0.2, y: 0, z: -1.2 }, { x: 0.5, y: 0, z: -1.5 }],
  up: [{ x: 0.0, y: 2.6, z: -0.8 }, { x: 0.4, y: 2.6, z: -0.6 }],
};
setState(app, 'selectedKind', 'none');
for (const tool of ROOM_TOOLS) {
  // place:<preset> is the Place tool with that object chosen.
  const [id, preset] = tool.split(':');
  if (preset) setState(app, 'objectPreset', preset);
  setState(app, 'tool', id);
  await sleep(300);
  let best = 0;
  for (const [where, [p1, p2]] of Object.entries(AIMS)) {
    if (where === 'up') cli(['xr', 'look-at'], { device: 'headset', target: { x: 0.1, y: 2.4, z: -1.0 } });
    await aim(p1, RIGHT);
    const a = await frame();
    await aim(p2, RIGHT);
    const b = await frame();
    best = Math.max(best, changed(a, b));
    if (where === 'up') cli(['xr', 'look-at'], { device: 'headset', target: { x: -0.05, y: 1.2, z: -0.8 } });
    if (best > 30) break;
  }
  check(`${tool}: a pointer shows where it aims`, best > 30, `${best} px`);
}

const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
