// Ceilings from what's really there: measure the joists, point out a duct,
// then try each finish in a room and read the headroom. Saves screenshots.
import { cli, clickUi, enterXR, ensureSession, errorsSinceReload, freshApp, makeChecker, pinch, setState, sleep, state } from '../lib.mjs';
import { LEFT, RIGHT } from '../lib.mjs';

const { check, failed } = makeChecker();
await ensureSession();
const app = await freshApp({ depth: true });
await enterXR();
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.3, y: 0.9, z: -0.15 } });

// 1. Measure the ceiling: point up at it.
setState(app, 'tool', 'ceiling');
await pinch({ x: 0, y: 3.0, z: -1.6 });
const joists = state(app).joistHeightIn;
check('ceiling tool measures the joists', joists > 80 && joists < 130, `${joists} in; ${state(app).message}`);

// 2. A room to finish.
setState(app, 'tool', 'walls');
for (const p of [{ x: -1.5, z: -1.2 }, { x: 1.5, z: -1.2 }, { x: 1.5, z: -3.6 }, { x: -1.5, z: -3.6 }, { x: -1.5, z: -1.2 }]) await pinch({ ...p, y: 0 });
check('room drawn', state(app).walls === 4);

// 3. A duct: two points on the "underside" (the emulated room has none; the ceiling stands in).
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.1, y: 1.3, z: -0.45 } });
await sleep(350);
await clickUi('group-add');
await clickUi('tool-objects');
await clickUi('objects-structure');
await clickUi('pick-soffit');
check('Objects > Structure > Soffit starts the two-point tool', state(app).tool === 'place' && state(app).objectPreset === 'soffit');
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.3, y: 0.9, z: -0.15 } });
await sleep(350);
await pinch({ x: -0.8, y: 3.0, z: -2.4 });
await pinch({ x: 0.8, y: 3.0, z: -2.4 });
check('soffit added from two points', state(app).soffits === 1, state(app).message);

// 4. Step into the room, select it from below and lower it 3 in.
setState(app, 'tool', 'select');
cli(['xr', 'set-transform'], { device: RIGHT, position: { x: 0.1, y: 1.2, z: -1.9 } });
await sleep(300);
// The duct points landed where the first rays met the ceiling (~2.0 m out, joist height up).
await pinch({ x: 0, y: joists * 0.0254, z: -2.02 });
check('pinching the soffit selects it', state(app).selectedKind === 'fixture', state(app).selectedKind);
// Back beside your head to use the panel.
cli(['xr', 'set-transform'], { device: RIGHT, position: { x: 0.2, y: 1.2, z: -0.1 } });
await sleep(300);
for (let i = 0; i < 3; i++) await clickUi('soffit-elev-less');
const panel = cli(['ecs', 'find'], { namePattern: '^inspector$' }).result.entities[0].entityIndex;
const textOf = (sel) => {
  const r = cli(['ui', 'inspect'], { entityIndex: panel, selector: sel }).result;
  return r.elements?.[0]?.text ?? '';
};
const underside = Math.floor(joists) - 4;
await clickUi('soffit-elev-val');
for(const key of String(underside)) await clickUi('k'+key);
await clickUi('kok');
check('soffit underside accepts precise keypad clearance', textOf('#soffit-elev-value') === (underside >= 12 ? Math.floor(underside/12)+"' "+(underside%12)+'"' : underside+'"'));
console.log('soffit:', textOf('#insp-info'));
await clickUi('insp-close');

// 5. Name the room, then try each ceiling.
setState(app, 'tool', 'rooms');
await pinch({ x: 0.2, y: 0, z: -3.0 });
check('room selected', state(app).selectedKind === 'room');
await clickUi('room-ceiling-open');
await clickUi('rc-drywall');
const dry = textOf('#ceil-info');
check('drywall: finished height and the soffit under it', /^Drywall at .* under the soffit/.test(dry), dry);
setState(app, 'display', 'solid');
await clickUi('fin-tab-1');
await clickUi('fin-0');
check('drywall takes a finish from the same choices as walls', /White shiplap/i.test(textOf('#room-ceiling-value')), textOf('#room-ceiling-value'));
check('the finish is drawn on the ceiling', cli(['ecs', 'find'], { namePattern: '^CustomCeilingMaterial:' }).result.total === 1);
await sleep(300);
console.log('drywall screenshot', cli(['browser', 'screenshot']).screenshotPath);
await clickUi('rc-drop');
const drop = textOf('#ceil-info');
check('drop ceiling clears the duct and hides it', /^Drop ceiling at .*ducts hidden/.test(drop), drop);
check('boards come off when it becomes a drop ceiling', !/shiplap/i.test(textOf('#room-ceiling-value')), textOf('#room-ceiling-value'));
await clickUi('fin-2');
check('drop ceilings have panels to pick', /Black panels/i.test(textOf('#room-ceiling-value')), textOf('#room-ceiling-value'));
await sleep(300);
console.log('drop screenshot', cli(['browser', 'screenshot']).screenshotPath);
await clickUi('rc-lower');
check('drop ceiling height adjusts by an inch', textOf('#ceil-info') !== drop, textOf('#ceil-info'));
await clickUi('ceiling-height-val');
await clickUi('k6');
await clickUi('k0');
await clickUi('kok');
const minimum = textOf('#ceiling-height-value');
check('ceiling keypad accepts the 60-inch floor', /5'\s*0"/.test(minimum), minimum);
await clickUi('rc-lower');
check('Lower cannot move the ceiling below 60 inches', textOf('#ceiling-height-value') === minimum, textOf('#ceiling-height-value'));
if (process.env.SHOTS) {
  const pos = cli(['ecs', 'query'], { entityIndex: panel }).result.components.find((c) => c.componentId === 'Transform').values.position;
  cli(['xr', 'look-at'], { device: 'headset', target: { x: pos[0], y: pos[1], z: pos[2] } });
  await sleep(400);
  console.log('panel screenshot', cli(['browser', 'screenshot']).screenshotPath);
  cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.6, z: -2 } });
}
await clickUi('rc-open');
// Paint preview of the real joists (needs depth sensing).
await clickUi('fin-5');
const depth = cli(['xr', 'status']).result;
cli(['xr', 'set-transform'], { device: 'headset', position: { x: 0, y: 1.6, z: -1.6 } });
cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 2.8, z: -3.4 } });
await sleep(600);
console.log('paint screenshot', cli(['browser', 'screenshot']).screenshotPath, JSON.stringify(depth).slice(0, 300));
const painted = cli(['ecs', 'find'], { namePattern: '^Paint:' }).result.total;
check('paint preview sheet is in place and depth-occluded', painted === 1, `${painted}`);
cli(['xr', 'set-transform'], { device: 'headset', position: { x: 0, y: 1.6, z: 0 } });
cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.6, z: -2 } });
check('open: the real joists, lowest point the duct', /^Open joists at .* under the duct/.test(textOf('#ceil-info')), textOf('#ceil-info'));
await clickUi('room-name-open');
await clickUi('rn-custom');
await clickUi('key-clear');
for (const letter of ['d','e','n']) await clickUi('key-'+letter);
await clickUi('key-send');
check('the shared keyboard saves a custom room name in the Inspector', /^den$/i.test(textOf('#insp-title')), textOf('#insp-title'));
setState(app, 'display', 'ghost');
const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
