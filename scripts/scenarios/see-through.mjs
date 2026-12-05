// See-through with the photo scan: the synthetic capture has grey walls and a
// magenta "room next door" 1.5 m behind its long wall. Marking that real wall
// to remove shows the magenta through it (and only there); keeping it hides it
// again; a half wall shows it above the cut; X-ray opens a window while held.
// Pixels are counted in runtime screenshots. Saves screenshots.
import sharp from 'sharp';
import { aim, cli, clickUi, enterXR, ensureSession, errorsSinceReload, freshApp, makeChecker, pinch, setState, sleep, state, RIGHT } from '../lib.mjs';

const { check, failed } = makeChecker();
await ensureSession();
const app = await freshApp();
setState(app, 'captureClearRequested', true);
await sleep(400);
setState(app, 'fixtureWallsRequested', true);
setState(app, 'captureFixtureFile', 'capture-fixture.zip');
setState(app, 'captureFixtureRequested', true);
for (let i = 0; i < 40 && !state(app).captureLoaded; i++) await sleep(250);
check('capture with photo scan imported', state(app).captureLoaded);
// Where the fit puts it (see capture-align): plan = turn(-17 deg) * capture + t.
{
  const a = (-17 * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  setState(app, 'scanPoseRequested', `-17,${-4 - (c * 3 - s * -2)},${-8 - (s * 3 + c * -2)}`);
}
await enterXR();
cli(['xr', 'set-transform'], { device: 'headset', position: { x: 0, y: 1.6, z: 0 } });
cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.3, z: -8 } });
await sleep(400);

/** Share of the middle of the view that is magenta (the room behind). Several frames: splats sort over a few. */
async function magenta(label) {
  let path = '';
  for (let i = 0; i < 4; i++) {
    path = cli(['browser', 'screenshot']).screenshotPath;
    await sleep(300);
  }
  const img = sharp(path);
  const { width, height } = await img.metadata();
  const w = Math.round(width * 0.5);
  const h = Math.round(height * 0.5);
  const { data, info } = await img.extract({ left: Math.round(width * 0.25), top: Math.round(height * 0.25), width: w, height: h }).raw().toBuffer({ resolveWithObject: true });
  let hits = 0;
  for (let i = 0; i < data.length; i += info.channels) if (data[i] > 140 && data[i + 1] < 100 && data[i + 2] > 140) hits++;
  const share = hits / (w * h);
  console.log(`${label}: ${(share * 100).toFixed(1)}% magenta`, path);
  return share;
}

check('nothing shown while every real wall stands', (await magenta('walls standing')) < 0.002 && state(app).revealCount === 0);

// Select the long real wall (8 m ahead) and remove it from its panel.
setState(app, 'tool', 'select');
await pinch({ x: 0, y: 1.2, z: -8.1 });
check('real wall selected', state(app).selectedKind === 'wall', state(app).selectedKind);
await clickUi('wall-remove');
check('wall marked to remove', /photo scan shows what is behind/.test(state(app).message), state(app).message);
check('one see-through window', state(app).revealCount === 1, `${state(app).revealCount}`);
for (let i = 0; i < 40 && state(app).splatState !== 'ready'; i++) await sleep(250);
check('photo scan loaded', state(app).splatState === 'ready', state(app).splatState);
check("Hyperscape's SPZ is drawn with its own kernel", state(app).splatKernel === 'rayquad', state(app).splatKernel);
setState(app, 'selectedKind', 'none');
await sleep(300);
cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.3, z: -8 } });
const removed = await magenta('wall removed');
check('the room behind shows through the removed wall', removed > 0.05, `${(removed * 100).toFixed(1)}%`);
// Looking away from the window: nothing.
cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.3, z: 8 } });
check('only through the window', (await magenta('looking away')) < 0.002);
cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.3, z: -8 } });

// Photo check shows the grey wall again (the whole scan), not the room behind.
setState(app, 'tool', 'scan');
await sleep(300);
await clickUi('scan-photo');
check('photo check on from the scan panel', state(app).splatPhoto === true);
cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.3, z: -8 } });
const photo = await magenta('photo check');
check('photo check shows the scan as captured (wall in the way)', photo < removed / 3, `${(photo * 100).toFixed(1)}%`);
setState(app, 'tool', 'none');
await sleep(200);
check('leaving the scan tool turns photo check off', state(app).splatPhoto === false);

