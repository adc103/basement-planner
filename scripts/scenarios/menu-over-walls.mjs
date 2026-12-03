// A demo plan fills the view behind the menu; capture what the user sees so
// the menu can be checked for legibility. Writes artifacts/menu-over-walls.png.
import { cli, enterXR, ensureSession, freshApp, makeChecker, setState, sleep } from '../lib.mjs';
import { LEFT, RIGHT, hands } from '../lib.mjs';
const { check, failed } = makeChecker();
await ensureSession();
const app = await freshApp();
setState(app, 'demoRequested', true);
await enterXR();
// Raise the left hand into view, palm up, like checking a watch.
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.05, y: 1.35, z: -0.4 } });
cli(['xr', 'look-at'], { device: 'headset', target: { x: -0.05, y: 1.45, z: -0.6 } });
await sleep(800);
const shot = cli(['browser', 'screenshot'], undefined).screenshotPath;
cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.6, z: -2 } });
check('screenshot taken', !!shot, shot);
process.exit(failed() ? 1 : 0);
