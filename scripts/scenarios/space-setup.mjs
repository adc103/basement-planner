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
const cardText = () => {
  const panel = cli(['ecs', 'find'], { namePattern: '^welcome-panel$|Welcome' }).result.entities[0];
  const ui = cli(['ui', 'inspect'], { entityIndex: panel.entityIndex, selector: '#welcome-heading' }).result;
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
check('and offers Use this room', targets().some((t) => t.name === 'start-import'));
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
check('the pictures Space Setup recognised hang on the real walls', s.wallItems === 3, `${s.wallItems}`);
await sleep(300);
console.log('imported room screenshot', cli(['browser', 'screenshot']).screenshotPath);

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
check('the room that comes back is found and offered', s.roomSetup === 'found' && targets().some((t) => t.name === 'start-import'), s.roomSetup);
check('the room scan only opens once a session', !s.roomScanAvailable);
setState(app, 'spaceSetupHidden', true);
s = await waitFor(app, (v) => v.roomSetup === 'none', 4);
check('if the room goes again, Scan room is not offered a second time', s.roomSetup === 'none' && !targets().some((t) => t.name === 'start-scan'), s.roomSetup);
setState(app, 'spaceSetupHidden', false);
setState(app, 'roomCaptureEmulated', false);

const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
