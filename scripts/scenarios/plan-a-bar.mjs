// A basement bar with nothing but the buttons a person has: a run of cabinets, an island and its stools.
import { pinch, sleep } from '../lib.mjs';
import { walkthrough } from '../walkthrough.mjs';

const { check, st, shot, shown, clickUi, menu, go, add, text, place, walls, ceiling, solid, finish } = await walkthrough();
await go(0, 0, { x: 0, y: 0.6, z: -2 });
await walls(-2.1, 2.1, -0.5, -3.2);
shot('room');
await clickUi('rn-8');
await clickUi('room-floor-open');
await clickUi('fin-1');
await ceiling('drywall', { x: 0.3, y: 2.6, z: -1.6 });
await clickUi('insp-close');
await go(0, -0.75, { x: 0, y: 0.9, z: -3.2 });
// A run along the back wall, each put down near the last.
await place('kitchen', 'Fridge', { x: -1.6, y: 0, z: -2.75 });
await place('kitchen', 'Cabinet', { x: -0.65, y: 0, z: -2.8 });
await clickUi('item-finish-open');
shot('cabinet finish');
await clickUi('fin-tab-0');
await clickUi('fin-8');
shot('navy cabinet');
await place('kitchen', 'Sink', { x: 0.3, y: 0, z: -2.8 });
await place('kitchen', 'Cabinet', { x: 1.25, y: 0, z: -2.8 });
check('it matches the one already finished', /finished to match/.test(st().message), st().message);
await clickUi('insp-close');
await place('kitchen', 'Wall cabinet', { x: -0.65, y: 1.75, z: -3.2 });
await place('kitchen', 'Wall cabinet', { x: 1.25, y: 1.75, z: -3.2 });
await clickUi('insp-close');
await place('kitchen', 'Island', { x: 0.2, y: 0, z: -1.7 });
await place('kitchen', 'Bar stool', { x: -0.3, y: 0, z: -1.15 });
await clickUi('insp-duplicate');
shot('second stool');
await clickUi('insp-close');
await solid();
await go(0.9, -0.65, { x: -0.3, y: 0.8, z: -2.4 });
await sleep(500);
shot('finished');
finish();
