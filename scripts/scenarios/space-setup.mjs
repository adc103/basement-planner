// Space Setup as the way a room gets in. Entering AR with no real walls, the
// start card looks for the room Quest saved, draws its walls, doors and
// windows in the room and offers Use this room. With no room saved, it offers
// Scan room (Quest's room scan, emulated here: the emulator has no
// initiateRoomCapture), which works once per session, and shows the room when
// it comes back. Without the room scan, it says where Space Setup is in
// Settings. The raw plane labels go to the console (and the debug report).
import { cli, clickUi, enterXR, ensureSession, errorsSinceReload, freshApp, makeChecker, setState, sleep, state, targets } from '../lib.mjs';

const { check, failed } = makeChecker();
await ensureSession();
const st = (app) => state(app);
const cardText = (selector = '#welcome-heading') => {
  const panel = cli(['ecs', 'find'], { namePattern: '^welcome-panel$|Welcome' }).result.entities[0];
  const ui = cli(['ui', 'inspect'], { entityIndex: panel.entityIndex, selector }).result;
  return JSON.stringify(ui).match(/"text":"([^"]*)"/)?.[1] ?? '';
};
const waitFor = async (app, test, s = 8) => {
  for (let i = 0; i < s * 4 && !test(st(app)); i++) await sleep(250);
  return st(app);
};

// 1. A saved room: found, previewed, used.
let app = await freshApp();
await enterXR();
cli(['xr', 'set-transform'], { device: 'headset', position: { x: 0, y: 1.6, z: 0 } });
cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.4, z: -2 } });
let s = await waitFor(app, (v) => v.roomSetup === 'found');
check('a saved Space Setup room is found within a few seconds', s.roomSetup === 'found', s.roomSetup);
check('the card says what it has', /^\d+ walls?(, \d+ doors?)?(, \d+ windows?)?/.test(s.roomSetupInfo), s.roomSetupInfo);
// The card's buttons lay out a frame or two after the status changes.
let offered = false;
for (let i = 0; i < 20 && !offered; i++) {
  offered = targets().some((t) => t.name === 'start-import');
  if (!offered) await sleep(150);
}
check('and offers Use this room', offered);
check('preview details are visible on the card', cardText('#welcome-room') === s.roomSetupInfo, cardText('#welcome-room'));
check('drawing manually remains available', targets().some(t => t.name === 'start-draw'));
// The log line carries a running build number; the log buffer only keeps 200 lines, so counting lines can go down.
const builds = () => Math.max(0, ...cli(['browser', 'logs'], { count: 200 }).result.map((l) => +(/\[space-setup\] preview built \((\d+)\)/.exec(l.message)?.[1] ?? 0)));
const b0 = builds();
await sleep(3000);
check('while the preview is open, the room is not rebuilt every frame', builds() === b0, `${b0} -> ${builds()} builds in 3 s`);
const preview = cli(['ecs', 'find'], { namePattern: '^SpaceSetupPreview' }).result;
check('its walls, doors and windows are drawn in the room', preview.total >= 1, JSON.stringify(preview.entities?.map((e) => e.name)));
cli(['browser', 'screenshot'], { }); // settle a frame
const shot = cli(['browser', 'screenshot']).screenshotPath;
console.log('preview screenshot', shot);
const logs = cli(['browser', 'logs'], { count: 200 }).result.filter((l) => /\[space-setup\] planes/.test(l.message));
check('the raw plane and mesh labels are logged for the debug report', logs.length > 0 && /planes \d+: .*wall×\d+/.test(logs.at(-1).message), logs.at(-1)?.message);
await clickUi('start-import');
s = await waitFor(app, (v) => v.walls > 0, 4);
check('Use this room brings in the real walls', s.walls === 4 && /Imported 4 real walls/.test(s.message), `${s.walls}; ${s.message}`);
check('and the card and preview go', s.roomSetup === 'done' && !targets().some((t) => t.name === 'start-import'), s.roomSetup);
check('the pictures and screen Space Setup recognised hang on the real walls', s.wallItems === 4, `${s.wallItems}`);
await sleep(300);
console.log('imported room screenshot', cli(['browser', 'screenshot']).screenshotPath);
// A picture that arrives later (as a labelled mesh), with the walls unchanged: it is added without re-importing.
const wallsBefore = st(app).walls;
const wallFixtures = st(app).wallItems;
const frame = (x0, x1, y0, y1, z) => ({ label: 'wall art', corners: [x0, x1].flatMap((x) => [y0, y1].flatMap((y) => [[x, y, z], [x, y, z + 0.03]])) });
setState(app, 'wallArtTest', JSON.stringify([frame(1.2, 1.8, 1.2, 1.6, -3.4 + 0.01)]));
s = await waitFor(app, (v) => v.wallItems === wallFixtures + 1, 4);
const menuStatus = () => { const menu = cli(['ecs', 'find'], { namePattern: '^Menu$' }).result.entities[0]; return cli(['ui', 'inspect'], { entityIndex: menu.entityIndex, selector: '#menu-status' }).result.elements[0]?.text ?? ''; };
const notice = menuStatus();
check('a picture that arrives later is added, walls left alone, and the dock says so', s.wallItems === wallFixtures + 1 && s.walls === wallsBefore && notice.includes(`wall fixtures updated: ${wallFixtures + 1}`), `${s.wallItems}; ${notice}`);
check('picture outlines drawn', /pictures:1/.test(st(app).layersDrawn), st(app).layersDrawn);
setState(app, 'showPictures', false);
await sleep(200);
check('View > Show Pictures off hides them (the plan keeps them)', /pictures:0/.test(st(app).layersDrawn) && st(app).wallItems === wallFixtures + 1, st(app).layersDrawn);
setState(app, 'showPictures', true);
await sleep(200);
// A rescan with the same walls but a different picture: the old one goes, the new one comes.
const withLate = st(app).wallItemsInfo;
setState(app, 'wallArtTest', JSON.stringify([frame(-2.0, -1.7, 0.9, 1.3, -3.4 + 0.01)]));
s = await waitFor(app, (v) => v.wallItemsInfo !== withLate, 4);
check('same walls, different pictures: the pictures follow', s.wallItems === wallFixtures + 1 && s.walls === wallsBefore && s.wallItemsInfo !== withLate, `${withLate} -> ${s.wallItemsInfo}`);
setState(app, 'wallArtTest', '');
s = await waitFor(app, (v) => v.wallItems === wallFixtures, 4);
check('and back to the original wall fixtures', s.wallItems === wallFixtures, `${s.wallItems}`);
// Leaving AR takes Space Setup's planes and meshes away: the saved pictures stay.
cli(['xr', 'exit'], {});
await sleep(2500);
check('pictures survive leaving AR (no planes to see)', st(app).wallItems === wallFixtures, `${st(app).wallItems}`);
await enterXR();
for (let i = 0; i < 40 && st(app).roomLock !== 'placed'; i++) await sleep(250);
await sleep(1500);
check('and are still there back in AR', st(app).wallItems === wallFixtures && st(app).roomLock === 'placed', `${st(app).wallItems}; ${st(app).roomLock}`);

