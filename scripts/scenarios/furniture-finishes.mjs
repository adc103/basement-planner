// Finish furniture by hand: one part at a time, how shiny, and every cabinet at once.
import { cli, clickUi, enterXR, ensureSession, errorsSinceReload, freshApp, makeChecker, setState, sleep } from '../lib.mjs';

const { check, failed } = makeChecker();
await ensureSession();
const app = await freshApp();
await enterXR();
setState(app, 'roomSetup', 'done');
cli(['browser', 'run', 'scripts/seed-furniture.mjs']);
cli(['xr', 'set-transform'], { device: 'headset', position: { x: 0, y: 1.6, z: 0.2 } });
cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 0.7, z: -2.6 } });
setState(app, 'tool', 'select');

const panel = cli(['ecs', 'find'], { namePattern: '^Inspector$' }).result.entities[0].entityIndex;
const el = (id) => cli(['ui', 'inspect'], { entityIndex: panel, selector: `#${id}` }).result.elements[0];
const text = (id) => el(id)?.text ?? '';
const shown = (id) => el(id)?.state.displayed === true;
const finishes = (id) => cli(['browser', 'run', 'scripts/seed-furniture.mjs']).result[id];
const select = async (id) => {
  setState(app, 'selectedId', id);
  setState(app, 'selectedKind', 'fixture');
  await sleep(500);
};

await select('isle');
check('a new item says its finish is as it came', text('item-finish-value') === 'As it came', text('item-finish-value'));
await clickUi('item-finish-open');
check('an island offers its top, cabinet and handles', ['Top', 'Cabinet', 'Handles'].every((t, i) => text(`fin-part-${i}-label`) === t) && !shown('fin-part-3'));
check('there is no shine to choose before a finish', !shown('fin-shine-polished'));
await clickUi('fin-tab-2');
await clickUi('fin-5');
check('the top takes a stone', /Black granite/.test(text('item-finish-value')), text('item-finish-value'));
await clickUi('fin-shine-polished');
check('and can be polished', finishes('isle')?.top === 'look-black-granite-polished', JSON.stringify(finishes('isle')));
await clickUi('fin-part-1');
await clickUi('fin-tab-1');
await clickUi('fin-2');
check('the cabinet and its doors change together, and the top stays', finishes('isle')?.body === 'look-wood-walnut' && finishes('isle')?.fronts === 'look-wood-walnut'
  && finishes('isle')?.top === 'look-black-granite-polished', JSON.stringify(finishes('isle')));
check('a second cabinet has not changed yet', !finishes('cab'));
await clickUi('fin-all');
check('one press finishes every cabinet, and only those', finishes('cab')?.body === 'look-wood-walnut' && !finishes('cab')?.top && !finishes('sofa'), JSON.stringify(finishes('cab')));
await clickUi('fin-clear');
check('Remove puts one part back', !finishes('isle')?.body && !!finishes('isle')?.top && !!finishes('cab')?.body, JSON.stringify(finishes('isle')));

await select('sofa');
await clickUi('item-finish-open');
check('a couch opens on fabrics', text('fin-tab-0-label') === 'Fabric' && text('fin-0-label') === 'Linen', text('fin-tab-0-label'));
await clickUi('fin-3');
check('fabric goes on the body alone', finishes('sofa')?.body === 'look-navy-cloth' && !finishes('sofa')?.cushions, JSON.stringify(finishes('sofa')));
check('and it does not offer to match the cabinets', !shown('fin-all'));

const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
