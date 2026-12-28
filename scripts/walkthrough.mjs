// A plan made the way a person makes one: every step is a button or a pinch, no state is set by hand.
import { aim, cli, enterXR, ensureSession, errorsSinceReload, freshApp, LEFT, makeChecker, objectButton, pinch, RIGHT, sleep, state, targets } from './lib.mjs';

/** SHOTS=1 prints a picture and the message at each step. `before` runs with the page open, before the headset goes on. */
export async function walkthrough({ before } = {}) {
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
  await before?.();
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

  const place = async (tab, name, at) => {
    await add('tool-objects', [tab, name]);
    await pinch(at);
    await sleep(300);
    shot(name);
    check(`${name} is placed and selected`, state(app).selectedKind === 'fixture' && text('insp-title') === name, `${text('insp-title')}: ${state(app).message}`);
  };
  const st = () => state(app);
  /** Four walls corner to corner, then Done, which opens the room they made. */
  const walls = async (x0, x1, z0, z1) => {
    await add('tool-walls');
    for (const [x, z] of [[x0, z0], [x1, z0], [x1, z1], [x0, z1], [x0, z0]]) await pinch({ x, y: 0, z });
    check('closing the walls makes the room', st().walls === 4 && /closed: \d+ sq ft/.test(st().message), `${st().walls}: ${st().message}`);
    shot('walls');
    await done();
    await sleep(300);
    check('Done opens the room to name and finish', st().selectedKind === 'room', st().message);
  };
  /** The ceiling type, measured from the room's own panel. */
  const ceiling = async (type, at) => {
    await clickUi('room-ceiling-open');
    await clickUi(`rc-${type}`);
    await clickUi('ceil-measure');
    await pinch(at);
    await sleep(500);
    check('measuring the ceiling comes back to the room with it in place', st().selectedKind === 'room' && shown(`rc-${type}`) && /measured/i.test(st().message), st().message);
  };
  const solid = async () => {
    await menu(true);
    await clickUi('group-view');
    await clickUi('display-solid');
    await clickUi('group-view');
    await menu(false);
    await sleep(600);
  };
  const finish = () => {
    check('nothing went wrong on the way', errorsSinceReload().length === 0, errorsSinceReload().join('; '));
    process.exit(failed() ? 1 : 0);
  };
  if (shown('welcome-room')) await clickUi('welcome-room');
  await sleep(500);
  return { app, check, st, shot, shown, clickUi, menu, go, add, done, text, place, walls, ceiling, solid, finish };
}
