// The wrist dock: Room, Add, Measure and View on top. Opening a group shows
// its tools without turning one on; picking something from Add closes the
// picker and starts placing it, with Done in the footer to go back to
// selecting. Measure toggles on its own; View
// only changes how things show. Saves a screenshot.
import { pressKeyWithDrift, aimPanelControl, cli, clickUi, enterXR, ensureSession, errorsSinceReload, freshApp, makeChecker, objectButton, pickObject, pinch, setState, sleep, state, targets } from '../lib.mjs';
import { LEFT, RIGHT } from '../lib.mjs';

const { check, failed } = makeChecker();
await ensureSession();
const app = await freshApp();
await enterXR();
setState(app, 'roomSetup', 'done'); // no start card in the way
// Left hand up in view so the dock is reachable and visible.
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.1, y: 1.3, z: -0.45 } });
await sleep(600);
const shown = () => new Set(cli(['xr', 'list-targets']).result.targets.map((t) => t.name));

let t = shown();
check('dock open with the wrist raised', t.has('group-room'));
const menuHit=await aimPanelControl('group-add');
check('SDK pointer resolves the nested wrist button, not just its background',menuHit.panel==='menu'&&menuHit.ancestors.includes('group-add')&&menuHit.point?.every(Number.isFinite),JSON.stringify(menuHit));
const topRow = ['tool-select', 'ask-ai', 'undo', 'redo', 'open-settings'];
check('Settings, Setup, Add, Measure, View, and a single AI entry', [...topRow.filter(id=>id!=='undo'&&id!=='redo'), 'group-room', 'group-add', 'group-measure', 'group-view'].every((n) => t.has(n)) && t.has('tool-select') && !t.has('look-ai') && !t.has('ask-here') && !t.has('tool-realwall'), [...t].join(' '));
const menuEntity = cli(['ecs', 'find'], { namePattern: '^Menu$' }).result.entities[0];
if (!menuEntity) throw new Error('No wrist menu entity');
const dockLayout = (selector) => cli(['ui', 'inspect'], { entityIndex: menuEntity.entityIndex, selector }).result;
const fits = (layout, ids) => ids.every((id) => {
  const element = layout.elements.find((el) => el.id === id);
  const width = layout.panel.computedSize?.width;
  const x = element?.layout.relativeCenter?.[0];
  const size = element?.layout.size?.[0];
  return Number.isFinite(width) && Number.isFinite(x) && Number.isFinite(size) && Math.abs(x) + size / 2 <= width / 2 + 1 && !element.state.clipped;
});
check('the whole top row, Settings included, fits within the dock width', fits(dockLayout('#dock-primary .dock-button'), topRow));
const tools = dockLayout('#dock-tools .tool-key');
const toolKeys = ['group-add','group-measure','group-view','group-room'];
check('the four groups fit on one row', fits(tools, toolKeys) &&
  tools.elements.every(el => Math.abs(el.layout.relativeCenter[1] - tools.elements[0].layout.relativeCenter[1]) < 2));
setState(app,'tool','none');
await clickUi('tool-select');
check('Select enters explicit neutral mode',state(app).tool==='select' && /point at any wall/i.test(state(app).message));
check('wrist action reads Done in select mode', dockLayout('#select-label').elements[0]?.text === 'Done');
await clickUi('tool-select');
check('Select toggles back to quiet walk-around',state(app).tool==='none'&&state(app).activeToolMode==='inactive');
check('wrist action reads Edit when you are not editing', dockLayout('#select-label').elements[0]?.text === 'Edit');
await clickUi('group-add');
check('opening Add only shows what to place (no tool on yet)', state(app).tool === 'none' && /pick what to place/i.test(state(app).message), `${state(app).tool} | ${state(app).message}`);
t = shown();
const add = ['tool-walls', 'tool-doors', 'tool-windows', 'tool-rooms', 'tool-floors', 'tool-objects'];
const addLayout = dockLayout('#strip-add .add-choice');
check('Add shows Wall, Door, Window, Room, Floor, Object and Hide', add.every((id) => t.has(id))
  && addLayout.elements.length === 6 && t.has('hide-area') && !t.has('tool-realwall') && !t.has('tool-realdoor') && !t.has('display-solid'));
