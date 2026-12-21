// See-through with the photo scan: the synthetic capture has grey walls and a
// magenta "room next door" 1.5 m behind its long wall. That wall is thicker
// than traced (a cyan back face 0.28 m behind) and has a yellow picture frame
// on it, so a cut must show only what lies beyond the whole wall, from any angle. Marking that real wall
// to remove shows the magenta through it (and only there); keeping it hides it
// again; a half wall shows it above the cut.
// Pixels are counted in runtime screenshots. Saves screenshots.
import sharp from 'sharp';
import { cli, clickUi, enterXR, ensureSession, errorsSinceReload, freshApp, makeChecker, pinch, setState, sleep, state, LEFT, RIGHT } from '../lib.mjs';

// CI can exercise the two independent halves in parallel. Direct invocation
// (without a part) still runs the entire original sequence in one session.
const part = process.argv.find(arg => arg.startsWith('--part='))?.slice(7) ?? 'all';
if (!['all', 'geometry', 'history'].includes(part)) throw Error('Invalid see-through part: '+part);
const { check, failed } = makeChecker();
await ensureSession();
const app = await freshApp({ depth: true });
setState(app, 'captureClearRequested', true);
// Cold: no saved prunings, so each side is built in full and pruned in the background.
setState(app, 'pruneCacheClearRequested', true);
await sleep(400);
setState(app, 'fixtureWallsRequested', true);
setState(app, 'captureFixtureFile', 'capture-fixture.zip');
setState(app, 'captureFixtureRequested', true);
for (let i = 0; i < 40 && !state(app).captureLoaded; i++) await sleep(250);
check('capture with photo scan imported', state(app).captureLoaded);
// Where the fit puts it (see capture-align): plan = turn(-17 deg) * capture + t.
{
  const a = (-17 * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  setState(app, 'scanPoseRequested', `-17,${-4 - (c * 3 - s * -2)},${-8 - (s * 3 + c * -2)}`);
}
await enterXR();
cli(['xr', 'set-transform'], { device: 'headset', position: { x: 0, y: 1.6, z: 0 } });
cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.3, z: -8 } });
await sleep(400);

/** Shares of the middle of the view in the test colours. Several frames: splats sort over a few. */
async function colours(label) {
  // Point the right ray at the floor by your feet: with no tool on, whatever it points at is highlighted (selecting is the default).
  cli(['xr', 'look-at'], { device: RIGHT, target: { x: 0.3, y: 0, z: 0 } });
  await sleep(150);
  let path = '';
  for (let i = 0; i < 4; i++) {
    path = cli(['browser', 'screenshot']).screenshotPath;
    await sleep(300);
  }
  const img = sharp(path);
  const { width, height } = await img.metadata();
  const w = Math.round(width * 0.5);
  const h = Math.round(height * 0.5);
  const { data, info } = await img.extract({ left: Math.round(width * 0.25), top: Math.round(height * 0.25), width: w, height: h }).raw().toBuffer({ resolveWithObject: true });
  const n = { magenta: 0, cyan: 0, yellow: 0, orange: 0 };
  for (let i = 0; i < data.length; i += info.channels) {
    const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
    if (r > 140 && g < 100 && b > 140) n.magenta++;
    else if (r < 90 && g > 160 && b > 160) n.cyan++;
    else if (r > 160 && g > 160 && b < 90) n.yellow++;
    else if (r > 200 && g > 90 && g < 170 && b < 80) n.orange++;
  }
  for (const k in n) n[k] /= w * h;
  console.log(`${label}: ${Object.entries(n).map(([k, v]) => `${(v * 100).toFixed(1)}% ${k}`).join(', ')}`, path);
  return n;
}
const magenta = async (label) => (await colours(label)).magenta;

