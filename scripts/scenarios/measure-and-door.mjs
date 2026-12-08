// Measure along a planned wall, remove that measurement, then (where neither
// Space Setup nor a scan knows the wall: the two-pinch fallback) trace a real
// wall on one side of a doorway and add the door past its end.
import { clickUi, enterXR, ensureSession, errorsSinceReload, freshApp, makeChecker, pinch, setState, sleep, state } from '../lib.mjs';

const { check, failed } = makeChecker();
await ensureSession();
const app = await freshApp();
setState(app, 'demoRequested', true);
await sleep(500);
await enterXR();

// The demo's nearest wall runs across the view 1 m ahead (z = -1.02).
setState(app, 'tool', 'measure');
await pinch({ x: -0.5, y: 1.0, z: -1.02 });
await pinch({ x: 0.5, y: 1.0, z: -1.02 });
let msg = state(app).message;
check('measures between points on a planned wall', /Measured 3' 3/.test(msg), msg);
await pinch({ x: 0, y: 1.0, z: -1.02 });
msg = state(app).message;
check('pinching a measurement removes it', /removed/.test(msg), msg);

// The same saved line is selectable from the neutral tool and deletable in the inspector.
await pinch({ x: -0.5, y: 1.0, z: -1.02 });
await pinch({ x: 0.5, y: 1.0, z: -1.02 });
setState(app, 'tool', 'none');
await pinch({ x: 0, y: 1.0, z: -1.02 });
check('saved tape is selectable with no placement tool', state(app).selectedKind === 'measure', state(app).selectedKind);
await clickUi('insp-delete');
check('inspector deletes the saved measurement', state(app).selectedKind === 'none' && /Deleted/.test(state(app).message));

// Real room: start empty so the ray reaches the emulated room's walls, and
// leave Space Setup out so the tools fall back to two pinches.
setState(app, 'resetRequested', true);
setState(app, 'spaceSetupIgnored', true);
setState(app, 'captureClearRequested', true); // no scan either
await sleep(400);
setState(app, 'tool', 'realwall');
// The emulated room's front wall is 3.4 m ahead.
await pinch({ x: -1.6, y: 1.3, z: -3.4 });
await pinch({ x: -0.2, y: 1.3, z: -3.4 });
msg = state(app).message;
check('traced a real wall', /Real wall added: 4' 7/.test(msg), msg);
setState(app, 'tool', 'realdoor');
await pinch({ x: -0.15, y: 1.3, z: -3.4 });
await pinch({ x: 0.66, y: 1.3, z: -3.4 });
msg = state(app).message;
check('real door added past the end of a traced wall', /Real door added/.test(msg), msg);
setState(app, 'spaceSetupIgnored', false);
const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