check('all six Add buttons fit within the dock width', fits(addLayout, add));
await clickUi('tool-doors');
t = shown();
const doorControls = ['door-planned', 'tool-realdoor', 'door-30', 'door-32', 'door-36', 'door-open'];
check('Door immediately places a planned 32 in door', state(app).tool === 'doors' && state(app).doorWidth === 32 && state(app).doorIsDoor && !t.has('tool-walls'));
check('Door presets are directly available in the footer and fit', doorControls.every((id) => t.has(id)) && fits(dockLayout('#tool-controls .dock-button'), doorControls));
await clickUi('door-30');
check('door size changes without leaving placement', state(app).tool === 'doors' && state(app).doorWidth === 30);
await clickUi('tool-realdoor');
check('Real switches to tracing and hides planned sizes', state(app).tool === 'realdoor' && !shown().has('door-30'));
await clickUi('door-planned');
check('Planned returns to the selected size', state(app).tool === 'doors' && state(app).doorWidth === 30);
t = shown();
check('with Done in the footer', t.has('tool-done'));
await clickUi('tool-done');
check('Done goes back to selecting', state(app).tool === 'select' && /select/i.test(state(app).message), `${state(app).tool}; ${state(app).message}`);
await clickUi('group-add');
await clickUi('tool-doors');
check('reopening Door remembers the 30 in preset', state(app).tool === 'doors' && state(app).doorWidth === 30 && state(app).doorIsDoor);
await clickUi('tool-done');
await clickUi('group-add');
await clickUi('tool-windows');
const windows = ['window-hopper', 'window-medium', 'window-wide', 'window-egress'];
check('Window offers its sizes, and not the door ones', state(app).tool === 'windows' && windows.every((id) => shown().has(id)) && !shown().has('door-32') &&
  fits(dockLayout('#window-sizes .object-choice'), windows));
await clickUi('window-egress');
check('Egress says what makes a window a way out', state(app).windowSize === 'egress' && /5\.7 sq ft/.test(state(app).message), state(app).message);
await clickUi('tool-done');
await clickUi('group-add');
await clickUi('tool-objects');
const tabs = ['living', 'bedroom', 'bath', 'kitchen', 'utility', 'electrical', 'structure', 'yours'], groups = tabs.map((id) => 'objects-' + id);
const objectTargets=shown();
check('all eight Objects tabs fit', groups.every((id) => objectTargets.has(id)) && fits(dockLayout('#object-groups .object-choice'), groups));
const counts = { living: 10, bedroom: 7, bath: 7, kitchen: 9, utility: 10, electrical: 4, structure: 4, yours: 0 };
for (const [group, count] of Object.entries(counts)) {
  await clickUi(`objects-${group}`);
  const ids = Array.from({ length: count }, (_, i) => 'obj-' + i);
  const layout = dockLayout('#object-options .object-choice');
  const visible = layout.elements.filter((el) => el.state.displayed).map((el) => el.id);
  check(`${group} shows its ${count} items without overflowing`, visible.join() === ids.join() && fits(layout, ids), visible.join());
}
check('an empty Yours tab says what goes there', /made? with Ask AI/.test(dockLayout('#object-description').elements[0]?.text ?? ''), dockLayout('#object-description').elements[0]?.text);
await clickUi('objects-living');
const toolBeforeHover = state(app).tool;
await aimPanelControl(objectButton('Couch'));
const caption = dockLayout('#object-description').elements[0];
check('pointing at a couch shows its floor footprint and height without switching tools',
  caption?.text === 'Couch - floor - 84 x 36 x 34 in' && !caption.state.clipped &&
  state(app).tool === toolBeforeHover, caption?.text);
await clickUi(objectButton('Couch'));
const footerLabel = () => dockLayout('#tool-title').elements[0]?.text;
check('a box preset closes the picker and names itself above Done', state(app).tool === 'place'
  && state(app).objectPreset === 'couch' && footerLabel() === 'Couch' && !shown().has('tool-objects'));
await clickUi('group-add');
check('Add offers one recent preset after the first pick',
  shown().has('recent-0') && !shown().has('recent-1') && dockLayout('#recent-label-0').elements[0]?.text === 'Couch');
