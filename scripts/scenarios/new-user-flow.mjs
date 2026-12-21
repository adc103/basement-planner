// The first few minutes of a new user, from the walkthrough: import the room,
// draw a wall across it by aiming at the real walls' faces, name both halves,
// slide the wall by pointing, and press the wrist menu with the right hand
// held low. Each step failed in the walkthrough before its fix.
import { cli, enterXR, ensureSession, errorsSinceReload, freshApp, makeChecker, pinch, aim, setState, sleep, state, targets, LEFT, RIGHT } from '../lib.mjs';

const { check, failed } = makeChecker();
await ensureSession();
const app = await freshApp();
setState(app, 'resetRequested', true);
await sleep(300);
await enterXR();
const st = () => state(app);
const pose = (device, position) => cli(['xr', 'set-transform'], { device, position });

// Wrist menu, right hand resting low: the press lands.
pose('headset', { x: 0, y: 1.6, z: 0 });
pose(LEFT, { x: -0.1, y: 1.3, z: -0.4 });
cli(['xr', 'look-at'], { device: 'headset', target: { x: -0.1, y: 1.3, z: -0.4 } });
pose(RIGHT, { x: 0.2, y: 0.9, z: -0.25 });
await sleep(500);
check('a start card in front offers Import room', targets().some((t) => t.name === 'start-import'));
const real = targets().find((t) => t.name === 'group-room');
await pinch(real.position, { after: 500 });
check('wrist menu presses with the right hand held low (Room opens, with Use Space Setup room first)', targets().some((t) => t.name === 'import-room'));
const imp = targets().find((t) => t.name === 'import-room');
await pinch(imp.position, { after: 800 });
check('Import room adds the four Space Setup walls', st().walls === 4, st().message);
check('the start card goes once the room is in', !targets().some((t) => t.name === 'start-import'));
check('and gives the ceiling and the next step', /Ceiling 8' 10"\. Next: Add/.test(st().message), st().message);
pose(LEFT, { x: -0.3, y: 0.9, z: -0.15 });

// A wall across the room, aiming at the base of each real wall (clear of
// the window on the right wall: a wall cannot meet another in a window).
pose('headset', { x: 0, y: 1.6, z: 2.0 });
cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 0.6, z: -0.5 } });
pose(RIGHT, { x: 0.2, y: 1.2, z: 1.75 });
setState(app, 'tool', 'walls');
await sleep(300);
await pinch({ x: -2.45, y: 0, z: 0 });
await aim({ x: 2.45, y: 0, z: -0.04 });
await sleep(350);
check('live readout matches the clear span before committing', Math.abs(st().liveLengthIn - 180.875) < 0.06 &&
  st().wallHint.startsWith("15' 7/8"), st().wallHint);
await pinch({ x: 2.45, y: 0, z: -0.04 });
// IWER's stock sunlit_living_room uses the opposite local wall-plane
// orientation to Quest. With the headset's -Y convention, its 8-inch walls
// have centerlines at +/-94.43 in, giving 184.86 in clear between faces.
// Keep an exact face-to-face regression for this fixture; the transformed
// Quest plane convention and outward extrusion are covered by unit tests.
check('its length reads face to face of the imported real walls (what you would frame)', /^15' 7\/8" wall added/.test(st().message), st().message);
await pinch({ x: 2.45, y: 0, z: -0.04 });
setState(app, 'tool', 'select');
await sleep(300);
await pinch({ x: 1.2, y: 1.5, z: 0 });
await sleep(300);
const [ax, ay, bx, by] = st().selectionInfo.split(',').map(Number);
check('the new wall runs into both real walls (joins them)', Math.abs(ax + 94.43) < 0.5 && Math.abs(bx - 94.43) < 0.5, st().selectionInfo);
check('and stays square', ay === by, st().selectionInfo);

// Name both halves: two rooms, not one big one.
setState(app, 'selectedKind', 'none');
setState(app, 'tool', 'rooms');
await sleep(300);
await pinch({ x: 0, y: 0, z: 1.2 });
await sleep(300);
const south = Number(/(\d+) sq ft/.exec(st().message)?.[1]);
setState(app, 'selectedKind', 'none');
await pinch({ x: 0, y: 0, z: -2 });
await sleep(300);
const north = Number(/(\d+) sq ft/.exec(st().message)?.[1]);
check('the wall splits the room in two', south > 100 && south < 145 && north > 150 && north < 200, `${south} + ${north} sq ft`);

// Slide the wall by pointing further away (no walking).
setState(app, 'selectedKind', 'none');
setState(app, 'tool', 'select');
await sleep(300);
pose('headset', { x: 0, y: 1.6, z: 2.5 });
pose(RIGHT, { x: 0, y: 1.2, z: 1.0 });
await pinch({ x: 1.2, y: 1.5, z: 0 });
await sleep(300);
await aim({ x: 0, y: 0.914, z: 0 }, RIGHT);
await sleep(300);
cli(['xr', 'set-select-value'], { device: RIGHT, value: 1 });
await sleep(400);
for (const z of [-0.05, -0.15, -0.3, -0.45]) {
  await aim({ x: 0, y: 0.914, z }, RIGHT);
  await sleep(250);
}
cli(['xr', 'set-select-value'], { device: RIGHT, value: 0 });
await sleep(400);
const moved = st().selectionInfo.split(',').map(Number);
check('pointing further away slides the wall away', moved[1] < ay - 12, `${ay} -> ${moved[1]}`);

const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
