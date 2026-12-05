// Moving things from across the room. One drag mapping: the held thing sits
// on the end of the ray as on a stick (no switching to the floor), the
// thumbstick pushes it away or pulls it in, and a sideways flick steps it a
// quarter inch, without letting go. The pointer lands on the handle itself.
import { aim, cli, enterXR, ensureSession, errorsSinceReload, freshApp, makeChecker, pinch, setState, sleep, state, RIGHT, hands } from '../lib.mjs';

const { check, failed } = makeChecker();
await ensureSession();
const app = await freshApp();
setState(app, 'demoRequested', true);
await sleep(500);
await enterXR();
setState(app, 'tool', 'select');
const across = () => Number(state(app).selectionInfo.split(',')[1]);

// The demo's near wall runs x = 0..3.05 m at z = -1.02 m; its slide handle is mid-wall, 36 in up.
const mid = { x: 1.524, y: 0.914, z: -1.016 };
// Stand off to the side, about 3.5 m from the handle.
cli(['xr', 'set-transform'], { device: 'headset', position: { x: 5, y: 1.6, z: 0 } });
cli(['xr', 'look-at'], { device: 'headset', target: mid });
cli(['xr', 'set-transform'], { device: RIGHT, position: { x: 4.9, y: 1.25, z: -0.2 } });
await sleep(300);
await pinch({ x: 0.4, y: 1.0, z: -1.02 });
check('wall selected from across the room', state(app).selectedKind === 'wall', state(app).selectedKind);
const y0 = across();

await aim(mid);
await sleep(200);
cli(['xr', 'set-select-value'], { device: RIGHT, value: 1 });
await sleep(400);
// Swing the ray to where the wall should be a foot closer.
for (const k of [0.25, 0.5, 0.75, 1]) {
  await aim({ ...mid, z: mid.z + 0.3048 * k });
  await sleep(120);
}
await sleep(500); // let the smoothing settle
const y1 = across();
check('a foot from across the room: the wall follows the ray', Math.abs(y1 - y0 - 12) <= 2, `${y0} -> ${y1}`);
if (!hands) {
  cli(['xr', 'set-gamepad-state'], { device: RIGHT, axes: [{ index: 0, value: -1 }] });
  await sleep(200);
  cli(['xr', 'set-gamepad-state'], { device: RIGHT, axes: [{ index: 0, value: 0 }] });
  await sleep(300);
  const y2 = across();
  check('then a quarter inch, still holding, with a flick of the thumbstick', Math.abs(Math.abs(y2 - y1) - 0.25) < 1e-6, `${y1} -> ${y2}`);
  console.log('far drag screenshot', cli(['browser', 'screenshot']).screenshotPath);
}
cli(['xr', 'set-select-value'], { device: RIGHT, value: 0 });
await sleep(300);
check('one undo step for the whole drag', /Moved/.test(state(app).message), state(app).message);

// Facing the wall, the thumbstick pushes it away along the ray (no need to walk).
if (!hands) {
  cli(['xr', 'set-transform'], { device: 'headset', position: { x: 1.5, y: 1.6, z: 2.5 } });
  cli(['xr', 'set-transform'], { device: RIGHT, position: { x: 1.6, y: 1.2, z: 2.3 } });
  const z = across() * 0.0254;
  const handle = { x: 1.524, y: 0.914, z };
  await aim(handle);
  await sleep(200);
  cli(['xr', 'set-select-value'], { device: RIGHT, value: 1 });
  await sleep(400);
  const before = across();
  cli(['xr', 'set-gamepad-state'], { device: RIGHT, axes: [{ index: 1, value: -0.8 }] });
  await sleep(500);
  cli(['xr', 'set-gamepad-state'], { device: RIGHT, axes: [{ index: 1, value: 0 }] });
  await sleep(400);
  const after = across();
  check('facing the wall, thumbstick forward pushes it away', before - after > 6, `${before} -> ${after}`);
  cli(['xr', 'set-select-value'], { device: RIGHT, value: 0 });
  await sleep(300);
}

const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