check('Object keeps its label after a selection', dockLayout('#objects-label').elements[0]?.text === 'Object');
check('browsing Add hides unrelated placement controls', !shown().has('tool-done'));
await clickUi('group-add');
check('closing Add restores the active object', state(app).objectPreset === 'couch' && shown().has('tool-done'));
await clickUi('group-add');
await clickUi('tool-objects');
check('picker remembers the tab and hides the recent row', objectButton('Couch') === 'obj-0' && !shown().has('recent-0'));
await pickObject('kitchen', 'Table');
await clickUi('tool-done');
await clickUi('group-add');
const recent = () => [0,1].map(i => dockLayout('#recent-label-' + i).elements[0]?.text);
check('the two most recent choices fit in Add', recent().join('|') === 'Table|Couch' &&
  fits(dockLayout('#object-recent .recent-choice'), ['recent-0','recent-1']));
await clickUi('recent-1');
check('a recent pick goes directly to placement', state(app).tool === 'place' &&
  state(app).objectPreset === 'couch' && !shown().has('recent-0') && footerLabel() === 'Couch');
await clickUi('group-add');
check('repeating a preset moves it to the front without duplicates', recent().join('|') === 'Couch|Table');
await clickUi('group-add');
await clickUi('tool-done');
const head = { x: 0, y: 1.6, z: 0 };
const look = { x: -0.22, y: 1.08, z: -1 };
cli(['xr', 'set-transform'], { device: 'headset', position: head });
cli(['xr', 'look-at'], { device: 'headset', target: look });
await sleep(300);
await clickUi('ask-ai');
t = shown();
check('Ask AI opens with an editable prompt, Send, Camera and Close', state(app).tool === 'workspace'
  && ['ai-transcript', 'ai-send', 'ai-look', 'ai-close', 'ai-mark'].every((id) => t.has(id)) && !t.has('ai-clear'));
check('the raised wrist dock stays available in Ask AI with selection active', t.has('group-add') && state(app).activeToolMode === 'select');
const workspaceEntity = cli(['ecs', 'find'], { namePattern: '^AI Workspace$' }).result.entities[0];
check('wrist dock and scan panel have dedicated sharp-text compositor entities',['menu','scan-panel'].every(id=>cli(['ecs','find'],{namePattern:'^'+id+' compositor$'}).result.entities.length===1));
const transform = cli(['ecs', 'query'], { entityIndex: workspaceEntity.entityIndex }).result.components.find((c) => c.componentId === 'Transform').values;
const [x, y, z] = transform.position;
// Signed viewer-right displacement, not just the distance from the heading.
const lateral = (-look.z * (x-head.x) + look.x * (z-head.z)) / Math.hypot(look.x, look.z);
const toHead = [head.x - x, head.y - y, head.z - z];
const [qx, qy, qz, qw] = transform.orientation;
const face = [2 * (qx * qz + qw * qy), 2 * (qy * qz - qw * qx), 1 - 2 * (qx ** 2 + qy ** 2)];
const alignment = face.reduce((sum, n, i) => sum + n * toHead[i], 0) / Math.hypot(...toHead);
check('the window opens nearly in front of you and faces you while looking down',
  Math.abs(lateral - .15) < 0.04 && Math.abs(y - (head.y + 0.04)) < 0.05 && alignment > 0.995, `lateral ${lateral.toFixed(3)} m, facing ${alignment.toFixed(3)}`);
cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.6, z: -2 } });
await clickUi('ai-transcript');
check('single 3D keyboard opens with real QWERTY keys',shown().has('key-q')&&shown().has('key-send'));
const keyboardEntity=cli(['ecs','find'],{namePattern:'^Workspace Keyboard$'}).result.entities[0].entityIndex;
const keyboardComponents=cli(['ecs','query'],{entityIndex:keyboardEntity}).result.components;
check('keyboard is both ray and finger-touch interactable',['RayInteractable','PokeInteractable'].every(id=>keyboardComponents.some(c=>c.componentId===id)));
const keyLayouts=new Map();
// Keyboard geometry is unchanged throughout this layout-only inspection.
const kbElement=id=>{if(!keyLayouts.has(id))keyLayouts.set(id,cli(['ui','inspect'],{entityIndex:keyboardEntity,selector:'#'+id}).result.elements[0]);return keyLayouts.get(id);};
const kbLayout=id=>kbElement(id)?.layout;
const keyboardRoot=kbLayout('keyboard-root');
const keysFit=['key-1','key-0','key-q','key-p','key-shift','key-backspace'].every(id=>{
  const key=kbElement(id),[cx,cy]=key.layout.relativeCenter,[w,h]=key.layout.size;
  const [rx,ry]=keyboardRoot.relativeCenter,[rw,rh]=keyboardRoot.size;
  return !key.state.clipped&&Math.abs(cx-rx)+w/2<=rw/2+.5&&Math.abs(cy-ry)+h/2<=rh/2+.5;
});
check('edge keys and modifiers fit completely in keyboard root',keysFit);
for(const key of ['key-q','key-space','key-backspace']){
  const hit=await aimPanelControl(key);
  check('unified native pointer targets '+key,hit.panel==='keyboard'&&hit.ancestors.includes(key)&&hit.point?.every(Number.isFinite),JSON.stringify(hit));
}
const shift=kbLayout('key-shift'),zKey=kbLayout('key-z'),mKey=kbLayout('key-m'),back=kbLayout('key-backspace');
check('Shift and Backspace sit at opposite ends of the Z row',Math.abs(shift.relativeCenter[1]-zKey.relativeCenter[1])<2&&Math.abs(back.relativeCenter[1]-mKey.relativeCenter[1])<2&&shift.relativeCenter[0]<zKey.relativeCenter[0]&&back.relativeCenter[0]>mKey.relativeCenter[0]);
await clickUi('key-shift');await pressKeyWithDrift('key-q','key-w');
const firstDraft=cli(['ui','inspect'],{entityIndex:workspaceEntity.entityIndex,selector:'#ai-transcript-label'}).result.elements[0]?.text;
check('virtual Shift and letter commit once despite release drift to the neighboring key',firstDraft==='Q');
check('inset keyboard preview keeps the draft and cursor visible',cli(['ui','inspect'],{entityIndex:keyboardEntity,selector:'#keyboard-preview'}).result.elements[0]?.text==='Q|');
await clickUi('key-backspace');
cli(['browser', 'run', 'scripts/check-workspace-input.mjs']);
const workspaceText = (selector) => cli(['ui', 'inspect'], { entityIndex: workspaceEntity.entityIndex, selector }).result.elements[0]?.text;
const typed = 'Try a taller wall with storage and add two outlets beside the workbench.';
check('3D keyboard and hardware input and the composer shows the entire draft', workspaceText('#ai-transcript-label') === typed);
await clickUi('key-done');
check('Done hides only the keyboard',!shown().has('key-q')&&shown().has('ai-transcript'));
await clickUi('ai-transcript');
process.env.BP_WORKSPACE_INPUT_ACTION = 'reopen';
cli(['browser', 'run', 'scripts/check-workspace-input.mjs']);
delete process.env.BP_WORKSPACE_INPUT_ACTION;
check('reopening the 3D keyboard preserves the entire unsent draft', workspaceText('#ai-transcript-label') === typed);
await clickUi('key-send');
const posted = workspaceText('.chat-user-copy');
const response = workspaceText('.chat-assistant-copy');
check('Send shows the latest keyboard value and a separate demo reply',
  posted === typed && response?.includes('Local demo') && !shown().has('proposal-apply'), response);
