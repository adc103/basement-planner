// Select-then-handles editing on the demo plan: a drag on a wall's body does
// nothing, the middle handle slides the wall in whole inches, the door handle
// slides the door, and the thumbstick-free path ends with undo restoring it.
import { aim, cli, clickUi, dragAlong, orbs, enterXR, ensureSession, errorsSinceReload, freshApp, makeChecker, pinch, setState, sleep, state } from '../lib.mjs';
import { LEFT, RIGHT, hands } from '../lib.mjs';

const { check, failed } = makeChecker();
await ensureSession();
const app = await freshApp();
setState(app, 'demoRequested', true);
await sleep(500);
await enterXR();
setState(app, 'tool', 'select');

// The demo's nearest wall segment runs x = 0..3.05 m at z = -1.02 m, door in the middle.
await pinch({ x: 0.5, y: 1.0, z: -1.02 });
let s = state(app);
check('pinch selects the wall', s.selectedKind === 'wall' && s.selectionInfo !== '', `${s.selectedKind} ${s.selectionInfo}`);
const before = s.selectionInfo;

await dragAlong([{ x: 0.6, y: 1.2, z: -1.02 }, { x: 0.6, y: 0.6, z: -0.6 }, { x: 0.6, y: 0.2, z: -0.5 }]);
s = state(app);
check('dragging the wall body moves nothing', s.selectionInfo === before, s.selectionInfo);

// Middle (slide) handle: wall midpoint at 36 in high.
const mid = { x: 1.524, y: 0.914, z: -1.016 };
await aim(mid);
await sleep(950);
// A slow runner can take longer than that to dwell.
for (let i = 0; i < 12 && state(app).dimensionHudCount !== 1; i++) await sleep(250);
check('dwelling on a wall handle gives one hint without editing', state(app).dimensionHudCount === 1 && state(app).selectionInfo === before);
await aim({x:.6, y:1.2, z:-1.02});
await sleep(350);
check('leaving the handle removes its hint', state(app).dimensionHudCount === 0);
await dragAlong([mid, { x: 1.52, y: 0.914, z: -0.95 }, { x: 1.52, y: 0.914, z: -0.8 }]);
s = state(app);
const [, ay0] = before.split(',').map(Number);
const [, ay1] = s.selectionInfo.split(',').map(Number);
// Aim moved ~0.22 m toward you at the handle: the wall follows about that far, in whole inches.
check('middle handle slides the wall about as far as the hand moved', ay1 - ay0 >= 4 && ay1 - ay0 <= 14 && Number.isInteger(ay1 - ay0), `y ${ay0} -> ${ay1}; ${s.message}`);

check('undo is available after the move', state(app).canUndo === true);

// The same corner stays selected while its controls give way to live lengths.
const focus = () => cli(['browser','run','scripts/check-edit-focus.mjs']).result;
cli(['xr', 'set-transform'], { device: RIGHT, position: { x: 0.0, y: 1.2, z: ay1 * 0.0254 + 1.0 } });
await sleep(300);
const cz = ay1 * 0.0254;
await aimHold({ x: 0, y: 0.914, z: cz });
const held = focus();
check('holding still keeps the controls visible', held.handles && held.leader, JSON.stringify(held));
await aimStep({ x: .006, y: .914, z: cz });
const steady = state(app);
check('a small hand shift keeps the corner still without live measurements',
  steady.interactionPriority === 'object-drag' && steady.selectionInfo === s.selectionInfo &&
  steady.dimensionHudCount === 0, JSON.stringify([steady.interactionPriority, steady.selectionInfo, s.selectionInfo]));
