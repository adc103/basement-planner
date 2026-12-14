// Line up an imported scan: it appears ahead with its walls turned to the
// plan, drag it near where it belongs, then Fit snaps it onto the traced
// real walls. Saves screenshots before and after the fit.
import { aim, cli, clickUi, clickWristControl, enterXR, ensureSession, errorsSinceReload, freshApp, makeChecker, setState, sleep, state, targets } from '../lib.mjs';
import { LEFT, RIGHT } from '../lib.mjs';

const { check, failed } = makeChecker();
await ensureSession();
const app = await freshApp();
setState(app, 'captureClearRequested', true);
await sleep(400);
setState(app, 'fixtureWallsRequested', true);
await enterXR();
// Fix the view before targeting the moving wrist and the world-space scan panel.
cli(['xr','set-transform'],{device:'headset',position:{x:0,y:1.6,z:0}});
cli(['xr','look-at'],{device:'headset',target:{x:0,y:1.6,z:-2}});
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.12, y: 1.3, z: -0.42 } });
await sleep(500);
await clickWristControl('group-room');
setState(app, 'captureFixtureRequested', true);
for (let i = 0; i < 20 && !state(app).captureLoaded; i++) await sleep(250);
await sleep(300);
check('no capture step outside Align', !targets().some((t) => t.name === 'tool-scan'), `${state(app).tool}; ${targets().filter((t) => /tool-/.test(t.name)).map((t) => t.name).join(' ')}`);
await clickWristControl('tool-align');
// Align fits to Space Setup and moves on to the capture itself, or (when it cannot) offers it as a step.
for (let i = 0; i < 40 && state(app).tool !== 'scan' && !targets().some((t) => t.name === 'tool-scan'); i++) await sleep(250);
check('Align leads to lining up the capture', state(app).tool === 'scan' || targets().some((t) => t.name === 'tool-scan'), `${state(app).tool}; ${state(app).message}`);
if (state(app).tool !== 'scan') await clickWristControl('tool-scan');
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.3, y: 0.9, z: -0.15 } });
await sleep(400);
const panelDeadline=Date.now()+12000;
while(Date.now()<panelDeadline && !(state(app).tool==='scan' && targets().some(t=>t.name==='scan-fit')))await sleep(250);
if(state(app).tool!=='scan'||!targets().some(t=>t.name==='scan-fit'))throw Error('Align scan did not open: '+JSON.stringify({tool:state(app).tool,message:state(app).message,targets:targets().map(t=>t.name)}));
// What you see: the placement being considered, else the accepted one.
const pose = () => {const s=state(app);return (s.scanCandidate||s.scanPose).split(',').map(Number);};
let [yaw, px, py] = pose();
check('shown with its walls turned to the plan (not accepted yet)', Math.abs(yaw - -17) < 0.5 && state(app).scanPose === '', `${yaw}; accepted ${state(app).scanPose}`);

// Where it belongs (fixture room spans x -4..4, y -8..-2 m): its middle at (0, -5).
const truth = (() => {
  const a = (-17 * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return { yaw: -17, x: -4 - (c * 3 - s * -2), y: -8 - (s * 3 + c * -2) };
})();
const middle = ([y, x, z]) => {
  // Fixture bbox middle in capture coords is the room's (4, 3) turned and moved.
  const a = (17 * Math.PI) / 180;
  const cx = 4 * Math.cos(a) - 3 * Math.sin(a) + 3;
  const cz = 4 * Math.sin(a) + 3 * Math.cos(a) - 2;
  const r = (y * Math.PI) / 180;
  return { x: Math.cos(r) * cx - Math.sin(r) * cz + x, y: Math.sin(r) * cx + Math.cos(r) * cz + z };
};
// Drag it there in steps, as a person would: hold on the floor and move.
for (let step = 0; step < 10; step++) {
  const m = middle(pose());
  const dx = 0 - m.x;
  const dy = -5 - m.y;
  const d = Math.hypot(dx, dy);
  if (d < 0.25) break;
  const k = 1;
  const from = { x: -0.5, y: 0, z: -1.6 };
  await aim(from);
  await sleep(300);
  const hit=cli(['browser','run','scripts/check-panel-pointer.mjs']).result;
  if(hit.panel)throw Error('Scan drag starts on a panel instead of the floor: '+JSON.stringify(hit));
  if(state(app).tool!=='scan')throw Error('Scan tool closed before drag: '+state(app).message);
  cli(['xr', 'set-select-value'], { device: RIGHT, value: 1 });
  // Hold across at least the three rendered frames required by ScanSystem.
  await sleep(500);
  for (let f = 1; f <= 3; f++) {
    await aim({ x: from.x + (dx * k * f) / 3, y: 0, z: from.z + (dy * k * f) / 3 });
    await sleep(120);
  }
  cli(['xr', 'set-select-value'], { device: RIGHT, value: 0 });
  await sleep(400);
  if(state(app).tool!=='scan')throw Error('Scan tool closed during drag: '+state(app).message);
}
[yaw, px, py] = pose();
const m = middle([yaw, px, py]);
if(!check('dragged near where it belongs', Math.hypot(m.x, m.y + 5) < 0.4, `middle ${m.x.toFixed(2)}, ${m.y.toFixed(2)}; ${state(app).message}`))throw Error('Scan drag failed before fit');
cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.0, z: -3 } });
await sleep(400);
console.log('before fit', cli(['browser', 'screenshot']).screenshotPath);