await clickUi('ai-edit-message-1');
check('editing a previous request exposes the clear draft action', shown().has('ai-draft-clear'));
await clickUi('ai-draft-clear');
check('Clear empties the draft and disappears', workspaceText('#ai-transcript-label') === 'Type or dictate a request' && !shown().has('ai-draft-clear'));
await clickUi('key-done');
check('keyboard is hidden after Done',!shown().has('key-q'));
cli(['xr', 'set-transform'], { device: 'headset', position: { x: 3, y: 1.6, z: 0 } });
cli(['xr', 'look-at'], { device: 'headset', target: { x: 3, y: 1.6, z: -2 } });
cli(['xr', 'set-transform'], { device: LEFT, position: { x: 2.9, y: 1.3, z: -0.45 } });
cli(['xr', 'set-transform'], { device: RIGHT, position: { x: 3.2, y: 1.2, z: -0.1 } });
await sleep(600);
check('walking three meters away restores the wrist dock', shown().has('ask-ai'));
const previousPose=cli(['ecs','query'],{entityIndex:workspaceEntity.entityIndex}).result.components.find(c=>c.componentId==='Transform').values.position;
await clickUi('ask-ai');check('Ask AI toggles the open panel closed',!state(app).workspaceOpen);
await clickUi('ask-ai');
const reopened=cli(['ecs','query'],{entityIndex:workspaceEntity.entityIndex}).result.components.find(c=>c.componentId==='Transform').values.position;
check('Ask AI reopens at its previous world position',state(app).workspaceOpen&&Math.hypot(...reopened.map((v,i)=>v-previousPose[i]))<.01,reopened.join(','));
await clickUi('ask-ai');
cli(['xr', 'set-transform'], { device: 'headset', position: head });
cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.6, z: -2 } });
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.1, y: 1.3, z: -0.45 } });
cli(['xr', 'set-transform'], { device: RIGHT, position: { x: 0.2, y: 1.2, z: -0.1 } });
await sleep(350);
setState(app, 'demoRequested', true);
await sleep(450);
await pinch({ x: 0.6, y: 1.2, z: -1.02 });
check('selecting a demo wall makes a review available', state(app).selectedKind === 'wall');
await clickUi('ask-ai');
await clickUi('ai-demo');
check('only the full AI panel is available, with no alternate wrist voice controls',shown().has('ai-transcript')&&!shown().has('walk-mic')&&!shown().has('ai-tuck'));
await clickUi('ai-close');
{
  // The top row (Edit, Ask AI, Undo, Redo, Settings) stays on one line: Redo used to wrap alone.
  const top = ['tool-select', 'ask-ai', 'undo', 'redo', 'open-settings'].map((id) => dockLayout(`#${id}`).elements[0]);
  const ys = top.map((e) => e?.layout?.relativeCenter?.[1]);
  check('the dock top row holds Edit, Ask AI, Undo, Redo and Settings on one line', top.every(Boolean) && ys.every((y) => y === ys[0]), JSON.stringify(ys));
}
const reviewRows = [
  ['review-primary', ['proposal-apply', 'proposal-discard']],
  ['review-secondary', ['proposal-compare', 'proposal-room', 'proposal-revise']],
];
for (const [row, ids] of reviewRows) {
  const layout = dockLayout(`#${row}`);
  const buttons = { panel: layout.panel, elements: ids.map((id) => dockLayout(`#${id}`).elements[0]).filter(Boolean) };
  const reviewTargets=shown();
  check(`all ${row} review buttons fit inside the 440px dock`,
    buttons.panel.computedSize?.width === 440 && fits(buttons, ids) && ids.every((id) => reviewTargets.has(id)),
    buttons.elements.map((el) => `${el.id}: center ${el.layout.relativeCenter}, size ${el.layout.size}, clipped ${el.state.clipped}`).join(' | '));
}
check('Undo and Redo stay away until you change the suggestion', dockLayout('#review-history').elements[0]?.state.displayed === false);
await clickUi('proposal-discard');
await clickUi('group-room');
t = shown();
check('Room leads with the Space Setup room, and names both alignments', t.has('import-room') && t.has('tool-align') && t.has('start-over') && !t.has('tool-walls'), [...t].join(' '));
await clickUi('group-measure');
check('Measure offers a distance or one object', shown().has('tool-measure') && shown().has('tool-size') && state(app).tool === 'select');
await clickUi('tool-measure');
check('Distance starts measuring', state(app).tool === 'measure', state(app).tool);
await clickUi('tool-measure');
check('and the same press puts it away', state(app).tool === 'select', state(app).tool);
await clickUi('group-view');
t = shown();
check('View offers display and layouts', t.has('view-layouts') && ['ghost','cutaway','solid'].every(d=>t.has('display-'+d)) && !t.has('tool-walls') && !t.has('import-room'), [...t].join(' '));
check('Hidden objects is absent when the effective plan has no hidden regions',
  !t.has('show-hidden-regions') && dockLayout('#show-hidden-regions').elements[0]?.state.displayed === false);
const before = state(app);
await clickUi('display-cutaway');
const after = state(app);
check('View changes the planned-wall display without editing the plan', after.display === 'cutaway' && before.display !== 'cutaway' && after.walls === before.walls && /^Planned walls: /.test(after.message), after.message);
check('raised View shows confirmation in the wrist status only', /^Planned walls: /.test(dockLayout('#menu-status').elements[0]?.text ?? '') &&
  cli(['browser','run','scripts/check-spatial-polish.mjs']).result.hintToast?.visible === false);
