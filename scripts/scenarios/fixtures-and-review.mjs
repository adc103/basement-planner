// Manual fixture parity and proposal review through the actual Quest UI.
import { LEFT, RIGHT, aim, cli, clickUi, enterXR, ensureSession, errorsSinceReload, freshApp, hands, makeChecker, moveOrb, pinch, setState, sleep, state } from '../lib.mjs';
const { check, failed } = makeChecker();
await ensureSession();
const app = await freshApp();
setState(app, 'demoRequested', true);
await sleep(500);
await enterXR();
setState(app, 'roomSetup', 'done');
cli(['xr', 'set-transform'], { device: 'headset', position: { x: 0, y: 1.6, z: 0 } });
cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.5, z: -2 } });

const planEntity = cli(['ecs','find'],{namePattern:'^PlanSpace$'}).result.entities[0];
check('ready plan is anchored once, by the room lock (no second SDK XRAnchor)', !cli(['ecs','query'],{entityIndex:planEntity.entityIndex}).result.components.some(c=>c.componentId==='XRAnchor'));
const spatial = () => cli(['browser', 'run', 'scripts/check-spatial-polish.mjs']).result;
const inspector = () => cli(['ecs', 'find'], { namePattern: '^inspector$' }).result.entities[0].entityIndex;
const inspect = (selector) => cli(['ui', 'inspect'], { entityIndex: inspector(), selector }).result.elements[0];
const drag = async (from,to,verifyHUD=false) => {
  const hold=value=>hands?cli(['xr','set-select-value'],{device:RIGHT,value}):cli(['xr','set-gamepad-state'],{device:RIGHT,buttons:[{index:1,value}]});
  // Let the smoothed ray settle on the orb before pressing.
  await aim(from);await sleep(500);hold(1);
  await sleep(hands?400:120);
  if(!hands&&verifyHUD)check('Grip starts fixture drag without trigger hold',state(app).interactionPriority==='object-drag');
  await aim(to);await sleep(650);
  if(verifyHUD)check('dragging fixture shows a pooled live dimension',state(app).dimensionHudCount>0);
  hold(0);await sleep(400);
  if(verifyHUD)check('release clears fixture dimension HUD',state(app).dimensionHudCount===0);
};

const showDock = async (shown) => {
  cli(['xr', 'set-transform'], { device: LEFT, position: shown
    ? { x: -0.1, y: 1.3, z: -0.45 } : { x: -0.3, y: 0.9, z: -0.15 } });
  await sleep(350);
};
const pickObject = async (group, id) => {
  await showDock(true);
  await clickUi('group-add');
  await clickUi('tool-objects');
  await clickUi(`objects-${group}`);
  await clickUi(`pick-${id}`);
  await showDock(false);
};

await pickObject('electrical', 'panel');
await pinch({ x: 0.6, y: 1.2, z: -1.02 });
check('Panel places a wall rectangle with its category and dimensions', state(app).selectedKind === 'fixture'
  && inspect('#fixture-category-label')?.text === 'Category: Panel'
  && inspect('#fixture-width-value')?.text === '1\' 4"'
  && inspect('#fixture-depth-value')?.text === '1"'
  && inspect('#fixture-height-value')?.text === '2\' 6"'
  && inspect('#fixture-z-value')?.text === '3\' 6"');
await clickUi('insp-delete');

await pickObject('furnishings', 'wall-frame');
await pinch({ x: 0.6, y: 1.2, z: -1.02 });
check('placing a wall rectangle opens the fixture inspector', state(app).selectedKind === 'fixture');
check('the category button names the wall fixture category', inspect('#fixture-category-label')?.text === 'Category: Wall Art');
await clickUi('fixture-category');
check('cycling updates the category label', inspect('#fixture-category-label')?.text === 'Category: Screen');
await clickUi('fixture-height-less');
const rect = state(app).selectionInfo.split(',').map(Number);
// Selected (just placed): its move orb slides it along the wall and up.
const rectOrb = moveOrb();
await drag(rectOrb, { x: rectOrb.x + 0.35, y: rectOrb.y + 0.2, z: rectOrb.z });
const movedRect = state(app).selectionInfo.split(',').map(Number);
check('the move orb slides a wall fixture along the wall and up', movedRect.length === 2 && Math.abs(movedRect[0] - rect[0]) > 5 && movedRect[1] - rect[1] > 3, `${rect} -> ${movedRect}`);
await clickUi('insp-delete');
check('a resized wall rectangle can be deleted in its inspector', state(app).selectedKind === 'none' && /Deleted/.test(state(app).message));

