// Moving a pin by its face. Hold a pin (no tool on) and move: its back stays
// on the wall face while you slide it along, resists at the corner, then
// goes onto the side wall; pulled well away it comes off, and its bottom
// sets on the floor. The hand is moved so the held point goes exactly where
// asked (the pin is held on the end of the ray).
import { aim, cli, clickUi, enterXR, ensureSession, errorsSinceReload, freshApp, makeChecker, pickObject, pinch, setState, sleep, state, LEFT, RIGHT } from '../lib.mjs';

const { check, failed } = makeChecker();
await ensureSession();
const app = await freshApp();
await enterXR();
for (let i = 0; i < 24 && state(app).roomSetup !== 'found'; i++) await sleep(250);
await clickUi('start-import');
for (let i = 0; i < 16 && state(app).walls < 4; i++) await sleep(250);
check('room imported', state(app).walls === 4);

// The stock IWER room's plane poses use the opposite sign to Quest.
// Raw back/right planes are at z=-3.4 and x=2.5; with the production
// Quest convention, the room-side rendered faces are 8 inches inward.
// Keep this fixture's exact face and corner resistance assertions.
const IN = 0.0254;
const backFace = -3.4 + 8 * IN;
const rightFace = 2.5 - 8 * IN;
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.1, y: 1.3, z: -0.45 } });
await sleep(350);
await clickUi('group-add');
await clickUi('tool-objects');
await pickObject('electrical', 'Outlet');
check('Objects > Outlet starts point placement', state(app).tool === 'place' && state(app).objectPreset === 'outlet');
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.3, y: 0.9, z: -0.15 } });
await sleep(350);
await pinch({ x: -1.0, y: 1.0, z: -3.4 });
const pins = () => state(app).pinsInfo.split('|').filter(Boolean).map((s) => {
  const [xyz, on] = s.split('@');
  const [x, y, z] = xyz.split(',').map(Number);
  return { x, y, z, on };
});
let p = pins()[0];
check('an outlet on the back wall at 12 in', !!p && p.on !== 'floor' && p.z === 12, state(app).pinsInfo);
const back = p.on;
const beforeRepeat = state(app).pinsInfo;
await pinch({x:p.x*IN,y:p.z*IN,z:p.y*IN});
check('pinching an existing pin in placement mode leaves it unchanged', state(app).pinsInfo === beforeRepeat, state(app).pinsInfo);
setState(app, 'tool', 'select');
await sleep(300);

// Hold it: aim at it from a fixed spot, then move the hand so the held point lands on each target.
const C0 = { x: 0.2, y: 1.2, z: -0.1 };
cli(['xr', 'set-transform'], { device: 'headset', position: { x: 0, y: 1.6, z: 0.3 } });
cli(['xr', 'set-transform'], { device: RIGHT, position: C0 });
const pinW = { x: p.x * IN, y: p.z * IN, z: p.y * IN };
// Pinch selects the pin; its move orb (on the pin) moves it.
await pinch(pinW);
check('pinching the pin selects it', state(app).selectedKind === 'fixture', state(app).selectedKind);
await aim(pinW);
await sleep(500);
const u = (() => {
  const v = { x: pinW.x - C0.x, y: pinW.y - C0.y, z: pinW.z - C0.z };
  const L = Math.hypot(v.x, v.y, v.z);
  return { x: v.x / L, y: v.y / L, z: v.z / L, L };
})();
const holdAt = async (q) => {
  cli(['xr', 'set-transform'], { device: RIGHT, position: { x: q.x - u.x * u.L, y: q.y - u.y * u.L, z: q.z - u.z * u.L } });
  cli(['xr', 'look-at'], { device: RIGHT, target: q });
  await sleep(250);
};
cli(['xr', 'set-select-value'], { device: RIGHT, value: 1 });
await sleep(400);
// Slide along the wall, a little off its face (the hand is never exact).
for (const x of [-0.6, -0.2, 0.3]) await holdAt({ x, y: 1.2, z: backFace + 0.08 });
await sleep(400);
p = pins()[0];
check('sliding along: it stays on the wall face', p.on === back && Math.abs(p.y * IN - backFace) < 0.01, JSON.stringify(p));
check('and follows along and up', Math.abs(p.x * IN - 0.3) < 0.03 && Math.abs(p.z * IN - 1.2) < 0.03, JSON.stringify(p));
// Into the corner, a little past it: it holds at the corner.
await holdAt({ x: rightFace + 0.05, y: 1.2, z: backFace + 0.08 });
p = pins()[0];
check('at the corner it holds on the back wall (no flicking)', p.on === back && Math.abs(p.x * IN - rightFace) < 0.01, JSON.stringify(p));
// Round the corner onto the side wall.
await holdAt({ x: rightFace - 0.06, y: 1.2, z: -2.9 });
await sleep(300);
p = pins()[0];
check('round the corner it goes onto the side wall', p.on !== back && p.on !== 'floor' && Math.abs(p.x * IN - rightFace) < 0.01, JSON.stringify(p));
// Pulled well away into the room: it comes off.
await holdAt({ x: 1.6, y: 1.4, z: -2.0 });
await sleep(300);
check('pulled well away it comes off the wall', /free/.test(state(app).message), state(app).message);
// Down to the floor: its bottom sets on it.
await holdAt({ x: 1.4, y: 0.03, z: -2.0 });
await sleep(400);
p = pins()[0];
check('lowered to the floor it sits on the floor', p.on === 'floor' && p.z === 0, JSON.stringify(p));
cli(['xr', 'set-select-value'], { device: RIGHT, value: 0 });
await sleep(300);
check('one move', /^Moved\. On the floor/.test(state(app).message), state(app).message);

cli(['xr', 'set-transform'], { device: RIGHT, position: C0 });
await pinch({ x: p.x * IN, y: p.z * IN, z: p.y * IN });
check('a neutral pinch selects the point pin', state(app).selectedKind === 'fixture', state(app).selectedKind);
const panel = cli(['ecs', 'find'], { namePattern: '^inspector$' }).result.entities[0];
const visible = (id) => cli(['ui', 'inspect'], { entityIndex: panel.entityIndex, selector: `#${id}` }).result.elements[0]?.state.displayed === true;
check('point inspector keeps elevation and phase and hides volume controls',
  ['pin-type', 'fixture-kind', 'fixture-z-more'].every(visible)
    && ['fixture-width-more', 'fixture-depth-more', 'fixture-height-more'].every((id) => !visible(id)));

const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