let removed = Infinity;
if (part !== 'history') {
  check('nothing shown while every real wall stands', (await magenta('walls standing')) < 0.002 && state(app).revealCount === 0);

  // Select the long real wall (8 m ahead) and remove it from its panel.
  setState(app, 'tool', 'select');
  await pinch({ x: 0, y: 1.2, z: -8.1 });
  check('real wall selected', state(app).selectedKind === 'wall', state(app).selectedKind);
  await clickUi('structure-details');
  await clickUi('wall-remove');
  check('wall marked to remove, and says what it shows', /Marked to remove\. (Preparing the preview|Shows what was scanned behind)/.test(state(app).message), state(app).message);
  check('one see-through window', state(app).revealCount === 1, `${state(app).revealCount}`);
  for (let i = 0; i < 40 && state(app).splatState !== 'ready'; i++) await sleep(250);
  check('photo scan loaded', state(app).splatState === 'ready', state(app).splatState);
  check("Hyperscape's SPZ is drawn with its own kernel", state(app).splatKernel === 'rayquad', state(app).splatKernel);
  setState(app, 'selectedKind', 'none');
  await sleep(300);
  cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.3, z: -8 } });
  const removedAll = await colours('wall removed');
  removed = removedAll.magenta;
  check('the room behind shows through the removed wall', removed > 0.05, `${(removed * 100).toFixed(1)}%`);
  check("the wall's own back face and the frame on it do not show", removedAll.cyan < 0.002 && removedAll.yellow < 0.002, JSON.stringify(removedAll));
  // Looking away from the window: nothing.
  cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.3, z: 8 } });
  check('only through the window', (await magenta('looking away')) < 0.002);
  cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.3, z: -8 } });

  // Walk through the removed wall: the set for the far side is drawn there (built as a neighbour, not left behind pruning).
  {
    cli(['xr', 'set-transform'], { device: 'headset', position: { x: 0, y: 1.6, z: -9.2 } });
    cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.3, z: 0 } });
    const perfSet = () => cli(['browser', 'logs'], { count: 40 }).result.map((l) => l.message).filter((m) => /^\[perf\]/.test(m)).at(-1) ?? '';
    for (let i = 0; i < 16 && !/own [\d,]+ \[-\]/.test(perfSet()); i++) {
      cli(['browser', 'screenshot']);
      await sleep(300);
    }
    check('through the cut, the far side\'s set is drawn', /own [\d,]+ \[-\]/.test(perfSet()), perfSet().slice(0, 160));
    cli(['xr', 'set-transform'], { device: 'headset', position: { x: 0, y: 1.6, z: 0 } });
    cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.3, z: -8 } });
    await sleep(400);
  }

  // Keep it: closed again.
  setState(app, 'tool', 'select');
  await pinch({ x: 0, y: 1.2, z: -8.1 });
  await clickUi('wall-remove');
  await sleep(300);
  setState(app, 'selectedKind', 'none');
  check('kept wall closes the window', state(app).revealCount === 0 && (await magenta('wall kept')) < 0.002);

}

