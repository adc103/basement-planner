// What a cut in a real wall says it shows: before a capture, before the scan
// is lined up, while it loads, and once it shows. Each step is the actual next
// thing to do, never a promise the preview can't keep.
import { aim, cli, LEFT, clickUi, enterXR, ensureSession, errorsSinceReload, freshApp, makeChecker, pinch, setState, sleep, state } from '../lib.mjs';

const { check, failed } = makeChecker();
await ensureSession();
const app = await freshApp();
setState(app, 'captureClearRequested', true);
await sleep(400);
setState(app, 'fixtureWallsRequested', true);
await enterXR();

/** Mark the long real wall to remove, read what it says, and keep it again. */
async function removeWallSays() {
  setState(app, 'tool', 'select');
  await pinch({ x: 0, y: 1.2, z: -8.1 });
  await clickUi('structure-details');
  await clickUi('wall-remove');
  await sleep(300);
  const said = state(app).message;
  await clickUi('wall-remove');
  await sleep(200);
  setState(app, 'selectedKind', 'none');
  setState(app, 'tool', 'select');
  return said;
}

let said = await removeWallSays();
check('no capture: says to import it', /Marked to remove\. To see what is behind it, import a photo scan on the web page/.test(said), said);

setState(app, 'captureFixtureRequested', true);
for (let i = 0; i < 20 && !state(app).captureLoaded; i++) await sleep(250);
await sleep(300);
said = await removeWallSays();
check('capture not lined up: says to line it up (Align scan)', /Marked to remove\. To see what is behind it, (line up the scan|accept the scan fit)/.test(said), said);

// Lined up where it belongs (see capture-align).
{
  const a = (-17 * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  setState(app, 'scanPoseRequested', `-17,${-4 - (c * 3 - s * -2)},${-8 - (s * 3 + c * -2)}`);
}
await sleep(500);
said = await removeWallSays();
check('lined up: preparing, or already showing', /Marked to remove\. (Preparing the preview|Shows what was scanned behind)/.test(said), said);

// The cut-out tool says the same thing about its new cut.
setState(app, 'tool', 'cutout');
await sleep(200);
await pinch({ x: -1, y: 0.9, z: -8.1 });
await aim({ x: 1, y: 2.0, z: -8.1 });
check('unfinished cut-out displays a pooled dimension',state(app).activeToolMode==='cutout' && state(app).dimensionHudCount===1);
cli(['xr','set-transform'],{device:LEFT,position:{x:-0.1,y:1.3,z:-0.45}});
await sleep(350);
await clickUi('tool-select');
check('Select cancels pending cut-out and hides every dimension',state(app).activeToolMode==='select' &&
  state(app).dimensionHudCount===0 && state(app).revealCount===0);
cli(['xr','set-transform'],{device:LEFT,position:{x:-0.3,y:0.9,z:-0.15}});
setState(app,'tool','cutout');
await sleep(300);
await pinch({ x: -1, y: 0.9, z: -8.1 });
await pinch({ x: 1, y: 2.0, z: -8.1 });
check('a new cut-out is saved and says what it shows', /Cut-out added\. (Preparing the preview|Shows what was scanned behind)/.test(state(app).message) && state(app).revealCount === 1, state(app).message);
setState(app, 'tool', 'select');

const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