for (const x of [0.05, 0.1, 0.15]) await aimStep({ x, y: 0.914, z: cz });
const moving = focus();
check('moving replaces controls with live dimensions', !moving.handles && !moving.leader && !moving.rooms && state(app).dimensionHudCount > 0, JSON.stringify(moving));
const shot = cli(['browser', 'screenshot']).screenshotPath;
console.log('mid-drag screenshot', shot);
release();
await sleep(300);
s = state(app);
const returned = focus();
check('release restores controls and clears dimensions', returned.handles && returned.leader && returned.rooms === held.rooms && s.dimensionHudCount === 0, JSON.stringify(returned));
const ax1 = Number(s.selectionInfo.split(',')[0]);
check('corner handle moves the corner about as far as the hand', ax1 >= 4 && ax1 <= 8, `ax 0 -> ${ax1}; ${s.message}`);
cli(['xr', 'set-transform'], { device: RIGHT, position: { x: 0.2, y: 1.2, z: -0.1 } });

// Door: step in front of it, select it, then slide its handle sideways.
const dz = (ay1 * 0.0254);
const dx = (ax1 + (120 - ax1) / 2) * 0.0254;
cli(['xr', 'set-transform'], { device: RIGHT, position: { x: dx, y: 1.2, z: dz + 1.2 } });
await sleep(300);
await pinch({ x: dx, y: 1.3, z: dz });
s = state(app);
check('pinch selects the door', s.selectedKind === 'door', `${s.selectedKind} ${s.selectionInfo}`);
const door0 = Number(s.selectionInfo.split('@')[1]);
// Its move orb (the door's center) slides it; the door's body only selects it.
const orb = orbs().find((o) => o.kind === 'aperture:move');
check('the selected door shows its move orb', !!orb, JSON.stringify(orbs()));
await dragAlong([orb, { ...orb, x: orb.x + 0.127 }, { ...orb, x: orb.x + 0.254 }]);
s = state(app);
const door1 = Number(s.selectionInfo.split('@')[1]);
check('door handle slides the door about as far as the hand moved', door1 - door0 >= 6 && door1 - door0 <= 14, `${door0} -> ${door1}; ${s.message}`);

// Thumbstick right twice nudges the door 2 in toward your right (+x here). Controllers only.
for (let i = 0; i < (hands ? 0 : 2); i++) {
  cli(['xr', 'set-gamepad-state'], { device: RIGHT, axes: [{ index: 0, value: 1 }] });
  await sleep(250);
  cli(['xr', 'set-gamepad-state'], { device: RIGHT, axes: [{ index: 0, value: 0 }] });
  await sleep(250);
}
s = state(app);
const door2 = Number(s.selectionInfo.split('@')[1]);
if (!hands) check('thumbstick nudges the door an inch per flick', door2 === door1 + 2, `${door1} -> ${door2}; ${s.message}`);

// Return the controller to the viewer for the inspector and numeric keypad.
cli(['xr', 'set-transform'], { device: RIGHT, position: { x: .2, y: 1.2, z: -.1 } });
await sleep(450);
const panel = cli(['ecs','find'], { namePattern: 'inspector' }).result.entities[0].entityIndex;
for (const side of ['left', 'right']) {
  const gap = () => cli(['ui', 'inspect'], { entityIndex: panel, selector: '#gap-' + side + '-value' }).result.elements[0];
  check(side + ' gap fits in the inspector', gap().state.visible && !gap().state.clipped);
  await clickUi('gap-' + side);
  for (const key of ['k2', 'k4', 'kok']) await clickUi(key);
  const offset = Number(state(app).selectionInfo.split('@')[1]);
  check(side + ' gap moves the door edge exactly two feet from that end',
    gap().text.includes("2' 0") && (side === 'left' ? offset < door0 : offset > door0), gap().text + ' at ' + offset);
}

const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));

async function aimHold(p) {
  await aim(p);
  await sleep(150);
  cli(['xr', 'set-select-value'], { device: RIGHT, value: 1 });
  await sleep(250);
}
async function aimStep(p) {
  await aim(p);
  await sleep(150);
}
function release() {
  cli(['xr', 'set-select-value'], { device: RIGHT, value: 0 });
}
process.exit(failed() ? 1 : 0);
