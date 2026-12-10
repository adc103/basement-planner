// Auto-align against the Quest's own room (Space Setup walls): a scan of the
// emulator's room, turned and moved, gets a proposed fit by itself as soon as
// it and the room are there (no tool opened, nothing dragged close), and
// Turn 90 twice + Auto-align picks the turned-around fit (the room is a plain
// rectangle, so both fit). Every scan corner must land on a room corner. A
// proposal is only a candidate: the accepted placement (used by cut-outs) is
// untouched until Use this fit, leaving the tool or reloading doesn't accept
// it, and an accepted fit comes back after a reload without asking again.
import { targets, clickUi, enterXR, ensureSession, errorsSinceReload, freshApp, makeChecker, setState, sleep, state } from '../lib.mjs';
import { LEFT, RIGHT } from '../lib.mjs';
import { cli } from '../lib.mjs';

const { check, failed } = makeChecker();
const room = [[-2.5, -3.4], [2.5, -3.4], [2.5, 2.4], [-2.5, 2.4]];
const TRUTH = { yaw: 0.4, x: 1.5, y: -0.8 };
// The scan's corners in its own frame (as the fixture made them).
const toCap = ([x, y]) => {
  const c = Math.cos(-TRUTH.yaw);
  const s = Math.sin(-TRUTH.yaw);
  return [c * (x - TRUTH.x) - s * (y - TRUTH.y), s * (x - TRUTH.x) + c * (y - TRUTH.y)];
};
/** Worst distance from a placed scan corner to the nearest room corner, meters. */
function cornerError() {
  const st = state(app);
  const [yawDeg, px, py] = (st.scanCandidate || st.scanPose).split(',').map(Number);
  const r = (yawDeg * Math.PI) / 180;
  let worst = 0;
  for (const corner of room) {
    const [x, z] = toCap(corner);
    const p = [Math.cos(r) * x - Math.sin(r) * z + px, Math.sin(r) * x + Math.cos(r) * z + py];
    worst = Math.max(worst, Math.min(...room.map((q) => Math.hypot(q[0] - p[0], q[1] - p[1]))));
  }
  return worst;
}

await ensureSession();
let app = await freshApp();
setState(app, 'captureClearRequested', true);
await sleep(400);
setState(app, 'captureFixtureFile', 'capture-room.zip');
setState(app, 'captureFixtureRequested', true);
for (let i = 0; i < 40 && !state(app).captureLoaded; i++) await sleep(250);
check('room scan imported', state(app).captureLoaded);
await enterXR();
const waitFit = async (want) => {
  for (let i = 0; i < 60 && state(app).scanFit !== want; i++) await sleep(250);
  return state(app).scanFit;
};
check('a fit is proposed by itself once the scan and the room are there', (await waitFit('proposed')) === 'proposed', `${state(app).scanFit}; ${state(app).message}`);
check('the proposal is only a candidate: nothing accepted, so no see-through from it', state(app).scanPose === '' && state(app).scanCandidate !== '' && state(app).revealCount === 0, `${state(app).scanPose} / ${state(app).scanCandidate}`);
const searchLog = cli(['browser', 'logs'], { count: 200 }).result.filter((l) => /\[scan\] whole-room search/.test(l.message)).at(-1)?.message;
console.log(searchLog);
check('the search runs off the main thread and reports how long it took', !!searchLog, searchLog);
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.3, y: 0.9, z: -0.15 } });
// Open the tool and leave it without accepting: still nothing accepted; a reload proposes again.
setState(app, 'tool', 'scan');
await sleep(600);
setState(app, 'tool', 'select');
await sleep(300);
check('leaving the tool without Use this fit accepts nothing', state(app).scanPose === '', state(app).scanPose);
cli(['browser', 'reload'], {});
await sleep(5000);
app = (await import('../lib.mjs')).entity('AppState');
for (let i = 0; i < 40 && !state(app).captureLoaded; i++) await sleep(250);
await enterXR();
check('after a reload, still nothing accepted, and it proposes again', (await waitFit('proposed')) === 'proposed' && state(app).scanPose === '', `${state(app).scanFit}; ${state(app).scanPose}`);
// Done on a preview you didn't keep says so (and keeps nothing).
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.3, y: 0.9, z: -0.15 } });
setState(app, 'tool', 'scan');
await sleep(600);
await clickUi('scan-done');
check('Done on a pending preview: still not placed, and says so', state(app).scanPose === '' && state(app).scanCandidate === '' && /still not placed/.test(state(app).message), `${state(app).scanPose}; ${state(app).message}`);
// Ask again (Auto-align) for the rest of the test.
setState(app, 'tool', 'scan');
await sleep(400);
await clickUi('scan-fit');
await waitFit('proposed');
setState(app, 'tool', 'select');
await sleep(300);
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.3, y: 0.9, z: -0.15 } });
setState(app, 'tool', 'scan');
await sleep(800);
// This room is a plain rectangle, so it also fits turned half way round: Other fit offers that.
check('a symmetric room offers the other fit', targets().some((t) => t.name === 'scan-next'), state(app).message);
const e1 = cornerError();
check('every scan corner on a room corner (within 3 cm)', e1 < 0.03, `${(e1 * 100).toFixed(1)} cm; candidate ${state(app).scanCandidate}`);
const pose1 = state(app).scanCandidate;
await clickUi('scan-next');
const yawOther = Number(state(app).scanCandidate.split(',')[0]);
const flipped = Math.abs(Math.abs(((((yawOther - Number(pose1.split(',')[0])) % 360) + 540) % 360) - 180) - 180);
check('Other fit shows the half-turned placement, also on the room corners', flipped < 1 && cornerError() < 0.03, `${pose1} -> ${state(app).scanCandidate}; ${state(app).message}`);
await clickUi('scan-next');
check('and pressing it again comes back to the first', state(app).scanCandidate === pose1, state(app).scanCandidate);

