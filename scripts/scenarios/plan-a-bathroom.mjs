// A bathroom from an empty plan with nothing but the buttons a person has: no state is set by hand.
import { aim, cli, enterXR, ensureSession, errorsSinceReload, freshApp, LEFT, makeChecker, objectButton, pinch, RIGHT, sleep, state, targets } from '../lib.mjs';

const { check, failed } = makeChecker();
/** Point at a control, settle on it and press, as a person does: steady even when frames are slow. */
const clickUi = async (name) => {
  let target;
  for (let i = 0; i < 12 && !target; i++) {
    target = targets().find((t) => t.name === name);
    if (!target) await sleep(250);
  }
  if (!target) throw Error(`There is no ${name} to press: ${state(app).message}`);
  await aim(target.position);
  await sleep(300);
  cli(['xr', 'set-select-value'], { device: RIGHT, value: 1 });
  try { await sleep(300); } finally { cli(['xr', 'set-select-value'], { device: RIGHT, value: 0 }); }
  await sleep(450);
};
const pickObject = async (tab, label) => {
  await clickUi(`objects-${tab}`);
  await clickUi(objectButton(label));
};
await ensureSession();
const app = await freshApp();
await enterXR();
const shot = (name) => process.env.SHOTS && console.log('SHOT', name, cli(['browser', 'screenshot']).screenshotPath, '|', state(app).message);
const shown = (id) => targets().some((t) => t.name === id);
const menu = async (up) => {
  const h = stand;
  cli(['xr', 'set-transform'], { device: LEFT, position: up ? { x: h.x - 0.1, y: 1.3, z: h.z - 0.45 } : { x: h.x - 0.35, y: 0.8, z: h.z - 0.1 } });
  await sleep(450);
};
let stand = { x: 0, z: 0 };
const go = async (x, z, look) => {
  stand = { x, z };
  cli(['xr', 'set-transform'], { device: 'headset', position: { x, y: 1.6, z } });
  cli(['xr', 'look-at'], { device: 'headset', target: look });
  cli(['xr', 'set-transform'], { device: 'controller-right', position: { x: x + 0.2, y: 1.25, z: z - 0.25 } });
  await menu(false);
};
const add = async (...presses) => {
  await menu(true);
  await clickUi('group-add');
  for (const p of presses) await (typeof p === 'string' ? clickUi(p) : pickObject(...p));
  await menu(false);
};
const done = async () => {
  await menu(true);
  await clickUi('tool-done');
  await menu(false);
};
const inspector = cli(['ecs', 'find'], { namePattern: '^Inspector$' }).result.entities[0].entityIndex;
const text = (id) => cli(['ui', 'inspect'], { entityIndex: inspector, selector: `#${id}` }).result.elements[0]?.text ?? '';

shot('start');
if (shown('welcome-room')) await clickUi('welcome-room');
await sleep(500);
shot('after first card');
// 1. Four walls, then the room they made.
await go(0, 0, { x: 0, y: 0.6, z: -2 });
await add('tool-walls');
shot('wall tool');
for (const p of [{ x: -1.4, z: -0.8 }, { x: 1.4, z: -0.8 }, { x: 1.4, z: -3.1 }, { x: -1.4, z: -3.1 }, { x: -1.4, z: -0.8 }]) await pinch({ ...p, y: 0 });
check('four walls', state(app).walls === 4, `${state(app).walls}: ${state(app).message}`);
shot('walls');
check('closing the walls makes the room', /closed: \d+ sq ft/.test(state(app).message), state(app).message);
await done();
await sleep(300);
shot('room');
check('Done opens the room to name and finish', state(app).selectedKind === 'room', state(app).message);
await clickUi('rn-2');
shot('named');
await clickUi('room-floor-open');
// The panel is within reach here: a fingertip next to an empty row once stopped every press on it.
await clickUi('fin-tab-1');
await clickUi('fin-0');
await sleep(800);
shot('floor');
await clickUi('room-ceiling-open');
shot('ceiling');
await clickUi('rc-drywall');
await clickUi('ceil-measure');
await pinch({ x: 0.3, y: 2.6, z: -1.6 });
await sleep(500);
check('measuring the ceiling comes back to the room with it in place', state(app).selectedKind === 'room' && shown('rc-drywall') && /measured/i.test(state(app).message), state(app).message);
shot('drywall ceiling');
check('name, floor and ceiling are set', text('room-name-value') === 'Bathroom' && !/none/i.test(text('room-floor-value')) && /drywall/i.test(text('room-ceiling-value')), `${text('room-name-value')}, ${text('room-floor-value')}, ${text('room-ceiling-value')}`);
await clickUi('insp-close');
// 2. A door in the near wall, a window in the far one.
await add('tool-doors', 'door-30');
await pinch({ x: 0.7, y: 1.1, z: -0.8 });
shot('door');
check('door added, with its panel open', /door added/i.test(state(app).message) && state(app).selectedKind === 'door', state(app).message);
await clickUi('door-look-glass');
shot('glass door');
await clickUi('insp-close');
await go(0, -1.1, { x: 0, y: 1.3, z: -3.1 });
await add('tool-windows', 'window-hopper');
await pinch({ x: -0.1, y: 1.6, z: -3.1 });
shot('window');
check('window added, with its panel open', /window added/i.test(state(app).message) && state(app).selectedKind === 'door', state(app).message);
await clickUi('insp-close');
// 3. The fixtures, each from the picker to its spot.
const place = async (tab, name, at) => {
  await add('tool-objects', [tab, name]);
  await pinch(at);
  await sleep(300);
  shot(name);
  check(`${name} is placed and selected`, state(app).selectedKind === 'fixture' && text('insp-title') === name, `${text('insp-title')}: ${state(app).message}`);
};
await place('bath', 'Shower', { x: -0.8, y: 0, z: -2.6 });
await place('bath', 'Toilet', { x: 0.1, y: 0, z: -2.7 });
await place('bath', 'Vanity', { x: 0.8, y: 0, z: -2.8 });
await clickUi('item-finish-open');
await clickUi('fin-part-1');
await clickUi('fin-tab-1');
await clickUi('fin-2');
shot('vanity finish');
await clickUi('insp-close');
await place('bath', 'Mirror', { x: 0.8, y: 1.5, z: -3.1 });
await clickUi('insp-close');
// 4. Paint the walls and look at it solid.
await pinch({ x: 1.4, y: 1.4, z: -2 });
await sleep(300);
shot('wall panel');
check('a wall can be picked for paint', state(app).selectedKind === 'wall', state(app).selectedKind);
await clickUi('wall-finish-open');
await clickUi('fin-6');
await clickUi('fin-all');
shot('painted');
await clickUi('insp-close');
await add('tool-objects', ['electrical', 'Light']);
await pinch({ x: 0, y: 2.6, z: -2 });
shot('light');
await menu(true);
await clickUi('group-view');
await clickUi('display-solid');
await clickUi('group-view');
await menu(false);
await sleep(600);
shot('finished');
await go(0.5, -0.95, { x: -0.1, y: 1.0, z: -3.1 });
await sleep(500);
shot('finished 2');
check('nothing went wrong on the way', errorsSinceReload().length === 0, errorsSinceReload().join('; '));
process.exit(failed() ? 1 : 0);