await pickObject('furnishings', 'custom-box');
await aim({ x: -0.5, y: 0, z: -0.68 });
await sleep(550);
check('aiming previews a size or snap label before placement', state(app).dimensionHudCount > 0 && state(app).selectedKind === 'none');
cli(['xr', 'set-select-value'], { device: RIGHT, value: 1 });
await sleep(250);
await aim({ x: -0.8, y: 0, z: -0.42 });
await sleep(400);
cli(['xr', 'set-select-value'], { device: RIGHT, value: 0 });
await sleep(450);
const placed = state(app).selectionInfo.split(',').map(Number);
check('release drift preserves the previewed wall snap and clears its label',
  Math.abs(placed[0] * .0254 + .5) < .04 && Math.abs(placed[1] + 25.75) < .35 &&
  state(app).dimensionHudCount === 0, JSON.stringify(placed));
check('placing a box opens the fixture inspector', state(app).selectedKind === 'fixture');
const boxId = state(app).selectedId;
const shadowEntity = () => cli(['ecs','find'],{namePattern:'^FixtureShadow:'+boxId+'$'}).result.entities[0];
const shadow = () => cli(['ecs','query'],{entityIndex:shadowEntity().entityIndex}).result.components.find(c=>c.componentId==='ContactShadow');
check('a plain floor box gets a native contact shadow', Math.abs(shadow().values.opacity-.55)<.001);
const planned = cli(['ecs','find'],{namePattern:'^PlannedWalls$'}).result.entities[0];
check('planned wall fill has soft occlusion', cli(['ecs','query'],{entityIndex:planned.entityIndex}).result.components.some(c=>c.componentId==='DepthOccludable' && c.values.mode==='MinMaxSoftOcclusion'));
const originalShadowIndex = shadowEntity().entityIndex;
check('planned furniture starts compact', inspect('#quick-rotate').state.visible &&
  inspect('#fixture-details').state.visible && !inspect('#fixture-width-val').state.visible);
const axes = ['width', 'depth', 'height'];
const sizeButtons = axes.map(axis => inspect('#quick-' + axis));
check('all three exact dimensions fit in one compact row', sizeButtons.every(button =>
  button.state.visible && !button.state.clipped &&
  Math.abs(button.layout.relativeCenter[1] - sizeButtons[0].layout.relativeCenter[1]) < 1 &&
  Math.abs(button.layout.relativeCenter[0]) + button.layout.size[0] / 2 <= 240));
