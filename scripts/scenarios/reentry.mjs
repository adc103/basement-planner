// Leaving AR and coming back keeps the room placement. On re-entry the plan
// waits (Restoring room position) for this session's floor space and the
// first pose of its saved anchor, then comes back where it was: no import,
// no rebuild. Also after a reload. When the anchor can't be restored, the
// saved handle is kept, the plan stays hidden, and Realign to room puts the
// whole plan back onto Space Setup's walls. Landmarks: two plan corners
// against Space Setup's nearest corners.
import { cli, clickUi, enterXR, ensureSession, errorsSinceReload, freshApp, makeChecker, setState, sleep, state, entity, LEFT, targets, pinch } from '../lib.mjs';

const { check, failed } = makeChecker();
await ensureSession();
let app = await freshApp();
const waitLock = async (want, s = 10) => {
  for (let i = 0; i < s * 4 && state(app).roomLock !== want; i++) await sleep(250);
  return state(app).roomLock;
};
const roomLogs = () => {
  const logs = cli(['browser', 'logs'], { count: 200 }).result;
  const since = Math.max(0, ...logs.filter((l) => l.kind === 'navigation').map((l) => l.timestamp));
  return logs.filter((l) => l.timestamp > since && /^\[room\]|^\[xr\] reference/.test(l.message)).map((l) => l.message);
};
const exitXR = async () => {
  cli(['xr', 'exit'], {});
  await sleep(1200);
};
const landmarksOk = (s) => {
  const cm = s.roomLandmarks.split(',').map(Number);
  return cm.length === 2 && cm.every((d) => d < 3);
};

await enterXR();
check('first visit: the plan is anchored once the floor space is ready', (await waitLock('placed')) === 'placed', state(app).roomLock);
for (let i = 0; i < 24 && state(app).roomSetup !== 'found'; i++) await sleep(250);
await clickUi('start-import');
for (let i = 0; i < 16 && state(app).walls < 4; i++) await sleep(250);
check('room imported (4 real walls)', state(app).walls === 4);
const walls = state(app).walls;
const logs1 = roomLogs();
console.log(logs1.join('\n'));
check('logged: floor space ready, then the anchor saved', logs1.some((l) => /floor space ready/.test(l)) && logs1.some((l) => /room position saved/.test(l)), logs1.join(' | '));

// Leave, walk somewhere else facing another way, come back.
await exitXR();
check('out of AR: off', state(app).roomLock === 'off', state(app).roomLock);
cli(['xr', 'enter'], {});
// Somewhere else in the room, facing another way (the emulator keeps its origin; a Quest's may differ).
cli(['xr', 'set-transform'], { device: 'headset', position: { x: 1.5, y: 1.6, z: 1.2 } });
cli(['xr', 'look-at'], { device: 'headset', target: { x: -2, y: 1.2, z: -1 } });
let saw = new Set();
for (let i = 0; i < 40 && state(app).roomLock !== 'placed'; i++) {
  saw.add(state(app).roomLock);
  await sleep(100);
}
await sleep(500);
let s = state(app);
{
  const l = roomLogs();
  const ready = l.findIndex((x) => /floor space ready/.test(x));
  const restored = l.findIndex((x) => /anchor restored, waiting/.test(x));
  const first = l.findIndex((x) => /anchor first pose/.test(x));
  check('re-entry waits: floor space ready, then the anchor restored, then its first pose', ready >= 0 && ready < restored && restored < first, l.join(' | '));
}
check('then the plan is back in place, with no import', s.roomLock === 'placed' && s.walls === walls, `${s.roomLock}; ${s.walls} walls; ${s.message}`);
check('and lines up with the room (landmarks within 3 cm of Space Setup corners)', landmarksOk(s), s.roomLandmarks);
const logs2 = roomLogs();
check('logged: floor space ready, the anchor restored and its first pose', logs2.some((l) => /anchor first pose/.test(l)), logs2.slice(-6).join(' | '));
check('no new anchor was made on re-entry', !logs2.slice(logs1.length).some((l) => /room position saved/.test(l)), logs2.slice(logs1.length).join(' | '));

