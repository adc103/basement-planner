// Align with two corners: the first pair is recorded, and later the same two
// corners (pinched in order, where the numbers show) put a drifted plan back.
// A reversed pair, or a pair spaced unlike the recorded one, is refused.
import { cli, enterXR, ensureSession, errorsSinceReload, freshApp, makeChecker, pinch, setState, sleep, state } from '../lib.mjs';

const { check, failed } = makeChecker();
await ensureSession();
const app = await freshApp();
setState(app, 'demoRequested', true);
await sleep(500);
await enterXR();
setState(app, 'roomSetup', 'done');
for (let i = 0; i < 40 && state(app).roomLock !== 'placed'; i++) await sleep(250);
check('plan placed', state(app).roomLock === 'placed', state(app).roomLock);
const marks = () => cli(['browser', 'run', 'scripts/check-align-marks.mjs']).result;

// A wall to recognise the plan's place by: the demo's nearest wall runs across the view at z = -1.02.
const wallAt = { x: 0, y: 1.0, z: -1.02 };
setState(app, 'tool', 'select');
await pinch(wallAt);
const wall = state(app).selectionInfo;
check('the near wall is selected where the plan was placed', state(app).selectedKind === 'wall' && wall !== '', wall);

const A = { x: -0.8, y: 0, z: -1.6 };
const B = { x: 0.8, y: 0, z: -1.6 };
setState(app, 'tool', 'align');
await sleep(300);
check('no reference corners yet: nothing numbered', !marks().refs, JSON.stringify(marks()));
await pinch(A);
check('first corner marked', marks().picked && /Corner 1 marked/.test(state(app).message), state(app).message);
await pinch(B);
check('the first pair is recorded, and Align is done', /Reference corners saved/.test(state(app).message) && state(app).tool !== 'align', `${state(app).tool}; ${state(app).message}`);
setState(app, 'tool', 'align');
await sleep(300);
let m = marks();
check('the recorded corners show, numbered, with 1 drawn as next', m.refs && m.next === 1 && !m.picked, JSON.stringify(m));

// The plan's saved place drifts 30 cm toward you (placed and anchored there, as a bad restore would leave it).
setState(app, 'planShiftTest', '0,0.3,0,anchor');
await sleep(300);

// Reversed: refused, the plan stays where it is.
await pinch(B);
await pinch(A);
check('a reversed pair is refused', /reversed/.test(state(app).message), state(app).message);

// Spaced unlike the recorded pair: refused.
await pinch(A);
check('after corner 1, corner 2 is drawn as next', marks().next === 2 && state(app).cornerStep === 2 && /original second corner/.test(state(app).message), state(app).message);
await pinch({ x: 1.4, y: 0, z: -1.6 });
check('a pair spaced unlike corners 1 and 2 is refused', /farther apart/.test(state(app).message) && /Retry corner 2/.test(state(app).message), state(app).message);

// Retry only the second pick. The original first marker must still be active.
m = marks();
check('a spacing mismatch keeps corner 1', m.picked && m.next === 2 && state(app).cornerStep === 2, JSON.stringify(m));
await pinch(B);
check('the same two corners realign the plan', /Plan aligned/.test(state(app).message), state(app).message);
setState(app, 'tool', 'select');
await sleep(300);
await pinch(wallAt);
check('the near wall is back where it was', state(app).selectedKind === 'wall' && state(app).selectionInfo === wall, `${state(app).selectedKind} ${state(app).selectionInfo} (was ${wall})`);
check('markers hide when Align is off', !marks().refs, JSON.stringify(marks()));

const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