// Keep it: closed again.
setState(app, 'tool', 'select');
await pinch({ x: 0, y: 1.2, z: -8.1 });
await clickUi('wall-remove');
await sleep(300);
setState(app, 'selectedKind', 'none');
check('kept wall closes the window', state(app).revealCount === 0 && (await magenta('wall kept')) < 0.002);

// Cut-out tool, rectangle: two opposite corners on the real wall.
setState(app, 'tool', 'cutout');
await sleep(200);
await pinch({ x: -1, y: 0.9, z: -8.1 });
check('first corner asks for the opposite one', /opposite corner/.test(state(app).message), state(app).message);
await pinch({ x: 1, y: 2.0, z: -8.1 });
check('rectangle cut-out added', /Cut-out added/.test(state(app).message) && state(app).revealCount === 1, `${state(app).message}; ${state(app).revealCount}`);
setState(app, 'tool', 'none');
const rect = await magenta('rectangle cut-out');
check('the room behind shows through the rectangle', rect > 0.01 && rect < removed, `${(rect * 100).toFixed(1)}%`);
// Solid fills planned walls only in AR: it never covers a cut in a real wall.
setState(app, 'display', 'solid');
await sleep(300);
const solid = await magenta('rectangle cut-out, Solid');
check('Solid still shows the room behind the cut', solid > rect * 0.8, `${(solid * 100).toFixed(1)}% vs ${(rect * 100).toFixed(1)}%`);
setState(app, 'display', 'ghost');
await sleep(300);

// Any shape: a triangle, closed by pinching the first corner again.
setState(app, 'cutoutShape', 'free');
setState(app, 'tool', 'cutout');
await sleep(200);
for (const p of [{ x: -2.5, y: 0.3 }, { x: -1.5, y: 0.3 }, { x: -2, y: 1.6 }, { x: -2.5, y: 0.3 }]) await pinch({ ...p, z: -8.1 });
check('triangle cut-out added', state(app).revealCount === 2, `${state(app).message}; ${state(app).revealCount}`);
setState(app, 'tool', 'none');
const both = await magenta('rectangle and triangle');
check('the triangle shows the room behind too', both > rect, `${(both * 100).toFixed(1)}% vs ${(rect * 100).toFixed(1)}%`);

// Delete removes the one under the ray.
setState(app, 'tool', 'delete');
await sleep(200);
await pinch({ x: 0, y: 1.4, z: -8.1 });
check('Delete removes the cut-out under the ray', state(app).revealCount === 1 && /Cut-out deleted/.test(state(app).message), `${state(app).message}; ${state(app).revealCount}`);
setState(app, 'tool', 'delete');
await pinch({ x: -2, y: 0.6, z: -8.1 });
setState(app, 'tool', 'none');
await sleep(200);
const half = rect;

// A new door cut into the real wall: the room behind shows in the doorway only.
setState(app, 'tool', 'doors');
await sleep(200);
await pinch({ x: 0, y: 1.0, z: -8.1 });
await sleep(300);
check('a door added to a real wall is a new cut', state(app).revealCount === 1, `${state(app).revealCount}; ${state(app).message}`);
setState(app, 'tool', 'none');
const door = await magenta('door cut');
check('the room behind shows through the doorway', door > 0.003 && door < half, `${(door * 100).toFixed(1)}%`);
setState(app, 'tool', 'delete');
await pinch({ x: 0, y: 1.0, z: -8.1 });
await sleep(300);
check('deleting the door closes it', state(app).revealCount === 0, `${state(app).revealCount}`);

// X-ray: hold the trigger on a real surface; the window follows and goes when let go.
setState(app, 'tool', 'xray');
await sleep(300);
await aim({ x: 0, y: 1.3, z: -3 });
cli(['xr', 'set-select-value'], { device: RIGHT, value: 1 });
await sleep(500);
check('X-ray opens a window while held', state(app).revealCount === 1, `${state(app).revealCount}`);
// The emulator's room wall is nearer than the scan's wall, so the scan's grey
// wall is what X-ray finds behind it (and no erase boxes left over from before).
check('X-ray shows what the scan has behind that spot', (await magenta('xray')) < 0.002);
cli(['xr', 'set-select-value'], { device: RIGHT, value: 0 });
await sleep(500);
check('and closes on release', state(app).revealCount === 0, `${state(app).revealCount}`);

const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
