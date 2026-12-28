// Selecting a wall opens its panel to the right of it, within reach, with
// the wall still in view; its buttons still work. Saves a screenshot.
import { moveOrb, aim, pressKeyWithDrift, aimPanelControl, LEFT, RIGHT, cli, clickUi, enterXR, ensureSession, errorsSinceReload, freshApp, gripPanel, hands, makeChecker, pinch, setState, sleep, state, targets } from '../lib.mjs';

import { execFileSync } from 'node:child_process';
const parts = ['editing', 'hidden', 'hidden-edit'];
const part=process.argv.find(arg=>arg.startsWith('--part='))?.slice(7);
if(!part){
  let failures=0;
  for(const name of parts){
    try{execFileSync(process.execPath,[new URL(import.meta.url).pathname,'--part='+name],{stdio:'inherit',timeout:10*60_000});}
    catch(error){failures++;console.error('Inspector '+name+':',error.message);}
  }
  process.exit(failures?1:0);
}
if(!parts.includes(part))throw Error('Invalid Inspector part: '+part);
const { check, failed } = makeChecker();
await ensureSession();
if(cli(['xr','status']).result.sessionActive)cli(['xr','exit'],{});
const app = await freshApp();
if (part !== 'hidden-edit') setState(app, 'demoRequested', true);
await sleep(500);
await enterXR();
setState(app, 'tool', 'select');
const panel = cli(['ecs', 'find'], { namePattern: '^inspector$' }).result.entities[0].entityIndex;
if(part==='editing'){
await pinch({ x: 0.6, y: 1.2, z: -1.02 });
check('wall selected', state(app).selectedKind === 'wall');
await sleep(300);
const wallTitle = cli(['ui', 'inspect'], { entityIndex: panel, selector: '#insp-title' }).result.elements?.[0]?.text;
const wallTargets = () => new Set(targets().map(t => t.name));
const compactWall = wallTargets();
check('wall starts with exact dimensions and placement actions',
  ['wall-length','wall-height-val','wall-thick','wall-move','wall-add-door','structure-details'].every(id => compactWall.has(id)) &&
  !compactWall.has('wall-lower') && !compactWall.has('wall-kind'));
await clickUi('structure-details');
check('stud size is offered only on planned walls', targets().some(t => t.name === 'wall-studs') === (wallTitle === 'Planned wall'), wallTitle);
const pos = cli(['ecs', 'query'], { entityIndex: panel }).result.components.find((c) => c.componentId === 'Transform').values.position;
const head = cli(['xr', 'get-transform'], { device: 'headset' }).result.position;
const reach = Math.hypot(pos[0] - head.x, pos[2] - head.z);
check('panel within comfortable reach', reach > 0.5 && reach < 1.1, `${reach.toFixed(2)} m`);
cli(['xr', 'look-at'], { device: 'headset', target: { x: 0.6, y: 1.1, z: -1.02 } });
await sleep(500);
console.log('screenshot', cli(['browser', 'screenshot']).screenshotPath);
if (!hands) {
  const pose = await gripPanel(panel, 'wall-lower', true);
  check('grip moves the inspector and release preserves its position and orientation', pose.nativeGrabbed && pose.movement > 0.12 && pose.releasedMovement < 0.025 && pose.releasedRotation < 0.02 && pose.depthMovement > 0.1 && pose.pullMovement > 0.06 && pose.upright && pose.facing > .995 && pose.reach >= .45 && pose.reach <= 2.5,
    JSON.stringify(pose));
  check('grip by itself leaves the selected wall and edit history alone', state(app).selectedKind === 'wall' && !state(app).canUndo);
}
// Its Height -6 in button lowers the wall (wall-height-down). Press via its target.
cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.6, z: -2 } });
const undoBefore = state(app).canUndo;
const t = cli(['xr', 'list-targets']).result.targets.find((x) => x.name === 'wall-lower');
check('lower-height button is a target', !!t);
if(t){
  const hit=await aimPanelControl('wall-lower');
  check('unified native pointer targets the Inspector button',hit.panel==='inspector'&&hit.ancestors.includes('wall-lower'),JSON.stringify(hit));
}
if (t) {
  await pinch(t.position, { after: 500 });
  const s = state(app);
  check('panel button works where it now sits', s.canUndo && !undoBefore, `canUndo ${undoBefore} -> ${s.canUndo}`);
}
cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.6, z: -2 } });
await clickUi('wall-height-val');
const keypadHit=await aimPanelControl('k7');
check('unified native pointer targets the keypad key',keypadHit.panel==='keypad'&&keypadHit.ancestors.includes('k7'),JSON.stringify(keypadHit));
await clickUi('kok');
const keypadIndex = cli(['ecs','find'],{namePattern:'^keypad$'}).result.entities[0].entityIndex;
const panelPosition = entityIndex => cli(['ecs','query'], { entityIndex }).result.components.find(c => c.componentId === 'Transform').values.position;
const padPosition = panelPosition(keypadIndex);
const prompt = cli(['ui', 'inspect'],{entityIndex:keypadIndex,selector:'#kp-label'}).result.elements[0]?.text;
const why = cli(['ui', 'inspect'],{entityIndex:keypadIndex,selector:'#kp-error'}).result.elements[0]?.text;
check('invalid entry leaves the dimension prompt visible', /height/i.test(prompt) && /does not fit/i.test(why), prompt || why);
await pressKeyWithDrift('k7','k8');
for(const key of ['kft','k1','k1','kok'])await clickUi(key);
const back = panelPosition(panel);
check('closing the keypad preserves the edit position', Math.hypot(...back.map((v,i)=>v-padPosition[i])) < .005);
const height=cli(['ui','inspect'],{entityIndex:panel,selector:'#wall-height-value'}).result.elements[0]?.text;
check('wall height keypad supports feet and inches despite a drifted key release',height?.includes("7' 11"),height);
const spatial = () => cli(['browser', 'run', 'scripts/check-spatial-polish.mjs']).result;
const initialLeader = spatial();
check('Inspector renders a thick ribbon and anchor endpoint over walls', initialLeader.leader?.mesh && initialLeader.leader.visible && initialLeader.anchor?.visible && initialLeader.anchor.renderOrder === 19 && !initialLeader.anchor.frustumCulled);
check('selection reveal finishes with the full connector and exact-size anchor',
  initialLeader.leader.firstVertex === 0 && initialLeader.leader.vertices > 0 &&
  initialLeader.anchor.scale.every(v => v === 1));