await sleep(3800);
check('transient display confirmation expires back to resting context', !/^Planned walls: /.test(dockLayout('#menu-status').elements[0]?.text ?? ''));
check('View no longer duplicates the Sounds setting',!shown().has('sound-effects'));
const layoutState = () => cli(['browser','run','scripts/seed-layout-variant.mjs']).result;
const startingLayout = layoutState();
await clickUi('view-layouts');
const savedView = layoutState();
check('wrist previews a saved layout without activating it', savedView.shown === 'Headset test layout' &&
  savedView.active === startingLayout.active && savedView.name === startingLayout.name &&
  state(app).activeToolMode === 'inactive' && !shown().has('tool-select'),JSON.stringify(savedView));
await clickUi('layout-compare');
check('Show current reveals the working plan',layoutState().shown===startingLayout.name);
await clickUi('layout-compare');
check('Show saved restores the same choice',layoutState().shown===savedView.shown);
await pinch({ x: .6, y: 1.2, z: -1.02 }, { hold: .4, after: 550 });
const roomView = layoutState();
check('one held room press shows current without switching or changing undo',
  roomView.shown === startingLayout.name && roomView.active === startingLayout.active &&
  roomView.undo === startingLayout.undo && shown().has('layout-copy'));
await pinch({ x: .6, y: 1.2, z: -1.02 });
check('second room press returns to the same saved layout and restores Open',
  layoutState().shown === savedView.shown && shown().has('layout-open'));
await clickUi('layout-done');
const layoutBack = layoutState();
check('Done keeps selection history and restores View', layoutBack.shown===startingLayout.name &&
  layoutBack.undo===startingLayout.undo && shown().has('view-layouts') && !shown().has('layout-open'));
await clickUi('view-layouts');
check('save copy is hidden when looking at a saved plan', !shown().has('layout-copy'));
await clickUi('layout-compare');
check('only current can be copied', shown().has('layout-copy') && !shown().has('layout-open') &&
  !dockLayout('#layout-copy').elements[0]?.state.clipped);
await clickUi('layout-copy');
const copied = layoutState();
check('saving a checkpoint returns to editing with the same undo history', copied.count === startingLayout.count + 1 &&
  copied.active === startingLayout.active && copied.undo === startingLayout.undo && shown().has('view-layouts'), JSON.stringify(copied));
