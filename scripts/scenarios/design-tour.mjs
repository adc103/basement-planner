// Present the working plan without an AI proposal or a saved layout.
import { cli, clickUi, enterXR, ensureSession, errorsSinceReload, freshApp, makeChecker, pinch, setState, sleep, state, targets, LEFT } from '../lib.mjs';
const { check, failed } = makeChecker();
await ensureSession();
const app = await freshApp();
setState(app, 'demoRequested', true);
await sleep(500);
await enterXR();
setState(app, 'roomSetup', 'done');
setState(app, 'tool', 'select');
setState(app, 'display', 'cutaway');
setState(app, 'showPlanWalls', false);
setState(app, 'showFloorFinishes', false);
const wrist = async up => {
  cli(['xr','set-transform'], { device: LEFT, position: up ? { x: -.1, y: 1.3, z: -.45 } : { x: -.3, y: .9, z: -.15 } });
  await sleep(650);
};
const view = () => cli(['browser','run','scripts/check-spatial-polish.mjs']).result;
const has = name => targets().some(t => t.name === name);
await wrist(true);
await clickUi('group-view');
const before = view();
check('editor starts with planned walls hidden', before.planVisible && !before.plannedWalls?.visible);
await clickUi('view-tour');
const design = view();
check('walkthrough renders the design with editing controls hidden', state(app).tourView === 'design' &&
  state(app).activeToolMode === 'inactive' && design.plannedWalls?.visible && has('tour-done') && !has('undo'),
  JSON.stringify([state(app).tourView, design.plannedWalls]));
await wrist(false);
const target = { x: .6, y: 1.2, z: -1.02 };
await pinch(target, { hold: .55, after: 750 });
check('one held press hides the plan without losing placement', state(app).tourView === 'room' && !view().planVisible &&
  state(app).roomLock === 'placed', state(app).roomLock);
await pinch(target);
check('second press restores the design', state(app).tourView === 'design' && view().plannedWalls?.visible);
await wrist(true);
await clickUi('tour-toggle');
check('wrist toggle switches only once', state(app).tourView === 'room' && !view().planVisible);
await clickUi('tour-done');
const after = view();
const s = state(app);
check('Done restores the editor even from the real room', !s.tourView && s.tool === 'select' && after.planVisible &&
  !after.plannedWalls?.visible && s.display === 'cutaway' && !s.showFloorFinishes && !s.showPlanWalls && has('view-layouts'));
check('walkthrough preserves the plan and history', after.undoLabel === before.undoLabel && after.revision === before.revision);
const errors = errorsSinceReload();
check('no console errors', !errors.length, errors.join(' | '));
process.exit(failed() ? 1 : 0);