const [ax,ay,az]=initialLeader.anchor.position;
await aim({x:ax,y:ay,z:az});
if(hands)cli(['xr','set-select-value'],{device:RIGHT,value:1});else cli(['xr','set-gamepad-state'],{device:RIGHT,buttons:[{index:1,value:1}]});
await sleep(hands?450:120);
if(!hands)check('wall grip engages instantly',state(app).interactionPriority==='object-drag');
await aim({x:ax,y:ay,z:az-0.30});
await sleep(650);
if(hands)cli(['xr','set-select-value'],{device:RIGHT,value:0});else cli(['xr','set-gamepad-state'],{device:RIGHT,buttons:[{index:1,value:0}]});
await sleep(300);
const moved = spatial().anchor.position;
check('dragging selected wall updates the ribbon endpoint', Math.hypot(...moved.map((v,i)=>v-initialLeader.anchor.position[i])) > 0.06);
const selectedWall=state(app).selectedId;
const material=(action='read')=>{
 process.env.BP_MATERIAL_ACTION=action;process.env.BP_MATERIAL_WALL=selectedWall;
 return cli(['browser','run','scripts/check-material-inspector.mjs']).result;
};
const finish=()=>cli(['ui','inspect'],{entityIndex:panel,selector:'#wall-finish-value'}).result.elements[0]?.text;
check('a bare wall says it has no finish',finish()==='None',finish());
material('seed');await sleep(450);
check('a finish made elsewhere is named on the wall',finish()==='Sage Subway Tile',finish());
await clickUi('wall-finish-open');
check('and is offered with your own finishes',targets().some(t=>t.name==='fin-0')&&!targets().some(t=>t.name==='fin-1')&&cli(['ui','inspect'],{entityIndex:panel,selector:'#fin-0-label'}).result.elements[0]?.text==='Sage Subway Tile');
await clickUi('fin-turn');await sleep(200);
check('Rotate 90 changes the reusable definition',material().rotation===90&&material().rendered);
await clickUi('fin-tab-2');await clickUi('fin-3');await sleep(300);
check('one tap puts brick on the wall',material().materialId==='look-red-brick'&&material().rendered&&finish()==='Red brick',finish());
await clickUi('fin-clear');await sleep(200);
check('Remove takes it off again',!material().materialId&&!material().rendered&&finish()==='None');
await clickUi('wall-finish-open');

