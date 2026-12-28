// A new user's first room: draw a rectangle (lengths land on whole feet),
// type a new length (the room stays square), name it and pick a floor with
// one tap each, then cycle the wall display. Saves screenshots.
import { aim, aimPanelControl, cli, clickUi, enterXR, ensureSession, errorsSinceReload, freshApp, makeChecker, pinch, setState, sleep, state, targets } from '../lib.mjs';
import { LEFT, RIGHT } from '../lib.mjs';

const { check, failed } = makeChecker();
await ensureSession();
const app = await freshApp();
await enterXR();
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.3, y: 0.9, z: -0.15 } });
setState(app, 'tool', 'walls');
// Aim a little off round numbers, as a person pointing across a room would.
const C = [{ x: -1.5, y: 0, z: -1.2 }, { x: 1.5, y: 0, z: -1.2 }, { x: 1.5, y: 0, z: -3.6 }, { x: -1.5, y: 0, z: -3.6 }];
await pinch(C[0]);
await pinch(C[1]);
check('first wall lands on a whole foot', /^10' 0" wall added/.test(state(app).message), state(app).message);
await pinch(C[2]);
check('second wall lands on a whole foot', /^8' 0" wall added/.test(state(app).message), state(app).message);
await pinch(C[3]);
await pinch(C[0]);
check('loop closes into four walls', state(app).walls === 4, `walls=${state(app).walls}`);
check('and into a room, with its size', /Room 1 closed: \d+ sq ft/.test(state(app).message), state(app).message);

// Type 12 ft for the front wall: the side wall slides, the room stays square.
setState(app, 'tool', 'select');
await pinch({ x: 0.7, y: 1.3, z: -1.2 });
await clickUi('wall-length');
for (const k of ['k1', 'k2', 'kft', 'kok']) await clickUi(k);
const front = state(app).selectionInfo.split(',').map(Number);
check('front wall is now 12 ft', Math.abs(front[2] - front[0]) === 144 || Math.abs(front[3] - front[1]) === 144, state(app).selectionInfo);
await clickUi('insp-close');
const sideX = front[2] * 0.0254;
// Step round to the side so the front wall isn't in the way.
cli(['xr', 'set-transform'], { device: RIGHT, position: { x: sideX + 1.2, y: 1.2, z: -2.4 } });
await sleep(300);
await pinch({ x: sideX, y: 1.3, z: -2.4 });
cli(['xr', 'set-transform'], { device: RIGHT, position: { x: 0.2, y: 1.2, z: -0.1 } });
const side = state(app).selectionInfo.split(',').map(Number);
check('side wall slid and stayed square', side[0] === side[2] && side[0] === front[2], state(app).selectionInfo);
await clickUi('insp-close');

// Name the room and pick its floor, one tap each.
const floorState = () => cli(['browser','run','scripts/check-spatial-polish.mjs']).result;
setState(app, 'tool', 'rooms');
await aim({ x: 0.2, y: 0, z: -2.4 });
await sleep(400);
const hover = floorState();
check('aiming outlines four inside edges and shows area without selecting', hover.roomOutline?.visible &&
  hover.roomOutline.vertices === 8 && state(app).dimensionHudCount > 0 && state(app).selectedKind !== 'room', JSON.stringify(hover.roomOutline));
await aim({ x: 0, y: 0, z: -0.55 });
await sleep(400);
check('open floor has no room outline', !floorState().roomOutline?.visible);
await pinch({ x: 0.2, y: 0, z: -2.4 });
check('room selected', state(app).selectedKind === 'room');
check('neutral initial name', floorState().roomNames.join() === 'Room 1');
await clickUi('rn-1');
check('picking a name closes the name choices', !targets().some((t) => t.name === 'rn-1'));
await clickUi('room-floor-open');

const panel = cli(['ecs', 'find'], { namePattern: '^inspector$' }).result.entities[0].entityIndex;
const textOf = (sel) => cli(['ui', 'inspect'], { entityIndex: panel, selector: sel }).result.elements?.[0]?.text ?? '';
const original = floorState();
await clickUi('fin-tab-1');
await aimPanelControl('fin-4');
await sleep(350);
const sample = floorState();
check('the preview names the finish and keeps the selected outline', sample.roomOutline?.visible &&
  /Trying Slate/.test(textOf('#fin-hint')), textOf('#fin-hint'));
check('pointing previews the tile mesh without editing the saved room',
  state(app).floorPreviewFinish === 'look-slate' && sample.floorVisible && sample.floorMaterial === 0 &&
  sample.savedRoomFloor === original.savedRoomFloor, JSON.stringify([state(app).floorPreviewFinish, sample.floorMaterial]));
await aimPanelControl('insp-close');
await sleep(300);
const restored = floorState();
check('the preview heading clears when leaving the swatch', !/Trying/.test(textOf('#fin-hint')));
check('leaving the swatch restores the original floor', !state(app).floorPreviewRoom &&
  restored.floorMaterial === original.floorMaterial && restored.savedRoomFloor === original.savedRoomFloor);
await clickUi('fin-tab-0');
await clickUi('fin-3');
check('tap commits walnut and ends the temporary sample', floorState().savedRoomFloor === 'lvp' && !state(app).floorPreviewRoom);
check('one tap names it Bedroom', textOf('#insp-title') === 'Bedroom', textOf('#insp-title'));
check('and the panel names it', /Walnut/.test(textOf('#room-floor-value')), textOf('#room-floor-value'));
await clickUi('insp-close');

await pinch({ x: 0.2, y: 0, z: -2.4 });
const reopened = floorState();
check('selecting the same room reopens its saved floor without a second record',
  state(app).selectedKind === 'room' && reopened.roomNames.join() === 'Bedroom' && reopened.savedRoomFloor === 'lvp');
await clickUi('insp-close');
setState(app, 'tool', 'select');
await sleep(350);
check('leaving Rooms clears the perimeter', !floorState().roomOutline?.visible);

// Display cycles see-through -> cutaway -> solid.
setState(app, 'display', 'cutaway');
await sleep(400);
console.log('cutaway screenshot', cli(['browser', 'screenshot']).screenshotPath);
setState(app, 'display', 'ghost');
await sleep(400);
console.log('see-through screenshot', cli(['browser', 'screenshot']).screenshotPath);
const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
