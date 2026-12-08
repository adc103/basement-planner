// The wrist dock: Room, Add, Measure and View on top. Opening a group shows
// its tools without turning one on; picking something from Add closes the
// picker and starts placing it, with Done in the footer to go back to
// selecting (no tool: a pinch selects). Measure toggles on its own; View
// only changes how things show. Saves a screenshot.
import { cli, clickUi, enterXR, ensureSession, errorsSinceReload, freshApp, makeChecker, setState, sleep, state } from '../lib.mjs';
import { LEFT } from '../lib.mjs';

const { check, failed } = makeChecker();
await ensureSession();
const app = await freshApp();
await enterXR();
setState(app, 'roomSetup', 'done'); // no start card in the way
// Left hand up in view so the dock is reachable and visible.
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.1, y: 1.3, z: -0.45 } });
await sleep(600);
const shown = () => new Set(cli(['xr', 'list-targets']).result.targets.map((t) => t.name));

let t = shown();
check('dock open with the wrist raised', t.has('group-room'));
check('Room, Add, Measure, View and undo/redo before choosing', ['ask-ai', 'look-ai', 'tool-select', 'group-room', 'group-add', 'tool-measure', 'group-view', 'undo'].every((n) => t.has(n)) && !t.has('pick-walls') && !t.has('tool-realwall'), [...t].filter((n) => /group|tool/.test(n)).join(' '));
await clickUi('group-add');
check('opening Add only shows what to place (no tool on yet)', state(app).tool === 'none' && /pick what to place/.test(state(app).message), `${state(app).tool} | ${state(app).message}`);
t = shown();
check('Add shows things to place, nothing else', t.has('pick-walls') && t.has('pick-doors') && t.has('tool-pins') && !t.has('tool-realwall') && !t.has('tool-realdoor') && !t.has('display'));
await clickUi('pick-doors');
t = shown();
check('Doors presents Planned and Real without activating either', t.has('tool-doors') && t.has('tool-realdoor') && !t.has('door-30') && state(app).tool === 'none');
await clickUi('door-size');
check('door sizes appear on request', shown().has('door-30'));
await clickUi('door-30');
t = shown();
check('the chosen door preset controls placement width', state(app).doorWidth === 30, state(app).doorWidth);
check('picking Door closes the picker and you are placing doors', state(app).tool === 'doors' && !t.has('tool-walls'), `${state(app).tool}; ${[...t].join(' ')}`);
check('with Done in the footer', t.has('tool-done'));
await clickUi('tool-done');
check('Done goes back to selecting', state(app).tool === 'none' && /select/.test(state(app).message), `${state(app).tool}; ${state(app).message}`);
await clickUi('group-room');
t = shown();
check('Room leads with the Space Setup room, and names both alignments', t.has('import-room') && t.has('tool-align') && t.has('start-over') && !t.has('tool-walls'), [...t].join(' '));
await clickUi('tool-measure');
check('Measure is one press away', state(app).tool === 'measure', state(app).tool);
await clickUi('tool-measure');
check('and the same press puts it away', state(app).tool === 'none', state(app).tool);
await clickUi('group-view');
t = shown();
check('View holds only display controls', t.has('display') && !t.has('tool-walls') && !t.has('import-room'), [...t].join(' '));
const before = state(app);
await clickUi('display');
const after = state(app);
check('View changes the planned-wall display without editing the plan', after.display !== before.display && after.walls === before.walls && /^Planned walls: /.test(after.message), after.message);
await clickUi('group-add');
await clickUi('pick-walls');
check('Walls offers Planned and Real choices', shown().has('tool-walls') && shown().has('tool-realwall'));
await clickUi('tool-walls');
check('Wall: placing, with Finish in the footer', state(app).tool === 'walls' && shown().has('finish'), [...shown()].join(' '));
cli(['xr', 'look-at'], { device: 'headset', target: { x: -0.1, y: 1.35, z: -0.6 } });
await sleep(500);
console.log('screenshot', cli(['browser', 'screenshot']).screenshotPath);
cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.6, z: -2 } });
// Lower the wrist: the dock closes, so the right ray can't hit it; a hint appears as a toast instead.
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.3, y: 0.9, z: -0.15 } });
await sleep(500);
check('lowering the wrist closes the dock', !shown().has('group-room'));
setState(app, 'tool', 'measure');
await sleep(300);
const toast = cli(['ecs', 'find'], { namePattern: 'Hints' }).result.total;
check('hints still reach you while it is closed', toast >= 1 && /Pinch two points/.test(state(app).message));
const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
