// The wrist dock: groups open their strip and default tool, tools switch
// within a group, tapping the open group closes it. Saves a screenshot.
import { cli, clickUi, enterXR, ensureSession, errorsSinceReload, freshApp, makeChecker, setState, sleep, state } from '../lib.mjs';
import { LEFT, RIGHT, hands } from '../lib.mjs';

const { check, failed } = makeChecker();
await ensureSession();
const app = await freshApp();
await enterXR();
// Left hand up in view so the dock is reachable and visible.
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.1, y: 1.3, z: -0.45 } });
await sleep(600);

const visible = (id) => cli(['ui', 'inspect'], { entityIndex: dockEntity(), selector: `#${id}` }).result;
function dockEntity() {
  return cli(['ecs', 'find'], { namePattern: '^menu$' }).result.entities[0].entityIndex;
}
const shown = () => targetsNow();
function targetsNow() {
  return new Set(cli(['xr', 'list-targets']).result.targets.map((t) => t.name));
}

let t = shown();
check('dock open with the wrist raised', t.has('group-draw'));
check('only the four groups and undo/redo before choosing', t.has('group-draw') && !t.has('tool-walls') && !t.has('tool-realwall'), [...t].filter((n) => /group|tool/.test(n)).join(' '));
await clickUi('group-draw');
check('opening Draw only shows its tools (no tool on yet)', state(app).tool === 'none' && /tap Wall or Door/.test(state(app).message), `${state(app).tool} | ${state(app).message}`);
t = shown();
check('Draw strip shows its tools only', t.has('tool-walls') && t.has('door-size') && !t.has('tool-measure'));
await clickUi('tool-doors');
check('Door tool from the strip', state(app).tool === 'doors', state(app).tool);
await clickUi('group-real');
check('opening Real turns the Door tool off (a pinch does nothing until a tool is tapped)', state(app).tool === 'none', state(app).tool);
check('Real strip leads with Import room', shown().has('import-room'));
await clickUi('group-draw');
check('reopening Draw waits for a tool too', state(app).tool === 'none', state(app).tool);
await clickUi('group-draw');
check('tapping the open group closes it', state(app).tool === 'none' && !shown().has('tool-walls'), state(app).tool);
await clickUi('group-plan');
cli(['xr', 'look-at'], { device: 'headset', target: { x: -0.1, y: 1.35, z: -0.6 } });
await sleep(500);
const shot = cli(['browser', 'screenshot']).screenshotPath;
console.log('screenshot', shot);
cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.6, z: -2 } });
// Lower the wrist: the dock closes, so the right ray can't hit it; a hint appears as a toast instead.
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.3, y: 0.9, z: -0.15 } });
await sleep(500);
check('lowering the wrist closes the dock', !shown().has('group-draw'));
setState(app, 'tool', 'measure');
await sleep(300);
const toast = cli(['ecs', 'find'], { namePattern: 'Hints' }).result.total;
check('hints still reach you while it is closed', toast >= 1 && /Pinch two points/.test(state(app).message));
const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