const keypad = cli(['ecs','find'],{ namePattern: '^keypad
for(const key of ['k2','k5','kdecimal','k5','kok'])await clickUi(key);
const compactWidth = inspect('#quick-width-value');
check('fractional width returns to compact sizing', compactWidth.state.visible &&
  !compactWidth.state.clipped && compactWidth.text.includes('1/2'));
await clickUi('fixture-details');
check('More shows the same width with precision controls', inspect('#fixture-width-val').state.visible &&
  !inspect('#quick-width').state.visible && inspect('#fixture-width-value').text === compactWidth.text);
const plusX = () => inspect('#fixture-width-more').layout.relativeCenter[0];
const initialPlusX = plusX();
await clickUi('fixture-width-val');
for(const key of ['k2','k5','kdecimal','k5','kok'])await clickUi(key);
check('fixture width keypad accepts fractional inches',inspect('#fixture-width-value')?.text.includes('1/2'));
check('fractional inches keep the steppers aligned', Math.abs(plusX() - initialPlusX) < 1 &&
  Math.abs(inspect('#fixture-z-more').layout.relativeCenter[0] - initialPlusX) < 1);
check('resizing reuses the shadow entity and updates its width', shadowEntity().entityIndex===originalShadowIndex &&
  Math.abs(shadow().values.size[0]-25.5*.0254*1.15)<.001);

await clickUi('fixture-height-more');
const originalBox=state(app).selectedId;
const originalSize=inspect('#fixture-width-value').text;
await clickUi('insp-duplicate');
check('a new selection returns to quick actions', inspect('#quick-rotate').state.visible);
await clickUi('fixture-details');
check('Duplicate selects a new fixture with the same dimensions',state(app).selectedKind==='fixture'&&state(app).selectedId!==originalBox&&inspect('#fixture-width-value').text===originalSize);
await clickUi('insp-delete');
setState(app,'selectedId',originalBox);setState(app,'selectedKind','fixture');
await sleep(350);
const originalInfo = state(app).selectionInfo;
const box = originalInfo.split(',').map(Number);
await clickUi('insp-close');
await aim({ x: -0.55, y: 0.3, z: -0.50 });
const hover = spatial();
check('hovering a floor box shows a crisp surface dot and ribbon outline', hover.hover?.visible && hover.hover.mesh && hover.pointer?.visible);
// A body grab enters the same transaction as the move handle. No motion means no edit.
await sleep(400);
cli(['xr','set-select-value'], { device: RIGHT, value: 1 });
await sleep(550);
check('holding the body without a selected handle starts a drag', state(app).interactionPriority === 'object-drag');
cli(['xr','set-select-value'], { device: RIGHT, value: 0 });
await sleep(400);
check('stationary hold leaves the box in place', state(app).selectionInfo === originalInfo);
await clickUi('insp-close');
await pinch({ x: -0.55, y: 0.3, z: -0.50 });
check('pinching the box selects it', state(app).selectedKind === 'fixture', state(app).selectedKind);
const focus = spatial();
check('the selected box keeps its selection colour under the pointer',
  (focus.hover?.visible ? focus.hover : focus.selected)?.tint === 0xa2e9ff);
const boxOrb = moveOrb();
await drag(boxOrb, { x: boxOrb.x - 0.40, y: boxOrb.y, z: boxOrb.z - 0.20 }, true);
const movedBox = state(app).selectionInfo.split(',').map(Number);
check('dragging keeps the same native shadow entity', shadowEntity().entityIndex===originalShadowIndex);
check('holding a box moves it on the floor at its original elevation', movedBox.length === 3 && Math.hypot(movedBox[0] - box[0], movedBox[1] - box[1]) > 5 && movedBox[2] === box[2], `${box} -> ${movedBox}`);
check('a box dragged near the front wall snaps flush to its face', Math.abs(Math.abs(movedBox[1] + 40) - 14.25) < 0.35, movedBox.join(','));
await clickUi('fixture-details');
const anchorBefore = spatial().anchor.position;
await clickUi('fixture-height-more');
const anchorAfter = spatial().anchor.position;
check('selected fixture resizing updates the live Inspector ribbon endpoint', spatial().leader.mesh && anchorAfter[1] > anchorBefore[1]);
const yawBefore = state(app).selectedYaw;
await clickUi('fixture-details');
await clickUi('quick-rotate');
await clickUi('fixture-details');
check('quarter turn rotates by 90 degrees', Math.abs(state(app).selectedYaw - yawBefore - Math.PI / 2) < 0.02);
const wallDistance = () => Math.abs(Number(state(app).selectionInfo.split(',')[1]) + 40);
check('quarter turn keeps the new 25.5 inch side against the wall', Math.abs(wallDistance() - 15) < .35, String(wallDistance()));
await clickUi('fixture-reverse');
await clickUi('fixture-reverse');
check('two reverse turns restore orientation', Math.abs(state(app).selectedYaw - yawBefore) < 0.02);
await clickUi('fixture-rotate');
check('Inspector Rotate turns a floor fixture 45 degrees', Math.abs(state(app).selectedYaw - yawBefore - Math.PI / 4) < 0.02);
check('diagonal corner rests on the wall face', Math.abs(wallDistance() - (2.25 + 24.75 * Math.SQRT1_2)) < .35, String(wallDistance()));
await clickUi('insp-close');
if (!hands) {
  // Select the box again, hold its move orb, move it into the open floor, and spin it.
  await pinch({ x: movedBox[0] * 0.0254, y: 0.3, z: movedBox[1] * 0.0254 });
  await aim(moveOrb());
  await sleep(500);
  cli(['xr', 'set-select-value'], { device: RIGHT, value: 1 });
  await sleep(400);
  cli(['xr', 'set-gamepad-state'], { device: RIGHT, axes: [{ index: 0, value: 1 }] });
  await sleep(380);
  cli(['xr', 'set-gamepad-state'], { device: RIGHT, axes: [{ index: 0, value: 0 }] });
  await sleep(250);
  const angle = state(app).selectedYaw;
  const expected = 2.25 + 12.75 * Math.abs(Math.sin(angle)) + 12 * Math.abs(Math.cos(angle));
  check('stick rotates against a wall without fighting the snap', Math.abs(angle - yawBefore - Math.PI / 4) > .2 &&
    Math.abs(wallDistance() - expected) < .4, JSON.stringify({angle, expected, actual:wallDistance()}));
  await aim({ x: movedBox[0] * 0.0254, y: 0.3, z: -0.12 });
  await sleep(450);
  cli(['xr', 'set-gamepad-state'], { device: RIGHT, axes: [{ index: 0, value: 1 }] });
  await sleep(500);
  cli(['xr', 'set-gamepad-state'], { device: RIGHT, axes: [{ index: 0, value: 0 }] });
  cli(['xr', 'set-select-value'], { device: RIGHT, value: 0 });
  await sleep(350);
  check('thumbstick X rotates the held fixture', Math.abs(state(app).selectedYaw - yawBefore - Math.PI / 4) > 0.2, String(state(app).selectedYaw));
  const beforePush = state(app).selectionInfo.split(',').map(Number);
  await aim(moveOrb());
  await sleep(500);
  cli(['xr', 'set-select-value'], { device: RIGHT, value: 1 });
  await sleep(400);
  cli(['xr', 'set-gamepad-state'], { device: RIGHT, axes: [{ index: 1, value: -0.8 }] });
  await sleep(500);
  cli(['xr', 'set-gamepad-state'], { device: RIGHT, axes: [{ index: 1, value: 0 }] });
  await sleep(250);
  cli(['xr', 'set-select-value'], { device: RIGHT, value: 0 });
  await sleep(350);
  const afterPush = state(app).selectionInfo.split(',').map(Number);
  check('thumbstick Y pushes a held box along the pointing ray', Math.hypot(afterPush[0] - beforePush[0], afterPush[1] - beforePush[1]) > 4, `${beforePush} -> ${afterPush}`);
  await clickUi('insp-close');
}

// The turn handle turns a box by hand (hands or controller, no thumbstick).
{
  const turn = cli(['browser', 'run', 'scripts/check-turn-handle.mjs']).result;
  setState(app, 'tool', 'select');
  await sleep(300);
  // Select it the way you would: pinch the top of the box.
  await pinch({ x: turn.center.x, y: turn.handle.y - 0.02, z: turn.center.z });
  await sleep(400);
  check('pinching the box selects it (its handles show)', state(app).selectedKind === 'fixture' && state(app).selectedId === turn.id, `${state(app).selectedKind} ${state(app).selectedId}`);
  const r = Math.hypot(turn.handle.x - turn.center.x, turn.handle.z - turn.center.z);
  const a0 = Math.atan2(turn.handle.z - turn.center.z, turn.handle.x - turn.center.x);
  const at = (deg) => ({ x: turn.center.x + r * Math.cos(a0 + (deg * Math.PI) / 180), y: turn.handle.y, z: turn.center.z + r * Math.sin(a0 + (deg * Math.PI) / 180) });
  // The app smooths the ray: let it settle on the small handle before pressing.
  await aim(at(0));
  await sleep(600);
  const aimed = state(app);
  cli(['xr', 'set-select-value'], { device: RIGHT, value: 1 });
  await sleep(400);
  for (const deg of [20, 45, 70, 90]) { await aim(at(deg)); await sleep(300); }
  await sleep(300);
  cli(['xr', 'set-select-value'], { device: RIGHT, value: 0 });
  await sleep(350);
  const after = cli(['browser', 'run', 'scripts/check-turn-handle.mjs']).result;
  const turned = Math.abs(Math.atan2(Math.sin(after.yaw - turn.yaw), Math.cos(after.yaw - turn.yaw)));
  check('the turn handle turns the box about a quarter turn', Math.abs(turned - Math.PI / 2) < 0.12, `${turn.yaw} -> ${after.yaw}; ${state(app).message}; aimed: selected ${aimed.selectedKind}/${aimed.selectedId === turn.id}, room pointer ${aimed.roomPointerActive}, panel ${aimed.hoveredPanel}, priority ${aimed.interactionPriority}`);
  check('turning keeps it selected and says so', state(app).selectedId === turn.id && /Turned/.test(state(app).message), state(app).message);
  await clickUi('insp-close');
}

cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.1, y: 1.3, z: -0.45 } });
await sleep(350);
await clickUi('group-view');
check('box fixture fill is drawn', /fixtures:1/.test(state(app).layersDrawn));
await clickUi('show-fixtures');
check('View can hide the box fixture layer', /fixtures:0/.test(state(app).layersDrawn));
await clickUi('show-fixtures');
check('View can restore the box fixture layer', /fixtures:1/.test(state(app).layersDrawn));
await clickUi('group-view');
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.3, y: 0.9, z: -0.15 } });
await sleep(300);

