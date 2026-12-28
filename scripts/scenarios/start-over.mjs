// Start over from the wrist menu clears the plan and the scan after a
// confirming second press; Undo brings the plan back. Also: a wall drawn into
// a doorway is refused with a reason, and the page's import buttons are real
// buttons (reachable with the keyboard).
import { isDeepStrictEqual } from 'node:util';
import { cli, clickWristControl, enterXR, ensureSession, errorsSinceReload, freshApp, makeChecker, openPlanFiles, pinch, setState, sleep, state, LEFT, RIGHT } from '../lib.mjs';

const { check, failed } = makeChecker();
await ensureSession();
const app = await freshApp();
setState(app, 'resetRequested', true);
await sleep(300);
setState(app, 'captureFixtureFile', 'capture-room.zip');
setState(app, 'captureFixtureRequested', true);
for (let i = 0; i < 40 && !state(app).captureLoaded; i++) await sleep(250);

const page = openPlanFiles();
const buttons = page.filter((e) => e.role === 'button' && e.visible).map((e) => e.name);
check('Import plan and Import photo scan are buttons', buttons.includes('Import plan') && buttons.includes('Import photo scan'), buttons.join(', '));
check('the page has Start over', buttons.includes('Start over'));

await enterXR();
const st = () => state(app);
const pose = (device, position) => cli(['xr', 'set-transform'], { device, position });
pose('headset', { x: 0, y: 1.6, z: 2.0 });
cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 0.6, z: -0.5 } });
pose(RIGHT, { x: 0.2, y: 1.2, z: 1.75 });
pose(LEFT, { x: -0.3, y: 0.9, z: 1.85 });
setState(app, 'importRequested', true);
await sleep(800);

// A wall with a door, then a wall drawn into the doorway.
setState(app, 'tool', 'walls');
await sleep(300);
await pinch({ x: -2.45, y: 0, z: 0 });
await pinch({ x: 2.45, y: 0, z: 0 });
await pinch({ x: 2.45, y: 0, z: 0 });
setState(app, 'tool', 'doors');
await sleep(300);
await pinch({ x: 0, y: 1.0, z: 0 });
check('door placed in the new wall', /door added/.test(st().message), st().message);
const walls = st().walls;
setState(app, 'tool', 'walls');
await sleep(300);
await pinch({ x: 0, y: 0, z: 1.2 });
await pinch({ x: 0, y: 0, z: 0 });
check('a wall into a doorway is refused, with the reason', /cannot meet another in a door opening/.test(st().message) && st().walls === walls, `${st().message} (${walls} -> ${st().walls})`);
await pinch({ x: 0, y: 0, z: 1.2 }); // finish the chain
setState(app, 'tool', 'select');

// Start over from the wrist menu: first press asks, second does it.
pose('headset', { x: 0, y: 1.6, z: 0 });
pose(LEFT, { x: -0.1, y: 1.3, z: -0.4 });
cli(['xr', 'look-at'], { device: 'headset', target: { x: -0.1, y: 1.3, z: -0.4 } });
pose(RIGHT, { x: 0.2, y: 1.1, z: -0.25 });
await sleep(500);
const waitFor = async (predicate) => {
  const deadline=Date.now()+15000;
  do { if(predicate())return true; await sleep(250); }while(Date.now()<deadline);
  return false;
};
await clickWristControl('group-room');
const before = st().walls;
if(before<=0)throw Error('Start over requires a nonempty plan');
const readGeometry=()=>cli(['browser','run','scripts/check-start-over-plan.mjs']).result;
const originalGeometry=readGeometry();
const geometryMatches=()=>isDeepStrictEqual(readGeometry(),originalGeometry);
await clickWristControl('start-over');
check('first press of Start over only asks', st().walls === before && /Press Start over again/.test(st().message), st().message);
await clickWristControl('start-over');
const cleared=await waitFor(()=>st().walls===0&&!st().captureLoaded&&/Undo restores the previous active plan/.test(st().message));
check('second press clears the plan', st().walls === 0, `${st().walls} walls`);
check('and the scan', !st().captureLoaded, String(st().captureLoaded));
check('and says Undo brings the plan back', /Undo restores the previous active plan/.test(st().message), st().message);
if(!cleared)throw Error('Start over did not clear the plan and scan; refusing to test Undo on an unchanged plan');
await clickWristControl('undo');
const restored=await waitFor(()=>st().walls===before&&geometryMatches());
check('Undo restores the original wall and opening geometry', restored, `${st().walls} walls; ${st().message}`);
if(!restored)throw Error('Cannot test restoring the original nonempty plan after failed Undo');

// After a reload Undo is gone: Restore previous plan on the page brings it back.
const kept = st().walls;
setState(app, 'startOverRequested', true);
await sleep(1500);
const errorsBefore = errorsSinceReload();
check('no console errors before the reload', errorsBefore.length === 0, errorsBefore.join(' | '));
cli(['browser', 'reload'], {});
await sleep(4000);
const app2 = (await import('../lib.mjs')).entity('AppState');
let els = openPlanFiles();
const restore = els.find((e) => e.name === 'Restore previous plan' && e.visible);
check('the page offers Restore previous plan after a reload', !!restore);
cli(['browser', 'interact'], { steps: [{ action: 'click', ref: restore.ref }] });
await sleep(600);
els = cli(['browser', 'snapshot']).result.elements;
const option = els.find((e) => e.role === 'button' && /^Before Start over/.test(e.name));
check('it lists the plan from before Start over, with its walls', !!option && new RegExp(`${kept} walls`).test(option.name), option?.name);
cli(['browser', 'interact'], { steps: [{ action: 'click', ref: option.ref }] });
const reloaded=await waitFor(()=>state(app2).walls===kept&&geometryMatches());
check('choosing it brings the plan back', reloaded, `${state(app2).walls} walls`);
if(!reloaded)console.error('Restore geometry mismatch:', JSON.stringify({expected:originalGeometry,actual:readGeometry()}));

const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