await clickUi('insp-ask-ai');
check('Ask AI opens with the inspected wall still attached',state(app).workspaceOpen&&state(app).selectedId===selectedWall&&state(app).selectedKind==='wall');
check('Inspector opens the same full AI workspace',targets().some(t=>t.name==='ai-close')&&!targets().some(t=>t.name==='ai-pill-expand'));
await clickUi('ai-close');
check('Closing chat returns to the selected Inspector',!state(app).workspaceOpen&&state(app).selectedId===selectedWall);
await clickUi('insp-close');
cli(['xr','set-transform'],{device:'headset',position:{x:1.5,y:1.6,z:-1.8}});
cli(['xr','set-transform'],{device:RIGHT,position:{x:1.5,y:1.2,z:-1.8}});
await sleep(300);
await pinch({x:1.5,y:0,z:-2.1});
check('tapping an enclosed room floor selects its room',state(app).selectedKind==='room');
const actions=cli(['ui','inspect'],{entityIndex:panel,selector:'#insp-actions-row'}).result.elements[0];
check('room Inspector hides the whole empty action row',actions?.state.displayed===false);
await clickUi('insp-close');
}
if (part === 'hidden') {
  cli(['xr','set-transform'],{device:'headset',position:{x:1.5,y:1.6,z:-1.8}});
  cli(['xr','set-transform'],{device:RIGHT,position:{x:1.5,y:1.2,z:-1.8}});
  await sleep(300);
  const hidden=(action='read')=>{process.env.BP_HIDDEN_ACTION=action;return cli(['browser','run','scripts/check-hidden-region.mjs']).result;};
  hidden('seed');await sleep(350);
  await pinch({x:1.524,y:.45,z:-3.048});
  check('real box fixture is selectable and Hide this appears',state(app).selectedKind==='fixture'&&cli(['ui','inspect'],{entityIndex:panel,selector:'#insp-hide-real'}).result.elements[0]?.state.visible);
  await clickUi('insp-hide-real');await sleep(350);
  let region=hidden();
  check('Hide this creates exact real box bounds and selects a hidden region',state(app).selectedKind==='hidden-region'&&region.width===36&&region.depth===24&&region.height===30&&region.border&&region.mask);
  {
    // The couch front is at -108 in. The real one comes back from three feet away, all of it by two.
    cli(['xr','set-transform'],{device:'headset',position:{x:1.524,y:1.6,z:-68*.0254}});
    check('Hide stays active 40 inches from the fixture',hidden().mask);
    const full=hidden().maskHeight;
    cli(['xr','set-transform'],{device:'headset',position:{x:1.524,y:1.6,z:-78*.0254}});
    region=hidden();
    check('Part of the fixture shows 30 inches away',region.mask&&region.maskHeight<full*.6&&region.border,JSON.stringify({full,now:region.maskHeight}));
    cli(['xr','set-transform'],{device:'headset',position:{x:1.524,y:1.6,z:-85*.0254}});
    region = hidden();
    check('Hide is off 23 inches from the fixture', !region.mask && region.border);
    cli(['xr','set-transform'],{device:'headset',position:{x:1.5,y:1.6,z:-1.8}});
    check('Hide resumes after stepping back',hidden().mask);
  }
  {
    const said=()=>cli(['ui','inspect'],{entityIndex:panel,selector:'#insp-hidden-status'}).result.elements[0]?.text??'';
    await clickUi('insp-hidden-width');await sleep(300);
    check('tapping a size opens the keypad',cli(['ui','inspect'],{entityIndex:cli(['ecs','find'],{namePattern:'^[Kk]eypad'}).result.entities[0].entityIndex,selector:'#kcancel'}).result.elements[0]?.state.visible);
    await clickUi('kcancel');await sleep(200);
    await clickUi('insp-hidden-z-more');await sleep(200);check('the box can be raised off the floor',hidden().z===6);
    await clickUi('insp-hidden-z-less');await sleep(200);check('and put back down',hidden().z===0);
    await clickUi('insp-hidden-mode-planned');await sleep(200);region = hidden();
    check('Planned keeps it hidden', region.mode === 'planned' && region.mask, said());
    await clickUi('insp-hidden-mode-ghost');await sleep(200);region = hidden();
    check('Outline shows the real object and keeps the safety outline', region.mode === 'ghost' && !region.mask && region.border, said());
    await clickUi('insp-hidden-mode-auto');await sleep(200);region = hidden();
    check('Scan hides it again', region.mode === 'auto' && region.mask, said());
    cli(['xr','set-transform'],{device:LEFT,position:{x:1.4,y:1.3,z:-2.25}});await sleep(300);
    await clickUi('group-view');
    const menuIndex=cli(['ecs','find'],{namePattern:'^Menu$'}).result.entities[0].entityIndex;
    const hiddenToggle=()=>cli(['ui','inspect'],{entityIndex:menuIndex,selector:'#show-hidden-regions'}).result.elements[0];
    check('Hidden objects appears when a hidden region exists',hiddenToggle()?.state.displayed===true);
    await clickUi('show-hidden-regions');await sleep(200);
    region = hidden();
    check('global Hidden objects toggle restores the physical view', !region.mask && !region.border);
    await clickUi('show-hidden-regions');await sleep(200);
    check('global Hidden objects toggle restores visual portal',hidden().mask);
    // Deselect first: the selected area's own move orb is in the way.
    await clickUi('insp-close');
    hidden('new-sofa');await sleep(350);
    await pinch({x:1.524,y:.45,z:-3.048});
    check('planned furniture standing in the hidden area is what gets selected',state(app).selectedKind==='fixture'&&state(app).selectedId==='hidden-test-sofa',state(app).selectedId);
    await clickUi('insp-close');
    hidden('remove-sofa');await sleep(350);
    await pinch({x:1.524,y:.45,z:-3.048});
    check('the hidden area is selectable again without it',state(app).selectedKind==='hidden-region');
    await clickUi('insp-hidden-restore');await sleep(200);
    region = hidden();
    check('Show real object removes the portal but preserves the real fixture', !region.id && region.fixture);
    check('Hidden objects disappears after restoring the last region',hiddenToggle()?.state.displayed===false);
  }
}
if (part === 'hidden-edit') {
  setState(app, 'roomSetup', 'done');
  cli(['xr', 'set-transform'], { device: LEFT, position: { x: -.1, y: 1.3, z: -.45 } });
  await sleep(400);
  await clickUi('group-add');
  await clickUi('hide-area');
  check('Hide something real arms the floor placement tool', state(app).activeToolMode === 'hide-area');
  cli(['xr', 'set-transform'], { device: LEFT, position: { x: -.35, y: .85, z: -.15 } });
  const start = { x: 1.35, y: 0, z: -2.1 };
  await pinch(start);
  process.env.BP_HIDDEN_ACTION = 'manual';
  const read = () => cli(['browser', 'run', 'scripts/check-hidden-region.mjs']).result;
  const initial = read();
  check('floor placement creates and selects a 36 x 24 x 24 area', initial.width === 36 &&
    initial.depth === 24 && initial.height === 24 && initial.brightness === 1 &&
    state(app).selectedKind === 'hidden-region', JSON.stringify(initial));
  // Selected: its move orb (at its center) moves it.
  const orb = moveOrb();
  await aim(orb);
  await sleep(500);
  if (hands) cli(['xr', 'set-select-value'], { device: RIGHT, value: 1 });
  else cli(['xr', 'set-gamepad-state'], { device: RIGHT, buttons: [{ index: 1, value: 1 }] });
  try {
    await sleep(450);
    await aim({ ...orb, x: orb.x - .45 });
    await sleep(650);
    check('holding the hidden region engages object drag', state(app).interactionPriority === 'object-drag');
  } finally {
    if (hands) cli(['xr', 'set-select-value'], { device: RIGHT, value: 0 });
    else cli(['xr', 'set-gamepad-state'], { device: RIGHT, buttons: [{ index: 1, value: 0 }] });
  }
  await sleep(450);
  const moved = read();
  check('hidden region moves on the floor plane', moved.x < initial.x - 8 && moved.z === initial.z, JSON.stringify({ initial, moved }));
  cli(['xr', 'set-transform'], { device: LEFT, position: { x: -.1, y: 1.3, z: -.45 } });
  await sleep(350);
  await clickUi('undo');
  const undone = read();
  check('one Undo restores the region position', undone.x === initial.x && undone.y === initial.y);
  await clickUi('insp-hidden-brightness-less');
  check('brightness nudge dims the region by 0.15', read().brightness === .85);
  await clickUi('insp-hidden-brightness-more');
  check('brightness nudge restores the baseline', read().brightness === 1);
}
const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
