// A room traced with nothing known about it, no scan and no Quest room: one pinch a wall, going around.
// The emulated room is 5.0 x 5.8 m (faces x = +/-2.5, z = -3.4 and 2.4).
import { aim, cli, clickUi, enterXR, ensureSession, errorsSinceReload, freshApp, makeChecker, pinch, setState, sleep, state, targets, LEFT, RIGHT } from '../lib.mjs';

const { check, failed } = makeChecker();
await ensureSession();
const app = await freshApp();
setState(app, 'resetRequested', true);
setState(app, 'captureClearRequested', true);
setState(app, 'spaceSetupHidden', true);
await sleep(400);
await enterXR();
for (let i = 0; i < 30 && state(app).roomSetup !== 'none'; i++) await sleep(300);
for (let i = 0; i < 20 && !targets().some((t) => t.name === 'start-draw'); i++) await sleep(200);
await sleep(400);
await clickUi('start-draw');
await sleep(400);
check('with no room saved, the first card starts tracing', state(app).tool === 'realwall' && /pinch each wall once/.test(state(app).message), `${state(app).tool}; ${state(app).message}`);
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.35, y: 0.8, z: -0.1 } });
const look = async (target) => {
  cli(['xr', 'look-at'], { device: 'headset', target });
  await pinch(target);
  await sleep(200);
};
cli(['xr', 'set-transform'], { device: RIGHT, position: { x: 0.2, y: 1.4, z: -0.2 } });
await look({ x: -1.2, y: 1.7, z: -3.4 });
check('the first wall waits for the next', state(app).walls === 0 && /First wall/.test(state(app).message), state(app).message);
await look({ x: -0.6, y: 1.7, z: 2.4 });
check('the wall opposite is refused', state(app).walls === 0 && /wall between them/.test(state(app).message), state(app).message);
await look({ x: 2.5, y: 1.4, z: -1 });
check('the second meets it at the corner', state(app).walls === 2, `${state(app).walls}; ${state(app).message}`);
await look({ x: -0.6, y: 1.9, z: 2.4 });
check('the third follows on', state(app).walls === 3, `${state(app).walls}; ${state(app).message}`);
if (process.env.SHOTS) { await sleep(300); console.log('SHOT', cli(['browser', 'screenshot']).screenshotPath); }
if (process.env.SHOTS) {
  cli(['xr', 'look-at'], { device: 'headset', target: { x: -2.2, y: 1.4, z: 1.4 } });
  await aim({ x: -2.5, y: 1.7, z: 1.2 });
  await sleep(500);
  console.log('SHOT', cli(['browser', 'screenshot']).screenshotPath);
}
await look({ x: -2.5, y: 1.7, z: 1.2 });
let s = state(app);
const area = Number(/closed: (\d+) sq ft/.exec(s.message)?.[1]);
check('the fourth closes the room, its size right within 2%', s.walls === 4 && Math.abs(area - 312) <= 6, `${s.walls}; ${s.message}`);
cli(['xr', 'look-at'], { device: 'headset', target: { x: -0.1, y: 1.3, z: -0.45 } });
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.1, y: 1.3, z: -0.45 } });
await sleep(600);
await clickUi('undo');
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.35, y: 0.8, z: -0.1 } });
await sleep(300);
check('Undo takes back one pinch', state(app).walls === 3, String(state(app).walls));
await look({ x: -2.5, y: 1.7, z: 1.2 });
check('and tracing carries on from there', state(app).walls === 4 && /closed/.test(state(app).message), `${state(app).walls}; ${state(app).message}`);
check('and the ceiling was measured on the way (8 ft 10 in)', /ceiling 8' 10"/.test(s.message), s.message);
if (process.env.SHOTS) console.log('SHOT', cli(['browser', 'screenshot']).screenshotPath);
setState(app, 'tool', 'select');
await sleep(400);
check('leaving the tool opens the room to name it', state(app).selectedKind === 'room', state(app).message);
setState(app, 'spaceSetupHidden', false);
const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