await pinch({ x: 0.6, y: 1.2, z: -1.02 });
check('a neutral pinch selects the planned wall', state(app).selectedKind === 'wall');
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.1, y: 1.3, z: -0.45 } });
await sleep(350);
await clickUi('ask-ai');
await clickUi('ai-mark');
await showDock(false);
await pinch({ x: -0.52, y: 1.25, z: -1.02 });
await showDock(true);
await clickUi('ai-mark-done');
const workspace = cli(['ecs', 'find'], { namePattern: '^AI Workspace$' }).result.entities[0];
const context = cli(['ui', 'inspect'], { entityIndex: workspace.entityIndex, selector: '#ai-context' }).result.elements[0]?.text;
check('a planned wall accepts an AI mark', /1 mark/.test(context ?? ''), context);
await clickUi('ai-demo');
const inline = cli(['xr', 'list-targets']).result.targets.some(({ name }) => name === 'ai-proposal-apply');
check('the demo proposal also exposes inline review controls', inline);
const selectedBeforeRoom = state(app).selectedId;
await clickUi('ai-close');
check('View room pauses room editing and clears measurement labels',state(app).tool === 'walkthrough' &&
  state(app).activeToolMode === 'inactive' && !state(app).workspaceOpen && !state(app).dimensionHudCount);
