// Load the busy demo basement, then delete walls as fast as input allows
// while profiling. No frame may stall the headset for long.
import { framesOver, resetWorst, worst, cli, enterXR, ensureSession, entity, errorsSinceReload, freshApp, makeChecker, pinch, responsiveMs, setState, sleep, state } from '../lib.mjs';

const { check, failed } = makeChecker();
await ensureSession();
const app = await freshApp();
setState(app, 'demoRequested', true);
await sleep(800);
const before = state(app).walls;
check('demo plan loaded', before >= 31, `walls=${before}`);
await enterXR();
setState(app, 'tool', 'delete');
resetWorst();
cli(['browser', 'profile'], { action: 'start', mode: 'rendering' });
// Each pinch deletes the nearest wall on the ray, so repeated pinches along
// a few bearings eat through the grid front to back.
const bearings = [-4.5, -1.5, 0.05, 1.5, 4.5];
for (let round = 0; round < 4; round++) {
  for (const x of bearings) {
    await pinch({ x, y: 0.8, z: -1.02 - round * 3.05 + (x === 0.05 ? -1.5 : 0) }, { hold: 0.05, after: 20 });
  }
}
const profile = cli(['browser', 'profile'], { action: 'stop' }).result;
const frames = await framesOver(1500);
check('frame loop still running', frames > 0, `${frames} frames in 1.5 s; worst system ${worst()}`);
const ms = responsiveMs();
check('app responsive after rapid deletes', ms < 5000, `${ms} ms`);
const after = state(app).walls;
check('some walls deleted', after < before, `walls ${before} -> ${after}`);
(await import("node:fs")).writeFileSync("/tmp/profile.json", JSON.stringify(profile));
const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
