// Real walls and doors without tracing: one pinch on a wall finds the whole
// wall from Space Setup (the emulator's room), then, with Space Setup ignored,
// from the lined-up scan, doorway included; one pinch through the doorway
// finds the door. The far wall is z = -3.4 m, 5 m long; the scan's doorway is
// x = 0.5 to 1.4 m.
import { aim, cli, clickUi, enterXR, ensureSession, errorsSinceReload, freshApp, makeChecker, pinch, setState, sleep, state } from '../lib.mjs';
import { LEFT, RIGHT } from '../lib.mjs';

const { check, failed } = makeChecker();
const feet = (msg) => {
  const m = /(\d+)' (\d+)/.exec(msg);
  return m ? Number(m[1]) * 12 + Number(m[2]) : NaN;
};
await ensureSession();
const app = await freshApp();
setState(app, 'resetRequested', true);
setState(app, 'captureClearRequested', true);
await sleep(400);
await enterXR();
await sleep(1500); // Space Setup planes arrive

// Start placing a wall, then switch its footer to trace the real wall.
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.1, y: 1.3, z: -0.45 } });
await sleep(500);
await clickUi('group-add');
await clickUi('tool-walls');
check('Add > Wall immediately places a planned wall', state(app).tool === 'walls', state(app).tool);
await clickUi('tool-realwall');
check('Real activates wall tracing', state(app).tool === 'realwall', state(app).tool);
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.3, y: 0.9, z: -0.15 } });
await sleep(300);
// A pinch on furniture is explained, and pinching a wall next still finds it.
await pinch({ x: 0, y: 0.8, z: -1.9 });
check('a pinch on the sofa says no wall is known there', /No wall known there/.test(state(app).message), state(app).message);
// That half-done pick must not carry into Real door.
setState(app, 'tool', 'realdoor');
await sleep(200);
setState(app, 'tool', 'realwall');
await sleep(200);

// From Space Setup: one pinch, the whole 5 m wall.
await pinch({ x: -1, y: 1.4, z: -3.4 });
let s = state(app);
check('one pinch finds the whole wall from Space Setup', s.walls === 1 && /found from Space Setup/.test(s.message), `${s.walls} walls; ${s.message}`);
// About 5 m minus nothing (the corners are where Space Setup's walls meet): 16' 5" or so.
check('its length is the room wall (within 2 in of 5 m)', Math.abs(feet(s.message) - 197) <= 2, s.message);
await pinch({ x: 2.5, y: 1.4, z: -1 });
s = state(app);
check('the side wall too, meeting it at the corner', s.walls === 2 && /found from Space Setup/.test(s.message), `${s.walls}; ${s.message}`);
await pinch({ x: -2.5, y: 1.7, z: 1.2 });
s = state(app);
check('a wall with a window brings it in', s.walls === 3 && /with 1 window/.test(s.message), `${s.walls}; ${s.message}`);
await pinch({ x: 1, y: 1.4, z: -3.4 });
check('the same wall twice is refused', state(app).walls === 3 && /already in the plan/.test(state(app).message), state(app).message);

// From the scan (Space Setup ignored): import, auto-align, then pinch the far wall.
setState(app, 'resetRequested', true);
setState(app, 'spaceSetupIgnored', true);
setState(app, 'captureFixtureFile', 'capture-room.zip');
setState(app, 'captureFixtureRequested', true);
for (let i = 0; i < 40 && !state(app).captureLoaded; i++) await sleep(250);
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.3, y: 0.9, z: -0.15 } });
setState(app, 'tool', 'scan');
for (let i = 0; i < 40 && state(app).scanFit !== 'proposed'; i++) await sleep(250);
check('scan lined up', state(app).scanFit === 'proposed' && /^Proposed/.test(state(app).message), `${state(app).scanFit}; ${state(app).message}`);
// Tracing uses the scan only once its placement is accepted.
await clickUi('scan-confirm');
check('fit accepted', state(app).scanFit === 'confirmed' && state(app).scanPose !== '', state(app).scanFit);
await clickUi('scan-done');
cli(['xr', 'set-transform'], { device: RIGHT, position: { x: 0.2, y: 1.2, z: -0.1 } });
setState(app, 'tool', 'realwall');
await sleep(200);
await pinch({ x: -1.5, y: 1.4, z: -3.4 });
s = state(app);
check('one pinch finds the wall from the scan, with its opening', s.walls === 1 && /found from the scan: .* with 1 opening/.test(s.message), `${s.walls}; ${s.message}`);
check('its length is the room wall (within 2 in of 5 m)', Math.abs(feet(s.message) - 197) <= 2, s.message);

// Real door: undo, add the wall again without its door... simpler: delete the door, then find it by pointing through.
setState(app, 'tool', 'delete');
await sleep(200);
await pinch({ x: 0.95, y: 1.0, z: -3.4 });
check('door deleted', /Door deleted/.test(state(app).message), state(app).message);
setState(app, 'tool', 'realdoor');
await sleep(200);
await pinch({ x: 0.95, y: 1.0, z: -3.4 });
s = state(app);
check('one pinch through the doorway finds the door (about 35 in)', /Real door found/.test(s.message) && Math.abs(feet(s.message) - 35.4) <= 1, s.message);

setState(app, 'spaceSetupIgnored', false);
cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.2, z: -3.4 } });
await sleep(300);
console.log('walls', cli(['browser', 'screenshot']).screenshotPath);
const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