// 2. No room saved, and no room scan from the browser: the way to Settings.
app = await freshApp();
setState(app, 'spaceSetupHidden', true);
await enterXR();
s = await waitFor(app, (v) => v.roomSetup === 'none', 6);
check('no saved room: says so after the first seconds', s.roomSetup === 'none', s.roomSetup);
check('without the room scan, no Scan room button', !s.roomScanAvailable && !targets().some((t) => t.name === 'start-scan'));
check('and the card points to Space Setup in Settings', /No room saved/.test(cardText()), cardText());

// 3. With the room scan (emulated): Scan room, once; the room shows when it comes back.
setState(app, 'roomCaptureEmulated', true);
await sleep(600);
check('Scan room is offered when the session can open the room scan', targets().some((t) => t.name === 'start-scan'));
await clickUi('start-scan');
s = st(app);
check('Scan room opens the scan and waits', s.roomSetup === 'scanning' && /Scan your room/.test(s.message), `${s.roomSetup}; ${s.message}`);
s = await waitFor(app, (v) => v.roomSetup === 'found', 8);
// The card draws its buttons a moment after the state changes.
for (let i = 0; i < 12 && !targets().some((t) => t.name === 'start-import'); i++) await sleep(250);
check('the room that comes back is found and offered', s.roomSetup === 'found' && targets().some((t) => t.name === 'start-import'), s.roomSetup);
check('the room scan only opens once a session', !s.roomScanAvailable);
setState(app, 'spaceSetupHidden', true);
s = await waitFor(app, (v) => v.roomSetup === 'none', 4);
check('if the room goes again, Scan room is not offered a second time', s.roomSetup === 'none' && !targets().some((t) => t.name === 'start-scan'), s.roomSetup);
// The draw button is on both cards. Wait for its new layout before aiming.
for (let i = 0; i < 20; i++) {
  const controls = targets();
  if (!controls.some(t => t.name === 'start-import') && controls.some(t => t.name === 'start-draw') &&
      /No room saved/.test(cardText())) break;
  await sleep(150);
}
await clickUi('start-draw');
s = await waitFor(app, v => v.tool === 'realwall' && v.roomSetup === 'done');
check('with no room, it traces the real walls without importing', s.tool === 'realwall' && s.roomSetup === 'done' && s.walls === 0, `${s.tool}; ${s.roomSetup}; ${s.walls}`);
setState(app, 'spaceSetupHidden', false);
setState(app, 'roomCaptureEmulated', false);

const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
