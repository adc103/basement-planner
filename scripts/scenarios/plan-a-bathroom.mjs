// A bathroom from an empty plan with nothing but the buttons a person has.
import { pinch, sleep } from '../lib.mjs';
import { walkthrough } from '../walkthrough.mjs';

const { check, st, shot, clickUi, go, add, text, place, walls, ceiling, solid, finish } = await walkthrough();
// 1. Four walls, then the room they made.
await go(0, 0, { x: 0, y: 0.6, z: -2 });
await walls(-1.4, 1.4, -0.8, -3.1);
await clickUi('rn-2');
await clickUi('room-floor-open');
// The panel is within reach here: a fingertip next to an empty row once stopped every press on it.
await clickUi('fin-tab-1');
await clickUi('fin-0');
await sleep(800);
shot('floor');
await ceiling('drywall', { x: 0.3, y: 2.6, z: -1.6 });
shot('drywall ceiling');
check('name, floor and ceiling are set', text('room-name-value') === 'Bathroom' && !/none/i.test(text('room-floor-value')) && /drywall/i.test(text('room-ceiling-value')), `${text('room-name-value')}, ${text('room-floor-value')}, ${text('room-ceiling-value')}`);
await clickUi('insp-close');
// 2. A door in the near wall, a window in the far one.
await add('tool-doors', 'door-30');
await pinch({ x: 0.7, y: 1.1, z: -0.8 });
shot('door');
check('door added, with its panel open', /door added/i.test(st().message) && st().selectedKind === 'door', st().message);
await clickUi('door-look-glass');
shot('glass door');
await clickUi('insp-close');
await go(0, -1.1, { x: 0, y: 1.3, z: -3.1 });
await add('tool-windows', 'window-hopper');
await pinch({ x: -0.1, y: 1.6, z: -3.1 });
shot('window');
check('window added, with its panel open', /window added/i.test(st().message) && st().selectedKind === 'door', st().message);
await clickUi('insp-close');
// 3. The fixtures, each from the picker to its spot.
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
check('a wall can be picked for paint', st().selectedKind === 'wall', st().selectedKind);
await clickUi('wall-finish-open');
await clickUi('fin-6');
await clickUi('fin-all');
shot('painted');
await clickUi('insp-close');
await add('tool-objects', ['electrical', 'Light']);
await pinch({ x: 0, y: 2.6, z: -2 });
shot('light');
await solid();
shot('finished');
await go(0.5, -0.95, { x: -0.1, y: 1.0, z: -3.1 });
await sleep(500);
shot('finished 2');
finish();