await showDock(false);
await pinch({ x: .6, y: 1.2, z: -1.02 });
check('a pinch in the walkthrough cannot change the selection',state(app).selectedId === selectedBeforeRoom);
await showDock(true);
const menu = cli(['ecs', 'find'], { namePattern: '^Menu$' }).result.entities[0];
const status = () => cli(['ui', 'inspect'], { entityIndex: menu.entityIndex, selector: '#menu-status' }).result.elements[0]?.text;
const compareText = () => cli(['ui','inspect'],{entityIndex:menu.entityIndex,selector:'#proposal-compare-label'}).result.elements[0]?.text;
check('a room pinch with the wrist down shows Before', compareText() === 'Show after');
check('dock still shows the review summary after the card closes', /Demo: set planned wall height/.test(status() ?? ''));
await clickUi('proposal-compare');
check('wrist compare returns to After and retains the proposal summary', compareText() === 'Show before' && /Demo: set planned wall height/.test(status() ?? ''));
await clickUi('proposal-room');
check('Back to edit returns to the proposed layout',state(app).tool==='select' && state(app).activeToolMode==='select');
await clickUi('proposal-room');
await clickUi('proposal-compare');
check('Before is available again with editing paused',state(app).tool==='walkthrough' &&
  cli(['ui','inspect'],{entityIndex:menu.entityIndex,selector:'#proposal-compare-label'}).result.elements[0]?.text==='Show after');
await clickUi('proposal-apply');
check('Apply commits the proposal as an undoable change', /applied/i.test(state(app).message) && state(app).canUndo);
const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
 }).result.entities[0].entityIndex;
for (const axis of ['depth', 'height']) {
  const value = inspect('#quick-' + axis + '-value').text;
  await clickUi('quick-' + axis);
  const label = cli(['ui','inspect'],{ entityIndex: keypad, selector: '#kp-label' }).result.elements[0].text;
  check(axis + ' opens its own keypad with the displayed dimension', label === axis + ' (now ' + value + ')', label);
  await clickUi('kcancel');
  check('cancel keeps compact ' + axis, inspect('#quick-' + axis + '-value').text === value);
}
await clickUi('quick-width');
for(const key of ['k2','k4','kdecimal','k5','kok'])await clickUi(key);
check('fixture width keypad accepts fractional inches',inspect('#fixture-width-value')?.text.includes('1/2'));
check('fractional inches keep the steppers aligned', Math.abs(plusX() - initialPlusX) < 1 &&
  Math.abs(inspect('#fixture-z-more').layout.relativeCenter[0] - initialPlusX) < 1);