// Fast observations can arrive before the next rendered frame. Poll only
// observations, never replay a click; keep the original assertions.
async function observe(predicate) {
  const deadline=Date.now()+8000;
  let snapshot;
  do {
    snapshot=state(app);
    if(predicate(snapshot)) return snapshot;
    await sleep(100);
  } while(Date.now()<deadline);
  return snapshot;
}
const placedByHand = state(app).scanPose;
await clickUi('scan-fit');
const proposed=await observe(s=>s.scanCandidate!=='' && /^Proposed:|^Fitted:/.test(s.message));
check('the fit is shown for you to accept; the placement in use is unchanged', proposed.scanPose === placedByHand && proposed.scanCandidate !== '', `${placedByHand} -> ${proposed.scanPose}; ${proposed.scanCandidate}; ${proposed.message}`);
await clickUi('scan-confirm');
[yaw, px, py] = pose();
check('fit snaps onto the traced walls', Math.abs(yaw - truth.yaw) < 0.3 && Math.hypot(px - truth.x, py - truth.y) < 0.03, `${yaw.toFixed(2)},${px.toFixed(3)},${py.toFixed(3)} vs ${truth.yaw},${truth.x.toFixed(3)},${truth.y.toFixed(3)}; ${state(app).message}`);
// (The fixture's long wall is thicker than traced, with a frame on it, so the fit lands within about a centimeter.)
check('panel reports the match', /^Fit kept/.test(state(app).message) || /^Fitted: its walls line up within (half a centimeter|1(\.\d)? cm); \d+% of what was seen agrees/.test(state(app).message), state(app).message);
await sleep(300);
check('confirmation hides the overlay and keeps its View setting off', !state(app).scanDrawn && !state(app).scanShown);
console.log('after fit', cli(['browser', 'screenshot']).screenshotPath);

// A deliberately wrong turn is refused, not "fitted" into a bad place.
await clickUi('scan-turn90');
const before = state(app).scanPose;
await clickUi('scan-fit');
const refused=await observe(s=>/^Could not fit/.test(s.message));
check('a bad fit is refused and the scan left as it was', /^Could not fit/.test(refused.message) && refused.scanPose === before, refused.message);
await clickUi('scan-turn90');
await clickUi('scan-turn90');
await clickUi('scan-turn90');
await clickUi('scan-fit');
// Looking around gathers points on the real walls (the emulated room's).
const s0 = state(app).scanSamples;
for (const x of [-1.5, -0.75, 0, 0.75, 1.5]) {
  await aim({ x, y: 1.3, z: -3.4 });
  await sleep(150);
}
check('looking around gathers real wall points', state(app).scanSamples > s0 + 3, `${s0} -> ${state(app).scanSamples}`);
check('scan drawn while lining it up', state(app).scanDrawn === true);
await clickUi('scan-show');
await sleep(200);
check('Hide scan hides it, even with the scan tool open', state(app).scanShown === false && state(app).scanDrawn === false);
await clickUi('scan-done');
await sleep(200);
check('stays hidden after Done', state(app).scanDrawn === false);
setState(app, 'tool', 'scan');
await sleep(300);
check('opening the scan tool shows it again', state(app).scanDrawn === true);
await clickUi('scan-show');
await sleep(200);
await clickUi('scan-show');
await sleep(200);
check('Show scan brings it back', state(app).scanDrawn === true);
await clickUi('scan-done');
check('done closes the tool', state(app).tool === 'select');
cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.6, z: -2 } });
// The placement is kept with the capture.
const placed = state(app).scanPose;
cli(['browser', 'reload'], {});
await sleep(3500);
const app2 = (await import('../lib.mjs')).entity('AppState');
for (let i = 0; i < 20 && !state(app2).scanPose; i++) await sleep(250);
check('placement survives a reload', state(app2).scanPose === placed, `${placed} -> ${state(app2).scanPose}`);
const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
