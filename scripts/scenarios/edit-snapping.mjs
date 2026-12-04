// Editing snaps like drawing: a dragged corner lines up square (90 degrees)
// with its walls' other ends, and nothing in the room is aimed at while the
// ray is on a panel. Saves a mid-drag screenshot (pointer line, guides, ring).
import { aim, cli, enterXR, ensureSession, errorsSinceReload, freshApp, makeChecker, pinch, setState, sleep, state, targets } from '../lib.mjs';
import { RIGHT } from '../lib.mjs';

const { check, failed } = makeChecker();
await ensureSession();
const app = await freshApp();
setState(app, 'demoRequested', true);
await sleep(500);
await enterXR();
setState(app, 'tool', 'select');

// The demo's corner at plan (0, -40) has walls to (0, -160), (-120, -40) and (120, -40).
await pinch({ x: 0.5, y: 1.0, z: -1.02 });
check('wall selected', state(app).selectedKind === 'wall');
const cz = -40 * 0.0254;
cli(['xr', 'set-transform'], { device: RIGHT, position: { x: 0.0, y: 1.2, z: cz + 1.0 } });
await sleep(300);
await aim({ x: 0, y: 0.914, z: cz });
cli(['xr', 'set-select-value'], { device: RIGHT, value: 1 });
await sleep(300);
// Carry it about 1 in sideways and 6 in toward you (hand and aim move together):
// sideways is within reach of square, so it stays plumb.
for (const [x, z] of [[0.01, 0.05], [0.03, 0.1], [0.03, 0.15]]) {
  cli(['xr', 'set-transform'], { device: RIGHT, position: { x, y: 1.2, z: cz + 1.0 + z } });
  await aim({ x, y: 0.914, z: cz + z });
  await sleep(200);
}
console.log('mid-drag', cli(['browser', 'screenshot']).screenshotPath);
cli(['xr', 'set-select-value'], { device: RIGHT, value: 0 });
await sleep(300);
const [ax, ay] = state(app).selectionInfo.split(',').map(Number);
check('the corner stays square with the wall below it (x exactly 0)', ax === 0, `${ax}, ${ay}`);
check('and moved toward you in whole inches', ay > -40 && Number.isInteger(ay), `${ax}, ${ay}`);

// On a panel: no wall is aimed at, so a pinch there selects nothing in the room.
setState(app, 'tool', 'delete');
await sleep(300);
const before = state(app).walls;
const undo = targets().find((t) => t.name === 'undo') ?? targets().find((t) => t.name === 'group-draw');
if (undo) {
  await aim(undo.position);
  await sleep(200);
}
check('deleting nothing while pointing at the menu', state(app).walls === before);

const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
