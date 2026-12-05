// Start over from the wrist menu clears the plan and the scan after a
// confirming second press; Undo brings the plan back. Also: a wall drawn into
// a doorway is refused with a reason, and the page's import buttons are real
// buttons (reachable with the keyboard).
import { cli, enterXR, ensureSession, errorsSinceReload, freshApp, makeChecker, pinch, setState, sleep, state, targets, LEFT, RIGHT } from '../lib.mjs';

const { check, failed } = makeChecker();
await ensureSession();
const app = await freshApp();
setState(app, 'resetRequested', true);
await sleep(300);
setState(app, 'captureFixtureFile', 'capture-room.zip');
setState(app, 'captureFixtureRequested', true);
for (let i = 0; i < 40 && !state(app).captureLoaded; i++) await sleep(250);

const page = cli(['browser', 'snapshot']).result.elements;
const buttons = page.filter((e) => e.role === 'button').map((e) => e.name);
check('Import plan and Import capture are buttons', buttons.includes('Import plan') && buttons.includes('Import capture'), buttons.join(', '));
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
setState(app, 'tool', 'none');

// Start over from the wrist menu: first press asks, second does it.
pose('headset', { x: 0, y: 1.6, z: 0 });
pose(LEFT, { x: -0.1, y: 1.3, z: -0.4 });
cli(['xr', 'look-at'], { device: 'headset', target: { x: -0.1, y: 1.3, z: -0.4 } });
pose(RIGHT, { x: 0.2, y: 1.1, z: -0.25 });
await sleep(500);
const open = (name) => targets().find((t) => t.name === name);
await pinch(open('group-plan').position, { after: 500 });
const before = st().walls;
await pinch(open('start-over').position, { after: 500 });
check('first press of Start over only asks', st().walls === before && /Press Start over again/.test(st().message), st().message);
await pinch(open('start-over').position, { after: 1200 });
check('second press clears the plan', st().walls === 0, `${st().walls} walls`);
check('and the scan', !st().captureLoaded, String(st().captureLoaded));
check('and says Undo brings the plan back', /Undo brings the plan back/.test(st().message), st().message);
await pinch(open('undo').position, { after: 500 });
check('Undo brings the plan back', st().walls === before, `${st().walls} walls`);

// After a reload Undo is gone: Restore previous plan on the page brings it back.
const kept = st().walls;
setState(app, 'startOverRequested', true);
await sleep(1500);
const errorsBefore = errorsSinceReload();
check('no console errors before the reload', errorsBefore.length === 0, errorsBefore.join(' | '));
cli(['browser', 'reload'], {});
await sleep(4000);
const app2 = (await import('../lib.mjs')).entity('AppState');
let els = cli(['browser', 'snapshot']).result.elements;
const restore = els.find((e) => e.name === 'Restore previous plan');
check('the page offers Restore previous plan after a reload', !!restore);
cli(['browser', 'interact'], { steps: [{ action: 'click', ref: restore.ref }] });
await sleep(600);
els = cli(['browser', 'snapshot']).result.elements;
const option = els.find((e) => e.role === 'button' && /^Before Start over/.test(e.name));
check('it lists the plan from before Start over, with its walls', !!option && new RegExp(`${kept} walls`).test(option.name), option?.name);
cli(['browser', 'interact'], { steps: [{ action: 'click', ref: option.ref }] });
await sleep(800);
check('choosing it brings the plan back', state(app2).walls === kept, `${state(app2).walls} walls`);

const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