await clickUi('open-settings');
const settingsEntity=cli(['ecs','find'],{namePattern:'^Settings Panel$'}).result.entities[0].entityIndex;
const settingsText=id=>cli(['ui','inspect'],{entityIndex:settingsEntity,selector:'#settings-'+id+'-label'}).result.elements[0]?.text;
const switchX=id=>cli(['ui','inspect'],{entityIndex:settingsEntity,selector:'#settings-'+id+'-thumb'}).result.elements[0]?.layout.relativeCenter?.[0];
check('Settings opens from the top row',state(app).settingsOpen && shown().has('settings-done'));
const switchHit=await aimPanelControl('settings-haptics');
check('unified native pointer targets the Settings switch',switchHit.panel==='settings'&&switchHit.ancestors.includes('settings-haptics'),JSON.stringify(switchHit));
check('settings supports direct finger touch',cli(['ecs','query'],{entityIndex:settingsEntity}).result.components.some(c=>c.componentId==='PokeInteractable'));
for(const [id,label] of [['haptics','Vibration'],['sounds','Sounds'],['depth','Real things in front'],['voice','Read replies aloud'],['camera','Camera photos'],['sharp-text','Sharper text']]){
  const before=switchX(id);
  check('Settings '+id+' uses a concise stable label',settingsText(id)===label);
  await clickUi('settings-'+id);
  const toggled=switchX(id);
  check('Settings '+id+' moves the switch thumb instead of changing its label',Number.isFinite(before)&&Number.isFinite(toggled)&&Math.abs(toggled-before)>8&&settingsText(id)===label);
  await clickUi('settings-'+id);
  check('Settings '+id+' restores the previous switch state',Math.abs(switchX(id)-before)<1);
}
const brightnessBefore=cli(['browser','run','scripts/check-spatial-polish.mjs']).result.sceneBrightness;
const brightnessStep=brightnessBefore<=1.35?1:-1;
await clickUi(brightnessStep===1?'settings-brightness-more':'settings-brightness-less');
const brightnessAfter=cli(['browser','run','scripts/check-spatial-polish.mjs']).result;
check('brightness updates and persists immediately',Math.abs(brightnessAfter.sceneBrightness-(brightnessBefore+brightnessStep*.15))<.001&&settingsText('brightness')===Math.round(brightnessAfter.sceneBrightness*100)+'%');
await clickUi(brightnessStep===1?'settings-brightness-less':'settings-brightness-more');
check('brightness returns to the saved original',cli(['browser','run','scripts/check-spatial-polish.mjs']).result.sceneBrightness===brightnessBefore);
await clickUi('settings-done');
check('Done restores wrist controls',!state(app).settingsOpen && shown().has('group-add'));
await clickUi('group-add');
await clickUi('tool-floors');
cli(['xr','set-transform'],{device:LEFT,position:{x:-.3,y:.9,z:-.15}});
await sleep(500);
check('Add > Floor opens the finish choices for the whole floor',state(app).selectedKind==='floor'&&['fin-0','fin-5','fin-tab-4','fin-describe'].every(id=>targets().some(t=>t.name===id)));
await clickUi('fin-tab-0');
await clickUi('fin-1');
const floor=cli(['browser','run','scripts/check-spatial-polish.mjs']).result;
check('one tap floors every room without naming any',floor.floorFinish==='lvp'&&state(app).showFloorFinishes);
await clickUi('fin-clear');
check('Remove takes it off again',cli(['browser','run','scripts/check-spatial-polish.mjs']).result.floorFinish==='none');
await clickUi('fin-describe');
await sleep(600);
const describeText=workspaceText('#ai-transcript-label');
check('Describe your own opens Ask AI with the sentence started',state(app).workspaceOpen&&/Make the whole floor/.test(describeText??''),describeText);
if(targets().some(t=>t.name==='ai-draft-clear'))await clickUi('ai-draft-clear');
await clickUi('ai-close');
await clickUi('insp-close');
cli(['xr','set-transform'],{device:LEFT,position:{x:-0.1,y:1.3,z:-0.45}});
await sleep(500);
await clickUi('group-add');
await clickUi('group-add');
await clickUi('tool-walls');
check('Wall starts with Done and no empty new run', state(app).tool === 'walls' && !shown().has('finish') && shown().has('tool-done') && shown().has('wall-planned') && shown().has('tool-realwall'), [...shown()].join(' '));
await clickUi('tool-realwall');
check('Real switches to tracing a wall', state(app).tool === 'realwall');
await clickUi('wall-planned');
cli(['xr', 'look-at'], { device: 'headset', target: { x: -0.1, y: 1.35, z: -0.6 } });
await sleep(500);
console.log('screenshot', cli(['browser', 'screenshot']).screenshotPath);
cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.6, z: -2 } });
// Lower the wrist: the dock closes without a resting-hint toast.
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.3, y: 0.9, z: -0.15 } });
await sleep(500);
check('lowering the wrist closes the dock', !shown().has('group-room'));
cli(['xr','set-transform'],{device:LEFT,position:{x:-0.1,y:1.3,z:-0.45}});
await sleep(600);
check('raising the wrist again restores the menu',shown().has('group-room'));
await sleep(1500);
check('raised wrist menu stays visible and interactive after repeated frames',shown().has('group-room')&&dockLayout('#group-room').elements[0]?.state.visible);
await clickUi('group-room');
check('reopened wrist menu accepts input',shown().has('import-room'));
cli(['xr','set-transform'],{device:LEFT,position:{x:-0.3,y:0.9,z:-0.15}});
await sleep(500);
setState(app, 'tool', 'measure');
await sleep(300);
check('the lowered wrist remains closed with the Measure tool', !shown().has('group-room') && /Pinch two points/.test(state(app).message));
// Publish and sample the transient in the same browser command: starting a
// second CLI process can take longer than the 3.5s confirmation lifetime.
const toast = cli(['browser','run','scripts/check-hint-toast.mjs']).result;
check('resting hints stay hidden, but a real confirmation still reaches you', toast.beforeVisible === false && toast.visible === true, JSON.stringify(toast));
const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
