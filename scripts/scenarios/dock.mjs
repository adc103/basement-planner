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
const topRow = ['ask-ai', 'undo', 'redo'];
check('Setup, Add, Measure, View, and a single AI entry', [...topRow, 'group-room', 'group-add', 'tool-measure', 'group-view'].every((n) => t.has(n)) && !t.has('tool-select') && !t.has('look-ai') && !t.has('tool-realwall'), [...t].join(' '));
const menuEntity = cli(['ecs', 'find'], { namePattern: '^Menu$' }).result.entities[0];
if (!menuEntity) throw new Error('No wrist menu entity');
const dockLayout = (selector) => cli(['ui', 'inspect'], { entityIndex: menuEntity.entityIndex, selector }).result;
const fits = (layout, ids) => ids.every((id) => {
  const element = layout.elements.find((el) => el.id === id);
  const width = layout.panel.computedSize?.width;
  const x = element?.layout.relativeCenter?.[0];
  const size = element?.layout.size?.[0];
  return Number.isFinite(width) && Number.isFinite(x) && Number.isFinite(size) && Math.abs(x) + size / 2 <= width / 2 + 1 && !element.state.clipped;
});
check('Ask AI, Undo and Redo fit within the dock width', fits(dockLayout('#dock-primary .dock-button'), topRow));
await clickUi('group-add');
check('opening Add only shows what to place (no tool on yet)', state(app).tool === 'none' && /pick what to place/i.test(state(app).message), `${state(app).tool} | ${state(app).message}`);
t = shown();
check('Add shows tools to place, nothing else', t.has('tool-walls') && t.has('tool-doors') && t.has('tool-pins') && t.has('tool-fixture-rect') && t.has('tool-fixture-box') && !t.has('tool-realwall') && !t.has('tool-realdoor') && !t.has('display'));
await clickUi('tool-doors');
t = shown();
const doorControls = ['door-planned', 'tool-realdoor', 'door-30', 'door-32', 'door-36', 'door-open'];
check('Door immediately places a planned 32 in door', state(app).tool === 'doors' && state(app).doorWidth === 32 && state(app).doorIsDoor && !t.has('tool-walls'));
check('Door presets are directly available in the footer and fit', doorControls.every((id) => t.has(id)) && fits(dockLayout('#tool-controls .dock-button'), doorControls));
await clickUi('door-30');
check('door size changes without leaving placement', state(app).tool === 'doors' && state(app).doorWidth === 30);
await clickUi('tool-realdoor');
check('Real switches to tracing and hides planned sizes', state(app).tool === 'realdoor' && !shown().has('door-30'));
await clickUi('door-planned');
check('Planned returns to the selected size', state(app).tool === 'doors' && state(app).doorWidth === 30);
t = shown();
check('with Done in the footer', t.has('tool-done'));
await clickUi('tool-done');
check('Done goes back to selecting', state(app).tool === 'none' && /select/.test(state(app).message), `${state(app).tool}; ${state(app).message}`);
await clickUi('group-add');
await clickUi('tool-pins');
t = shown();
check('Pin categories and electrical choices appear together', ['pin-electrical', 'pin-services', 'pin-structural', 'pick-outlet'].every((id) => t.has(id)) && !t.has('pick-pipe'));
await clickUi('pin-services');
t = shown();
check('Switching category changes the pin choices', t.has('pick-pipe') && !t.has('pick-outlet'));
await clickUi('ask-ai');
t = shown();
check('Ask AI opens with Send, Camera and Close', state(app).tool === 'workspace' && ['ai-send', 'ai-look', 'ai-close'].every((id) => t.has(id)) && !t.has('ai-mark') && !t.has('ai-clear'));
const workspaceEntity = cli(['ecs', 'find'], { namePattern: '^AI Workspace$' }).result.entities[0];
check('AI workspace has an editable input', Boolean(workspaceEntity && cli(['ui', 'inspect'], {
  entityIndex: workspaceEntity.entityIndex, selector: '#ai-transcript',
}).result.elements.some((el) => el.id === 'ai-transcript' && el.state.displayed && /input/i.test(el.tagName ?? el.tag ?? 'Input'))));
await clickUi('ai-transcript');
cli(['browser', 'run', 'scripts/check-workspace-input.mjs']);
check('ray click focuses the native input and typed text reaches it', true);
await clickUi('ai-send');
const response = cli(['ui', 'inspect'], { entityIndex: workspaceEntity.entityIndex, selector: '#ai-response' }).result.elements[0]?.text;
check('Send acknowledges the typed prompt without creating a canned proposal', /Demo mode received: "Try a taller wall"/.test(response ?? '') && !shown().has('proposal-apply'), response);
await clickUi('ai-close');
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
await clickUi('tool-walls');
check('Wall immediately places a planned wall with Finish in the footer', state(app).tool === 'walls' && shown().has('finish') && shown().has('wall-planned') && shown().has('tool-realwall'), [...shown()].join(' '));
await clickUi('tool-realwall');
check('Real switches to tracing a wall', state(app).tool === 'realwall');
await clickUi('wall-planned');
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