await clickUi('scan-turn90');
await clickUi('scan-turn90');
check('turning it by hand makes it yours (accepted, no longer a proposal)', state(app).scanFit === 'confirmed' && state(app).scanCandidate === '' && state(app).scanPose !== '', `${state(app).scanFit}; ${state(app).scanPose}`);
const byHand = state(app).scanPose;
await clickUi('scan-fit');
await waitFit('proposed');
check('Auto-align proposes; the accepted placement stays until Use this fit', state(app).scanPose === byHand && state(app).scanCandidate !== '', `${byHand} -> ${state(app).scanPose}; candidate ${state(app).scanCandidate}`);
const e2 = cornerError();
const yaw1 = Number(pose1.split(',')[0]);
const yaw2 = Number(state(app).scanCandidate.split(',')[0]);
// How far from exactly half a turn the new fit is, degrees.
const turned = Math.abs(Math.abs(((((yaw2 - yaw1) % 360) + 540) % 360) - 180) - 180);
check('turned around and re-aligned, it keeps the turned fit', e2 < 0.03 && turned < 1, `${(e2 * 100).toFixed(1)} cm; yaw ${yaw1} -> ${yaw2}; ${state(app).message}`);

cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.0, z: -3 } });
await sleep(300);
console.log('aligned', cli(['browser', 'screenshot']).screenshotPath);
// Keep it: saved with the capture, and back after a reload with no new proposal.
const candidate = state(app).scanCandidate;
await clickUi('scan-confirm');
check('Use this fit makes the candidate the placement', state(app).scanFit === 'confirmed' && /Fit kept/.test(state(app).message) && state(app).scanPose === candidate && state(app).scanCandidate === '', `${state(app).scanPose} vs ${candidate}; ${state(app).message}`);
const kept = state(app).scanPose;
cli(['browser', 'reload'], {});
await sleep(5000);
const app2 = (await import('../lib.mjs')).entity('AppState');
for (let i = 0; i < 40 && !state(app2).captureLoaded; i++) await sleep(250);
await enterXR();
await sleep(3000);
const after = state(app2);
check('after a reload the kept fit is back, and not proposed again', after.scanPose === kept && after.scanFit === 'confirmed' && !/^Proposed/.test(after.message), `${kept} -> ${after.scanPose}; ${after.scanFit}; ${after.message}`);
cli(['xr', 'set-transform'], { device: RIGHT, position: { x: 0.2, y: 1.2, z: -0.1 } });
const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
