// Manual fixture parity and proposal review through the actual Quest UI.
import { LEFT, cli, clickUi, enterXR, ensureSession, errorsSinceReload, freshApp, makeChecker, pinch, setState, sleep, state } from '../lib.mjs';
const { check, failed } = makeChecker();
await ensureSession();
const app = await freshApp();
setState(app, 'demoRequested', true);
await sleep(500);
await enterXR();
setState(app, 'roomSetup', 'done');
cli(['xr', 'set-transform'], { device: 'headset', position: { x: 0, y: 1.6, z: 0 } });
cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.5, z: -2 } });

setState(app, 'tool', 'fixture-rect');
await pinch({ x: 0.6, y: 1.2, z: -1.02 });
check('placing a wall rectangle opens the fixture inspector', state(app).selectedKind === 'fixture');
await clickUi('fixture-height-less');
await clickUi('insp-delete');
check('a resized wall rectangle can be deleted in its inspector', state(app).selectedKind === 'none' && /Deleted/.test(state(app).message));

setState(app, 'tool', 'fixture-box');
await pinch({ x: -0.5, y: 0, z: -0.68 });
check('placing a box opens the fixture inspector', state(app).selectedKind === 'fixture');
await clickUi('fixture-height-more');
await clickUi('insp-close');

await pinch({ x: 0.6, y: 1.2, z: -1.02 });
check('a neutral pinch selects the planned wall', state(app).selectedKind === 'wall');
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.1, y: 1.3, z: -0.45 } });
await sleep(350);
await clickUi('ask-ai');
await clickUi('ai-demo');
await clickUi('ai-close');
const menu = cli(['ecs', 'find'], { namePattern: '^Menu$' }).result.entities[0];
const status = () => cli(['ui', 'inspect'], { entityIndex: menu.entityIndex, selector: '#menu-status' }).result.elements[0]?.text;
check('dock still shows the review summary after the card closes', /Demo: set planned wall height/.test(status() ?? ''));
await clickUi('proposal-compare');
check('Before retains the proposal summary', /Demo: set planned wall height/.test(status() ?? ''));
await clickUi('proposal-apply');
check('Apply commits the proposal as an undoable change', /applied/i.test(state(app).message) && state(app).canUndo);
const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