// Cut-out tool, rectangle: two opposite corners on the real wall.
setState(app, 'tool', 'cutout');
await sleep(200);
await pinch({ x: -1, y: 0.9, z: -8.1 });
check('first corner asks for the opposite one', /opposite corner/.test(state(app).message), state(app).message);
await pinch({ x: 1, y: 2.0, z: -8.1 });
check('rectangle cut-out added', /Cut-out added/.test(state(app).message) && state(app).revealCount === 1, `${state(app).message}; ${state(app).revealCount}`);
setState(app, 'tool', 'select');
const rectAll = await colours('rectangle cut-out');
const rect = rectAll.magenta;
check('the room behind shows through the rectangle', rect > 0.01 && (part === 'history' || rect < removed), `${(rect * 100).toFixed(1)}%`);
check('straight on: no wall back face or frame in the cut', rectAll.cyan < 0.002 && rectAll.yellow < 0.002, JSON.stringify(rectAll));
if (part !== 'history') {
  // The emulator's back wall at -3.4 m is in front of the captured wall at -8 m.
  // Add the real wall from Space Setup so the full aperture is behind it.
  {
    setState(app, 'tool', 'cutout');
    const outlined = await colours('unobstructed rectangle outline');
    // The outline's antialiased amber pixels land in both warm colour bins.
    const warm = (pixels) => pixels.orange + pixels.yellow;
    check('the edit outline shows around the unobstructed window', warm(outlined) > warm(rectAll) + 0.0002, JSON.stringify(outlined));
    const count = state(app).walls;
    setState(app, 'tool', 'realwall');
    await pinch({ x: 0, y: 1.2, z: -3.4 });
    if (state(app).walls === count) await pinch({ x: -2, y: 1.2, z: -3.4 });
    check('a real wall was added in front of the cut', state(app).walls === count + 1, state(app).message);
    setState(app, 'tool', 'select');
    setState(app, 'selectedKind', 'none');
    const blocked = await colours('rectangle behind added real wall, no active tool');
    check('the added real wall hides the live reveal in neutral view', state(app).revealCount === 1 && blocked.magenta < 0.002, JSON.stringify(blocked));
    setState(app, 'showRealWalls', false);
    const hidden = await magenta('rectangle behind added real wall, real wall overlays hidden');
    const hiddenState = state(app);
    check('hiding real wall overlays leaves physical wall occlusion active',
      hiddenState.showRealWalls === false && /\brealWalls:0\b/.test(hiddenState.layersDrawn)
        && hiddenState.revealCount === 1 && hidden < 0.002, `${hiddenState.layersDrawn}; ${hidden} magenta`);
    setState(app, 'tool', 'cutout');
    const blockedOutline = await colours('cutout editing behind added real wall');
    check('the added wall also hides the outline with the cutout tool on', blockedOutline.magenta < 0.002 && warm(blockedOutline) < 0.0002, JSON.stringify(blockedOutline));
    // Remove just the foreground wall. The original opening remains unselected.
    setState(app, 'tool', 'delete');
    await pinch({ x: 0, y: 1.2, z: -3.4 });
    setState(app, 'tool', 'select');
    check('removing the added wall restores the same reveal with real wall overlays hidden', state(app).walls === count
      && Math.abs((await magenta('rectangle unobstructed again')) - rect) < 0.003, state(app).message);
    setState(app, 'showRealWalls', true);
  }

  // At an angle, from both sides of the room: still the room beyond, through both faces of the wall, never the wall's inside.
  for (const x of [2.2, -2.2]) {
    cli(['xr', 'set-transform'], { device: 'headset', position: { x, y: 1.6, z: 0.5 } });
    cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.45, z: -8 } });
    await sleep(300);
    const oblique = await colours(`rectangle cut-out, at an angle from x ${x}`);
    check(`at an angle (x ${x}) the room behind still shows, a little less of it`, oblique.magenta > rect * 0.4 && oblique.magenta < rect, JSON.stringify(oblique));
    check(`at an angle (x ${x}) no wall back face or frame shows`, oblique.cyan < 0.002 && oblique.yellow < 0.002, JSON.stringify(oblique));
  }
  // From the room next door looking back: the room beyond (this side), not the frame or the back face.
  cli(['xr', 'set-transform'], { device: 'headset', position: { x: 0, y: 1.6, z: -9.3 } });
  cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.45, z: -4 } });
  await sleep(300);
  const back = await colours('rectangle cut-out, from the other side');
  check('from the other side the frame and the wall face do not show', back.cyan < 0.002 && back.yellow < 0.002 && back.magenta < 0.002, JSON.stringify(back));
  check('from the other side the room beyond shows (the cabinet in it)', back.orange > 0.002, JSON.stringify(back));
  cli(['xr', 'set-transform'], { device: 'headset', position: { x: 0, y: 1.6, z: 0 } });
  cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.3, z: -8 } });
  await sleep(300);
  // Solid fills planned walls only in AR: it never covers a cut in a real wall.
  setState(app, 'display', 'solid');
  await sleep(300);
  const solid = await magenta('rectangle cut-out, Solid');
  check('Solid still shows the room behind the cut', solid > rect * 0.8, `${(solid * 100).toFixed(1)}% vs ${(rect * 100).toFixed(1)}%`);
  setState(app, 'display', 'ghost');
  await sleep(300);

}

