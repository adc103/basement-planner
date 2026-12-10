// View > Show: hiding real walls hides their outlines, but the selected wall
// and a tool that edits real walls bring them back; the choice survives a
// reload, and the button shows whether the layer is on.
import { cli, clickUi, enterXR, ensureSession, errorsSinceReload, freshApp, makeChecker, pinch, setState, sleep, state } from '../lib.mjs';
import { LEFT } from '../lib.mjs';

const { check, failed } = makeChecker();
await ensureSession();
let app = await freshApp();
setState(app, 'fixtureWallsRequested', true);
await enterXR();
setState(app, 'roomSetup', 'done');
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.1, y: 1.3, z: -0.45 } });
await sleep(800);

const drawn = (layer) => Number((state(app).layersDrawn.match(new RegExp(`${layer}:(\\d+)`)) ?? [])[1] ?? -1);
const all = drawn('realWalls');
check('real walls drawn to start', all > 1, state(app).layersDrawn);

await clickUi('group-view');
await clickUi('show-realwalls');
await sleep(300);
check('Real walls off: none drawn, and it says how to get them back', state(app).showRealWalls === false && drawn('realWalls') === 0 && /still show while you edit/.test(state(app).message), `${state(app).layersDrawn}; ${state(app).message}`);
check('other layers untouched', state(app).showPlanWalls === true && state(app).showPictures === true);

setState(app, 'tool', 'select');
await pinch({ x: 0, y: 1.2, z: -8.1 });
await sleep(300);
check('a hidden wall can still be selected, and then it shows', state(app).selectedKind === 'wall' && drawn('realWalls') === 1, `${state(app).selectedKind}; ${state(app).layersDrawn}`);
setState(app, 'selectedKind', 'none');
setState(app, 'tool', 'realwall');
await sleep(300);
check('tracing real walls shows them all again', drawn('realWalls') === all, state(app).layersDrawn);
setState(app, 'tool', 'select');
await sleep(300);
check('and they hide again after', drawn('realWalls') === 0, state(app).layersDrawn);

cli(['browser', 'reload'], {});
await sleep(5000);
app = (await import('../lib.mjs')).entity('AppState');
await enterXR();
await sleep(800);
check('the choice is remembered after a reload', state(app).showRealWalls === false && drawn('realWalls') === 0, state(app).layersDrawn);

setState(app, 'roomSetup', 'done');
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.1, y: 1.3, z: -0.45 } });
await sleep(600);
await clickUi('group-view');
await clickUi('show-realwalls');
await sleep(300);
check('pressing it again brings them back', state(app).showRealWalls === true && drawn('realWalls') === all, state(app).layersDrawn);

const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
setState(app, 'resetRequested', true);
await sleep(300);
process.exit(failed() ? 1 : 0);