check('resizing reuses the shadow entity and updates its width', shadowEntity().entityIndex===originalShadowIndex &&
  Math.abs(shadow().values.size[0]-25.5*.0254*1.15)<.001);

await clickUi('fixture-height-more');
const originalBox=state(app).selectedId;
const originalSize=inspect('#fixture-width-value').text;
await clickUi('insp-duplicate');
check('a new selection returns to quick actions', inspect('#quick-rotate').state.visible);
await clickUi('fixture-details');
check('Duplicate selects a new fixture with the same dimensions',state(app).selectedKind==='fixture'&&state(app).selectedId!==originalBox&&inspect('#fixture-width-value').text===originalSize);
await clickUi('insp-delete');
setState(app,'selectedId',originalBox);setState(app,'selectedKind','fixture');
await sleep(350);
const originalInfo = state(app).selectionInfo;
const box = originalInfo.split(',').map(Number);
await clickUi('insp-close');
await aim({ x: -0.55, y: 0.3, z: -0.50 });
const hover = spatial();
check('hovering a floor box shows a crisp surface dot and ribbon outline', hover.hover?.visible && hover.hover.mesh && hover.pointer?.visible);
// A body grab enters the same transaction as the move handle. No motion means no edit.
await sleep(400);
cli(['xr','set-select-value'], { device: RIGHT, value: 1 });
await sleep(550);
check('holding the body without a selected handle starts a drag', state(app).interactionPriority === 'object-drag');
cli(['xr','set-select-value'], { device: RIGHT, value: 0 });
await sleep(400);
check('stationary hold leaves the box in place', state(app).selectionInfo === originalInfo);
await clickUi('insp-close');
await pinch({ x: -0.55, y: 0.3, z: -0.50 });
check('pinching the box selects it', state(app).selectedKind === 'fixture', state(app).selectedKind);
const focus = spatial();
check('the selected box keeps its selection colour under the pointer',
  (focus.hover?.visible ? focus.hover : focus.selected)?.tint === 0xa2e9ff);