if (part === 'geometry') {
  // The headset's Settings offer Scan resolution once a capture is loaded; 70% is the default.
  setState(app, 'settingsOpen', true);
  await sleep(500);
  const settings = cli(['ecs', 'find'], { namePattern: '^Settings Panel$' }).result.entities[0].entityIndex;
  const scanKey = (v) => cli(['ui', 'inspect'], { entityIndex: settings, selector: '#settings-scan-' + v }).result.elements[0];
  const keys = ['100', '85', '70', '50'].map(scanKey);
  check('Settings show the four Scan resolution choices in one row', keys.every((k) => k && !k.state?.clipped && Math.abs(k.layout.relativeCenter[1] - keys[0].layout.relativeCenter[1]) < 2), JSON.stringify(keys.map((k) => k?.layout?.relativeCenter)));
  await clickUi('settings-scan-50');
  await sleep(300);
  const status = cli(['ui', 'inspect'], { entityIndex: settings, selector: '#settings-status' }).result.elements[0]?.text;
  check('choosing 50% in the headset applies it, at 90 Hz', /50% in cuts, 90 Hz/.test(status ?? ''), status);
  await clickUi('settings-scan-70');
  // Restart AR: a new session (the only thing that hides Quest's boundary again), with the plan placed again.
  const pressedAt = Date.now();
  const starts = () => cli(['browser', 'logs'], { count: 200 }).result.filter((l) => l.timestamp >= pressedAt && String(l.message).includes('[xr] session features')).length;
  const before = 0;
  await clickUi('settings-restart-ar');
  let xr = null;
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    xr = cli(['xr', 'status']).result;
    if (xr.sessionActive && starts() > before) break;
  }
  check('Restart AR ends the session and starts a new one', xr.sessionActive && starts() > before, `active ${xr.sessionActive}, starts ${before} -> ${starts()}`);
  setState(app, 'settingsOpen', false);
  await sleep(300);
  const errors = errorsSinceReload();
  check('no console errors', errors.length === 0, errors.join(' | '));
  process.exit(failed() ? 1 : 0);
}