// A reload: the same.
cli(['browser', 'reload'], {});
await sleep(5000);
app = entity('AppState');
await enterXR();
s = { roomLock: await waitLock('placed') , ...state(app) };
check('after a reload: back in place, nothing imported again', s.roomLock === 'placed' && s.walls === walls && landmarksOk(s), `${s.roomLock}; ${s.walls}; ${s.roomLandmarks}`);

// Placed somewhere else by hand (as Align would), it comes back there, not to
// where Space Setup is: the anchor carries the whole room pose, not just "home".
const checksBefore = () => roomLogs().filter((l) => /check: (in place|corrected|ambiguous|not checked)/.test(l)).length;
setState(app, 'planShiftTest', '0.3,0.2,8,anchor');
for (let i = 0; i < 20 && !roomLogs().slice(-2).some((l) => /room position saved/.test(l)); i++) await sleep(250);
for (let i = 0; i < 60 && !roomLogs().slice(-3).some((l) => /check: offset from Space Setup recorded/.test(l)); i++) await sleep(250);
await exitXR();
const n0 = checksBefore();
cli(['xr', 'enter'], {});
cli(['xr', 'set-transform'], { device: 'headset', position: { x: -1, y: 1.6, z: 0.5 } });
s = { roomLock: await waitLock('placed'), ...state(app) };
await sleep(400);
s = state(app);
for (let i = 0; i < 80 && checksBefore() <= n0; i++) await sleep(250);
s = state(app);
const shifted = s.roomLandmarks.split(',').map(Number);
{
  const last = roomLogs().filter((l) => /check: (in place|corrected|ambiguous|not checked)/.test(l)).pop() ?? '';
  check('and the room check leaves a hand placement alone', /check: in place/.test(last), last);
}
check('a hand placement comes back where it was put (landmarks off by the shift, not reset)', s.roomLock === 'placed' && shifted.every((d) => d > 15), `${s.roomLock}; ${s.roomLandmarks}`);
await exitXR();
cli(['xr', 'enter'], {});
await waitLock('placed');
await sleep(400);
const again = state(app).roomLandmarks.split(',').map(Number);
check('and again on the next visit, to the centimetre', again.every((d, i) => Math.abs(d - shifted[i]) < 1), `${shifted} -> ${again}`);