const boxOrb = moveOrb();
await drag(boxOrb, { x: boxOrb.x - 0.40, y: boxOrb.y, z: boxOrb.z - 0.20 }, true);
const movedBox = state(app).selectionInfo.split(',').map(Number);
check('dragging keeps the same native shadow entity', shadowEntity().entityIndex===originalShadowIndex);
check('holding a box moves it on the floor at its original elevation', movedBox.length === 3 && Math.hypot(movedBox[0] - box[0], movedBox[1] - box[1]) > 5 && movedBox[2] === box[2], `${box} -> ${movedBox}`);
check('a box dragged near the front wall snaps flush to its face', Math.abs(Math.abs(movedBox[1] + 40) - 14.25) < 0.35, movedBox.join(','));
await clickUi('fixture-details');
const anchorBefore = spatial().anchor.position;
await clickUi('fixture-height-more');
const anchorAfter = spatial().anchor.position;
check('selected fixture resizing updates the live Inspector ribbon endpoint', spatial().leader.mesh && anchorAfter[1] > anchorBefore[1]);
const yawBefore = state(app).selectedYaw;
await clickUi('fixture-details');
await clickUi('quick-rotate');
await clickUi('fixture-details');
check('quarter turn rotates by 90 degrees', Math.abs(state(app).selectedYaw - yawBefore - Math.PI / 2) < 0.02);
const wallDistance = () => Math.abs(Number(state(app).selectionInfo.split(',')[1]) + 40);
check('quarter turn keeps the new 25.5 inch side against the wall', Math.abs(wallDistance() - 15) < .35, String(wallDistance()));
await clickUi('fixture-reverse');
await clickUi('fixture-reverse');
check('two reverse turns restore orientation', Math.abs(state(app).selectedYaw - yawBefore) < 0.02);
await clickUi('fixture-rotate');
check('Inspector Rotate turns a floor fixture 45 degrees', Math.abs(state(app).selectedYaw - yawBefore - Math.PI / 4) < 0.02);
check('diagonal corner rests on the wall face', Math.abs(wallDistance() - (2.25 + 24.75 * Math.SQRT1_2)) < .35, String(wallDistance()));
await clickUi('insp-close');
if (!hands) {
  // Select the box again, hold its move orb, move it into the open floor, and spin it.
  await pinch({ x: movedBox[0] * 0.0254, y: 0.3, z: movedBox[1] * 0.0254 });
  await aim(moveOrb());
  await sleep(500);
  cli(['xr', 'set-select-value'], { device: RIGHT, value: 1 });
  await sleep(400);
  cli(['xr', 'set-gamepad-state'], { device: RIGHT, axes: [{ index: 0, value: 1 }] });
  await sleep(380);
  cli(['xr', 'set-gamepad-state'], { device: RIGHT, axes: [{ index: 0, value: 0 }] });
  await sleep(250);
  const angle = state(app).selectedYaw;
  const expected = 2.25 + 12.75 * Math.abs(Math.sin(angle)) + 12 * Math.abs(Math.cos(angle));
  check('stick rotates against a wall without fighting the snap', Math.abs(angle - yawBefore - Math.PI / 4) > .2 &&
    Math.abs(wallDistance() - expected) < .4, JSON.stringify({angle, expected, actual:wallDistance()}));
  await aim({ x: movedBox[0] * 0.0254, y: 0.3, z: -0.12 });
  await sleep(450);
  cli(['xr', 'set-gamepad-state'], { device: RIGHT, axes: [{ index: 0, value: 1 }] });
  await sleep(500);
  cli(['xr', 'set-gamepad-state'], { device: RIGHT, axes: [{ index: 0, value: 0 }] });
  cli(['xr', 'set-select-value'], { device: RIGHT, value: 0 });
  await sleep(350);
  check('thumbstick X rotates the held fixture', Math.abs(state(app).selectedYaw - yawBefore - Math.PI / 4) > 0.2, String(state(app).selectedYaw));
  const beforePush = state(app).selectionInfo.split(',').map(Number);
  await aim(moveOrb());
  await sleep(500);
  cli(['xr', 'set-select-value'], { device: RIGHT, value: 1 });
  await sleep(400);
  cli(['xr', 'set-gamepad-state'], { device: RIGHT, axes: [{ index: 1, value: -0.8 }] });
  await sleep(500);
  cli(['xr', 'set-gamepad-state'], { device: RIGHT, axes: [{ index: 1, value: 0 }] });
  await sleep(250);
  cli(['xr', 'set-select-value'], { device: RIGHT, value: 0 });
  await sleep(350);
  const afterPush = state(app).selectionInfo.split(',').map(Number);
  check('thumbstick Y pushes a held box along the pointing ray', Math.hypot(afterPush[0] - beforePush[0], afterPush[1] - beforePush[1]) > 4, `${beforePush} -> ${afterPush}`);
  await clickUi('insp-close');
}

// The turn handle turns a box by hand (hands or controller, no thumbstick).
{
  const turn = cli(['browser', 'run', 'scripts/check-turn-handle.mjs']).result;
  setState(app, 'tool', 'select');
  await sleep(300);
  // Select it the way you would: pinch the top of the box.
  await pinch({ x: turn.center.x, y: turn.handle.y - 0.02, z: turn.center.z });
  await sleep(400);
  check('pinching the box selects it (its handles show)', state(app).selectedKind === 'fixture' && state(app).selectedId === turn.id, `${state(app).selectedKind} ${state(app).selectedId}`);
  const r = Math.hypot(turn.handle.x - turn.center.x, turn.handle.z - turn.center.z);
  const a0 = Math.atan2(turn.handle.z - turn.center.z, turn.handle.x - turn.center.x);
  const at = (deg) => ({ x: turn.center.x + r * Math.cos(a0 + (deg * Math.PI) / 180), y: turn.handle.y, z: turn.center.z + r * Math.sin(a0 + (deg * Math.PI) / 180) });
  // The app smooths the ray: let it settle on the small handle before pressing.
  await aim(at(0));
  await sleep(600);
  const aimed = state(app);
  cli(['xr', 'set-select-value'], { device: RIGHT, value: 1 });
  await sleep(400);
  for (const deg of [20, 45, 70, 90]) { await aim(at(deg)); await sleep(300); }
  await sleep(300);
  cli(['xr', 'set-select-value'], { device: RIGHT, value: 0 });
  await sleep(350);
  const after = cli(['browser', 'run', 'scripts/check-turn-handle.mjs']).result;
  const turned = Math.abs(Math.atan2(Math.sin(after.yaw - turn.yaw), Math.cos(after.yaw - turn.yaw)));
  check('the turn handle turns the box about a quarter turn', Math.abs(turned - Math.PI / 2) < 0.12, `${turn.yaw} -> ${after.yaw}; ${state(app).message}; aimed: selected ${aimed.selectedKind}/${aimed.selectedId === turn.id}, room pointer ${aimed.roomPointerActive}, panel ${aimed.hoveredPanel}, priority ${aimed.interactionPriority}`);
  check('turning keeps it selected and says so', state(app).selectedId === turn.id && /Turned/.test(state(app).message), state(app).message);
  await clickUi('insp-close');
}

cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.1, y: 1.3, z: -0.45 } });
await sleep(350);
await clickUi('group-view');
check('box fixture fill is drawn', /fixtures:1/.test(state(app).layersDrawn));
await clickUi('show-fixtures');
check('View can hide the box fixture layer', /fixtures:0/.test(state(app).layersDrawn));
await clickUi('show-fixtures');
check('View can restore the box fixture layer', /fixtures:1/.test(state(app).layersDrawn));
await clickUi('group-view');
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.3, y: 0.9, z: -0.15 } });
await sleep(300);

await pinch({ x: 0.6, y: 1.2, z: -1.02 });
check('a neutral pinch selects the planned wall', state(app).selectedKind === 'wall');
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.1, y: 1.3, z: -0.45 } });
await sleep(350);
await clickUi('ask-ai');
await clickUi('ai-mark');
await showDock(false);
await pinch({ x: -0.52, y: 1.25, z: -1.02 });
await showDock(true);
await clickUi('ai-mark-done');
const workspace = cli(['ecs', 'find'], { namePattern: '^AI Workspace$' }).result.entities[0];
const context = cli(['ui', 'inspect'], { entityIndex: workspace.entityIndex, selector: '#ai-context' }).result.elements[0]?.text;
check('a planned wall accepts an AI mark', /1 mark/.test(context ?? ''), context);
await clickUi('ai-demo');
const inline = cli(['xr', 'list-targets']).result.targets.some(({ name }) => name === 'ai-proposal-apply');
check('the demo proposal also exposes inline review controls', inline);
const selectedBeforeRoom = state(app).selectedId;
await clickUi('ai-close');
check('View room pauses room editing and clears measurement labels',state(app).tool === 'walkthrough' &&
  state(app).activeToolMode === 'inactive' && !state(app).workspaceOpen && !state(app).dimensionHudCount);
await showDock(false);
await pinch({ x: .6, y: 1.2, z: -1.02 });
check('a pinch in the walkthrough cannot change the selection',state(app).selectedId === selectedBeforeRoom);
await showDock(true);
const menu = cli(['ecs', 'find'], { namePattern: '^Menu$' }).result.entities[0];
const status = () => cli(['ui', 'inspect'], { entityIndex: menu.entityIndex, selector: '#menu-status' }).result.elements[0]?.text;
const compareText = () => cli(['ui','inspect'],{entityIndex:menu.entityIndex,selector:'#proposal-compare-label'}).result.elements[0]?.text;
check('a room pinch with the wrist down shows Before', compareText() === 'Show after');
check('dock still shows the review summary after the card closes', /Demo: set planned wall height/.test(status() ?? ''));
await clickUi('proposal-compare');
check('wrist compare returns to After and retains the proposal summary', compareText() === 'Show before' && /Demo: set planned wall height/.test(status() ?? ''));
await clickUi('proposal-room');
check('Back to edit returns to the proposed layout',state(app).tool==='select' && state(app).activeToolMode==='select');
await clickUi('proposal-room');
await clickUi('proposal-compare');
check('Before is available again with editing paused',state(app).tool==='walkthrough' &&
  cli(['ui','inspect'],{entityIndex:menu.entityIndex,selector:'#proposal-compare-label'}).result.elements[0]?.text==='Show after');
await clickUi('proposal-apply');
check('Apply commits the proposal as an undoable change', /applied/i.test(state(app).message) && state(app).canUndo);
const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