// Any shape: a triangle, closed by pinching the first corner again.
setState(app, 'cutoutShape', 'free');
setState(app, 'tool', 'cutout');
await sleep(200);
for (const p of [{ x: -2.5, y: 0.3 }, { x: -1.5, y: 0.3 }, { x: -2, y: 1.6 }, { x: -2.5, y: 0.3 }]) await pinch({ ...p, z: -8.1 });
check('triangle cut-out added', state(app).revealCount === 2, `${state(app).message}; ${state(app).revealCount}`);
const builtLogs = () => cli(['browser', 'logs'], { count: 200 }).result.filter((l) => /^\[reveal\] built/.test(l.message)).map((l) => l.message);
check('adding a cut builds only that window (the other is reused)', /^\[reveal\] built 1 of 2 windows/.test(builtLogs().at(-1) ?? ''), builtLogs().at(-1));
setState(app, 'tool', 'select');
const both = await magenta('rectangle and triangle');
check('the triangle shows the room behind too', both > rect, `${(both * 100).toFixed(1)}% vs ${(rect * 100).toFixed(1)}%`);
// Two cuts in one wall: walking through it puts you behind both at once, and that set is ready (cold cache: built, not saved).
{
  const perfSet = () => cli(['browser', 'logs'], { count: 40 }).result.map((l) => l.message).filter((m) => /^\[perf\]/.test(m)).at(-1) ?? '';
  const shownSides = () => perfSet().match(/own [\d,]+ \[([+-]+)\]/)?.[1] ?? '';
  for (let i = 0; i < 10; i++) {
    cli(['browser', 'screenshot']);
    await sleep(300);
  }
  const here = shownSides();
  const there = [...here].map((c) => (c === '+' ? '-' : '+')).join('');
  check('two cuts in the wall, both on this side', here.length === 2 && (here === '++' || here === '--'), here);
  const esc = there.replace(/[+]/g, '\\+');
  const built = cli(['browser', 'logs'], { count: 200 }).result.filter((l) => new RegExp(`^\\[cut-splats\\].*for sides \\[${esc}\\]`).test(l.message));
  check('the set for the other side of that wall is ready before you cross', built.length > 0, `[${there}] not built ahead`);
  cli(['xr', 'set-transform'], { device: 'headset', position: { x: -0.5, y: 1.6, z: -9.3 } });
  cli(['xr', 'look-at'], { device: 'headset', target: { x: -0.5, y: 1.3, z: 0 } });
  for (let i = 0; i < 16 && shownSides() !== there; i++) {
    cli(['browser', 'screenshot']);
    await sleep(300);
  }
  check('through a wall with two cuts, the set for behind both is drawn', shownSides() === there, perfSet().slice(0, 160));
  cli(['xr', 'set-transform'], { device: 'headset', position: { x: 0, y: 1.6, z: 0 } });
  cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.3, z: -8 } });
  await sleep(300);
}
// Undo and Redo (wrist menu) bring the window and its clipping back exactly.
const wrist = () => {
  cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.1, y: 1.3, z: -0.4 } });
  cli(['xr', 'look-at'], { device: 'headset', target: { x: -0.1, y: 1.3, z: -0.4 } });
  cli(['xr', 'set-transform'], { device: RIGHT, position: { x: 0.2, y: 1.1, z: -0.25 } });
};
wrist();
await sleep(500);
await clickUi('undo');
await sleep(400);
check('Undo takes the triangle away', state(app).revealCount === 1, `${state(app).revealCount}; ${state(app).message}`);
await clickUi('redo');
await sleep(400);
check('Redo brings it back', state(app).revealCount === 2, `${state(app).revealCount}; ${state(app).message}`);
setState(app, 'selectedKind', 'none');
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.3, y: 0.9, z: -0.1 } });
cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.3, z: -8 } });
await sleep(300);
const redone = await colours('after undo and redo');
check('and it shows the same', Math.abs(redone.magenta - both) < 0.003 && redone.cyan < 0.002 && redone.yellow < 0.002, JSON.stringify(redone));
// An unrelated edit (a pin on the floor) leaves the windows and their wall-depth estimate alone.
{
  const n = builtLogs().length;
  const tool = state(app).tool;
  setState(app, 'objectPreset', 'drain');
  setState(app, 'tool', 'place');
  await sleep(200);
  await pinch({ x: 1.0, y: 0, z: -2.5 });
  setState(app, 'tool', tool);
  await sleep(400);
  check('an unrelated edit rebuilds no window', builtLogs().length === n && state(app).pinsInfo !== '', `${n} -> ${builtLogs().length}; pins ${state(app).pinsInfo}`);
}
// A proposed placement (say a wrong half-turn) is only a candidate: the cuts keep showing through the accepted one.
const accepted = state(app).scanPose;
{
  const [yaw, x, y] = accepted.split(',').map(Number);
  setState(app, 'scanPoseRequested', `candidate:${yaw + 180},${x + 3},${y - 2}`);
}
await sleep(400);
const withCandidate = await colours('with a far-off candidate, not accepted');
check('a candidate leaves the cuts and the placement as they were', state(app).scanPose === accepted && state(app).scanCandidate !== '' && Math.abs(withCandidate.magenta - both) < 0.003, `${state(app).scanPose}; ${JSON.stringify(withCandidate)}`);
// Use this fit applies it: now the cuts show through the new placement (the room behind is gone from them).
setState(app, 'tool', 'scan');
await sleep(500);
await clickUi('scan-confirm');
setState(app, 'tool', 'select');
await sleep(500);
const appliedAll = await colours('candidate accepted');
check('Use this fit applies it, and the cuts follow', state(app).scanPose !== accepted && state(app).scanCandidate === '' && appliedAll.magenta < both / 2, `${accepted} -> ${state(app).scanPose}; ${JSON.stringify(appliedAll)}`);
setState(app, 'scanPoseRequested', accepted);
await sleep(400);

