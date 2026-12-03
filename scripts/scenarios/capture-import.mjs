// Import a (synthetic) Hyperscape export, see it measured, survive a reload,
// then remove it from the page.
import { cli, ensureSession, errorsSinceReload, freshApp, makeChecker, setState, sleep, state, entity } from '../lib.mjs';

const { check, failed } = makeChecker();
await ensureSession();
let app = await freshApp();
setState(app, 'captureClearRequested', true);
await sleep(500);
check('starts without a capture', state(app).captureLoaded === false);

setState(app, 'captureFixtureRequested', true);
for (let i = 0; i < 20 && !state(app).captureLoaded; i++) await sleep(250);
let s = state(app);
const [name, area, tris] = s.captureInfo.split('|');
check('fixture imported', s.captureLoaded === true, s.message);
check('named from capture_info.json', name === 'Test basement', name);
check('floor area measured (42 m2 room)', Number(area) > 40 && Number(area) < 46, area);
check('summary says what was scanned', /45[0-9] sq ft of floor scanned, ceiling 2\.40 m/.test(s.message), s.message);

cli(['browser', 'reload'], {});
await sleep(3000);
app = entity('AppState');
for (let i = 0; i < 20 && !state(app).captureLoaded; i++) await sleep(250);
check('capture restored after a reload', state(app).captureLoaded === true && state(app).captureInfo.endsWith(`|${tris}`), state(app).captureInfo);

// Remove it from the page's toolbar.
const els = cli(['browser', 'snapshot'], {}).result.elements;
const remove = els.find((e) => e.name === 'Remove capture' && e.visible);
check('Remove capture button shown', !!remove);
if (remove) cli(['browser', 'interact'], { steps: [{ action: 'click', ref: remove.ref }] });
await sleep(600);
check('capture removed', state(app).captureLoaded === false, state(app).message);
cli(['browser', 'reload'], {});
await sleep(3000);
app = entity('AppState');
await sleep(800);
check('stays removed after a reload', state(app).captureLoaded === false);
const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