setState(app, 'planShiftTest', '-0.3,-0.2,-8,anchor');
for (let i = 0; i < 20 && !roomLogs().slice(-2).some((l) => /room position saved/.test(l)); i++) await sleep(250);
for (let i = 0; i < 60 && !roomLogs().slice(-3).some((l) => /check: offset from Space Setup recorded \(0\.0/.test(l)); i++) await sleep(250);
check('placed by hand: its offset from Space Setup is recorded once the walls settle', roomLogs().some((l) => /check: offset from Space Setup recorded/.test(l)), roomLogs().slice(-4).join(' | '));

// The anchor comes back off (as a Quest sometimes does): the plan is 25 cm and 6 degrees out on return.
setState(app, 'anchorDriftTest', '0.25,-0.15,6');
await sleep(300);
await exitXR();
cli(['xr', 'enter'], {});
await waitLock('placed');
for (let i = 0; i < 30 && !roomLogs().some((l) => /check: corrected|room check corrected/.test(l)); i++) await sleep(250);
await sleep(500);
s = state(app);
check('a drifted anchor is re-fitted to the room on return', roomLogs().some((l) => /room check corrected: moved 0\.2\d* m, turned -?[56]\.\d deg/.test(l)), roomLogs().filter((l) => /check|corrected/.test(l)).join(' | '));
check('and lines up with the room again (landmarks within 3 cm)', s.roomLock === 'placed' && s.walls === walls && landmarksOk(s), `${s.roomLock}; ${s.walls}; ${s.roomLandmarks}; ${s.message}`);

// The saved position can't be restored: kept, plan hidden, Realign puts it back.
const savesBefore = roomLogs().filter((l) => /room position saved/.test(l)).length;
setState(app, 'anchorHandleBreak', true);
await sleep(300);
await exitXR();
cli(['xr', 'enter'], {});
// And the placement in memory is stale (as from another session): 40 cm off and turned 12 degrees.
setState(app, 'planShiftTest', '0.4,-0.3,12');
s = { roomLock: await waitLock('lost', 15), ...state(app) };
check('an unrestorable anchor: lost, not re-anchored somewhere stale', s.roomLock === 'lost' && roomLogs().filter((l) => /room position saved/.test(l)).length === savesBefore, `${s.roomLock}; ${roomLogs().slice(-4).join(' | ')}`);
const planShown = cli(['ecs', 'find'], { namePattern: '^PlanSpace$' }).result.entities[0];
const vis = planShown ? cli(['ecs', 'query'], { entityIndex: planShown.entityIndex }).result : null;
console.log('PlanSpace', JSON.stringify(vis)?.slice(0, 200));
await sleep(800);
check('the card offers Align', cli(['xr', 'list-targets']).result.targets.some((t) => t.name === 'start-align'));
check('no recovery with unsaved corners', !targets().some(t => t.name === 'start-corners'));
await clickUi('start-align');
await sleep(1500);
s = state(app);
check('Align puts the whole plan back (same walls, landmarks within 3 cm)', s.roomLock === 'placed' && s.walls === walls && landmarksOk(s), `${s.roomLock}; ${s.walls}; ${s.roomLandmarks}; ${s.message}`);
check('it moved the plan back by about the stale offset', roomLogs().some((l) => /realigned: moved 0\.(4|5)\d* m, turned -?1[12]\.\d deg/.test(l)), roomLogs().filter((l) => /realigned/.test(l)).join(' | '));
check('and saves a new room position', roomLogs().some((l) => /room position saved/.test(l)), roomLogs().slice(-4).join(' | '));

// Save a fallback pair directly from Setup. A short second pick must keep the first.
const wrist = async up => {
  cli(['xr', 'set-transform'], { device: LEFT, position: up ? { x: -0.1, y: 1.3, z: -0.4 } : { x: -0.3, y: 0.9, z: -0.15 } });
  await sleep(500);
};
cli(['xr', 'set-transform'], { device: 'headset', position: { x: 0, y: 1.6, z: 0 } });
cli(['xr', 'look-at'], { device: 'headset', target: { x: -0.1, y: 1.3, z: -0.4 } });
await wrist(true);
if (!targets().some(t => t.name === 'align-corners')) await clickUi('group-room');
await clickUi('align-corners');
await wrist(false);
check('save corners starts at corner 1', state(app).cornerStep === 1, state(app).message);
const first = { x: -1, y: 0, z: -2 };
const second = { x: 1, y: 0, z: -2 };
await pinch(first);
await pinch({ x: -0.89, y: 0, z: -2 });
s = state(app);
check('a short second pick preserves corner 1', s.cornerStep === 2 && /Corner 1 kept/.test(s.message), s.message);
await pinch(second);
s = state(app);
check('a valid second pick saves the pair', s.cornerStep === 0 && /Reference corners saved/.test(s.message), s.message);

setState(app, 'anchorHandleBreak', true);
await sleep(300);
await exitXR();
cli(['xr', 'enter'], {});
await waitLock('lost', 15);
await sleep(800);
check('saved corners now offered for recovery', targets().some(t => t.name === 'start-corners'));
setState(app, 'planShiftTest', '0.25,-0.2,7');
await sleep(300);
await clickUi('start-corners');
await pinch(first);
await pinch(second);
// With a saved pair, roomLandmarks measures the distance from those arbitrary
// floor points to scan corners. Check the whole wall fit from this recovery instead.
const recoveryOffset = () => {
  const logs = roomLogs();
  const lost = logs.findLastIndex(l => /anchor restore failed/.test(l));
  return lost < 0 ? null : logs.slice(lost + 1).join(' ').match(/offset from Space Setup recorded \(([\d.]+) cm, ([\d.]+) deg/);
};
for (let i = 0; i < 60 && !recoveryOffset(); i++) await sleep(250);
s = state(app);
const offset = recoveryOffset();
check('saved pair restores the plan without changing its walls', s.roomLock === 'placed' && s.cornerStep === 0 && s.walls === walls &&
  !!offset && Number(offset[1]) < 3 && Number(offset[2]) < 1, roomLogs().slice(-6).join(' | '));

const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