// Delete removes the one under the ray.
setState(app, 'tool', 'delete');
await sleep(200);
await pinch({ x: 0, y: 1.4, z: -8.1 });
check('Delete removes the cut-out under the ray', state(app).revealCount === 1 && /Cut-out deleted/.test(state(app).message), `${state(app).message}; ${state(app).revealCount}`);
setState(app, 'tool', 'delete');
await pinch({ x: -2, y: 0.6, z: -8.1 });
setState(app, 'tool', 'select');
await sleep(200);
const half = rect;

// A new door cut into the real wall: the room behind shows in the doorway only.
setState(app, 'tool', 'doors');
await sleep(200);
await pinch({ x: 0, y: 1.0, z: -8.1 });
await sleep(300);
check('a door added to a real wall is a new cut', state(app).revealCount === 1, `${state(app).revealCount}; ${state(app).message}`);
setState(app, 'tool', 'select');
const door = await magenta('door cut');
check('the room behind shows through the doorway', door > 0.003 && door < half, `${(door * 100).toFixed(1)}%`);
setState(app, 'tool', 'delete');
await pinch({ x: 0, y: 1.0, z: -8.1 });
await sleep(300);
check('deleting the door closes it', state(app).revealCount === 0, `${state(app).revealCount}`);

// Pruning is saved: the same cut opened again comes back pruned from storage, without pruning again.
{
  const removeWall = async (restore = false) => {
    setState(app, 'tool', 'select');
    await pinch({ x: 0, y: 1.2, z: -8.1 });
    if (!restore) await clickUi('structure-details');
    await clickUi('wall-remove');
    setState(app, 'tool', 'select');
    setState(app, 'selectedKind', 'none');
    for (let i = 0; i < 4; i++) {
      cli(['browser', 'screenshot']);
      await sleep(400);
    }
  };
  const cutLogs = (since = 0) => cli(['browser', 'logs'], { count: 200 }).result.filter((l) => l.timestamp > since && /^\[cut-splats\]/.test(l.message)).map((l) => l.message);
  const lastTime = () => Math.max(0, ...cli(['browser', 'logs'], { count: 50 }).result.map((l) => l.timestamp));
  await removeWall();
  for (let i = 0; i < 20 && !cutLogs().slice(-4).some((m) => /after pruning|not pruned|saved pruning/.test(m)); i++) await sleep(250);
  await removeWall(true); // the wall back
  const t = lastTime();
  await removeWall(); // and out again
  const hit = () => cutLogs(t).some((m) => /by the saved pruning/.test(m));
  for (let i = 0; i < 20 && !hit(); i++) await sleep(250);
  check('a cut opened again comes back pruned from storage', hit(), cutLogs(t).join(' | '));
  await removeWall(true); // leave the wall standing
}

// The perf probe's timeline: tagged lines with frame times and the scan's work.
const perf = cli(['browser', 'logs'], { count: 200 }).result.filter((l) => /^\[perf\]/.test(l.message)).map((l) => l.message);
console.log(perf.slice(-3).join('\n'));
check('the perf timeline records frames, the scan draw and the cuts in view', perf.some((l) => /splat reveal, cuts [1-9]\d*\/\d+ in view\] frame [\d.]+ p95/.test(l)) && perf.some((l) => /cut rebuilds/.test(l)), perf.at(-1));
check('and counts the cut-out renderer\'s draws and splats', perf.some((l) => /[\d.]+ draws\/frame \(1 = both eyes in one pass\), [\d,]+ splats\/draw/.test(l)), perf.filter((l) => /splat reveal/.test(l)).at(-1));
// Off -> cut-out -> off happened above: never a mode change after the draw state was set.
const allLogs = cli(['browser', 'logs'], { count: 200 }).result;
const sinceLoad = Math.max(0, ...allLogs.filter((l) => l.kind === 'navigation').map((l) => l.timestamp));
const late = allLogs.filter((l) => l.timestamp > sinceLoad && /\[splat\] late mode change/.test(l.message));
check('see-through decisions and the splat draw state agree every frame', late.length === 0 && state(app).splatLateModes === 0, `${state(app).splatLateModes} late; ${late.map((l) => l.message).join(' | ')}`);
const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
