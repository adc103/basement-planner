// Measure along a planned wall, remove that measurement, then (where neither
// Space Setup nor a scan knows the wall: the two-pinch fallback) trace a real
// wall on one side of a doorway and add the door past its end.
import { orbs, aim, cli, RIGHT, clickUi, enterXR, ensureSession, errorsSinceReload, freshApp, makeChecker, pinch, setState, sleep, state } from '../lib.mjs';

const { check, failed } = makeChecker();
await ensureSession();
const app = await freshApp();
setState(app, 'demoRequested', true);
await sleep(500);
await enterXR();

// The demo's nearest wall runs across the view 1 m ahead (z = -1.02).
setState(app, 'tool', 'measure');
await pinch({ x: -0.5, y: 1.0, z: -1.02 });
await pinch({ x: 0.5, y: 1.0, z: -1.02 });
let msg = state(app).message;
check('measures between points on a planned wall', /Measured 3' 3/.test(msg), msg);
await pinch({ x: 0, y: 1.0, z: -1.02 });
msg = state(app).message;
check('pinching a measurement removes it', /removed/.test(msg), msg);

// The same saved line is selectable from the neutral tool and deletable in the inspector.
await pinch({ x: -0.5, y: 1.0, z: -1.02 });
await pinch({ x: 0.5, y: 1.0, z: -1.02 });
setState(app, 'tool', 'select');
await pinch({ x: 0, y: 1.0, z: -1.02 });
check('saved tape is selectable with no placement tool', state(app).selectedKind === 'measure', state(app).selectedKind);
await clickUi('insp-delete');
check('inspector deletes the saved measurement', state(app).selectedKind === 'none' && /Deleted/.test(state(app).message));

// The door body itself is selectable and draggable, not just its handles.
const spatial=()=>cli(['browser','run','scripts/check-spatial-polish.mjs']).result;
const body={x:1.524,y:1.3,z:-1.02};
await aim(body);
check('door body has ribbon and surface dot',spatial().hover?.visible&&spatial().pointer?.visible);
await pinch(body);
check('door body selects the opening',state(app).selectedKind==='door');
const initial=Number(state(app).selectionInfo.split('@')[1]);
// Selected: the door's move orb (its center) slides it; the body itself only selects.
const doorOrb=orbs().find(o=>o.kind==='aperture:move');
check('a selected door has a move orb at its center',!!doorOrb&&Math.abs(doorOrb.x-body.x)<.02,JSON.stringify(orbs()));
await aim(doorOrb);await sleep(500);
cli(['xr','set-select-value'],{device:RIGHT,value:1});
await sleep(450);
await aim({x:doorOrb.x+.25,y:doorOrb.y,z:doorOrb.z});
await sleep(650);
const mid=Number(state(app).selectionInfo.split('@')[1]);
check('opening moves before release while select is held', Math.abs(mid-initial)>3,`${initial} -> ${mid}`);
cli(['xr','set-select-value'],{device:RIGHT,value:0});
await sleep(350);
await clickUi('door-width');
for(const key of ['k3','kft','k6','kok']) await clickUi(key);
const inspector=cli(['ecs','find'],{namePattern:'^inspector$'}).result.entities[0].entityIndex;
const label=cli(['ui','inspect'],{entityIndex:inspector,selector:'#door-width-label'}).result.elements[0]?.text;
check('door keypad accepts 3 feet 6 inches',label?.includes("3' 6"),label);
const control = id => cli(['ui','inspect'],{entityIndex:inspector,selector:'#'+id}).result.elements[0];
check('compact door exposes sizing and swing without conversion controls',
  ['door-height-val','door-center','door-flip','door-swing'].every(id => control(id).state.visible && !control(id).state.clipped) &&
  !control('door-type').state.visible && !control('door-width-more').state.visible);
await clickUi('structure-details');
check('expanded door restores width steps and conversion',control('door-width-more').state.visible && control('door-type').state.visible && control('insp-center-wall').state.visible);
await clickUi('structure-details');
await clickUi('door-center');
check('Center on wall confirms the opening placement',/Centered on wall/.test(state(app).message));
await clickUi('insp-close');

// Real room: start empty so the ray reaches the emulated room's walls, and
// leave Space Setup out so the tools fall back to two pinches.
setState(app, 'resetRequested', true);
setState(app, 'spaceSetupIgnored', true);
setState(app, 'captureClearRequested', true); // no scan either
await sleep(400);
setState(app, 'tool', 'realwall');
await sleep(300);
check('with no scan and no Quest room, Real wall says to pinch both ends', /near one end, then near its other end/.test(state(app).message), state(app).message);
// The emulated room's front wall is 3.4 m ahead.
await pinch({ x: -1.6, y: 1.3, z: -3.4 });
await pinch({ x: -0.2, y: 1.3, z: -3.4 });
msg = state(app).message;
check('traced a real wall', /Real wall added: 4' 7/.test(msg), msg);
setState(app, 'tool', 'realdoor');
await sleep(300);
check('and Real door to pinch both sides', /just beside the doorway, then just past its other side/.test(state(app).message), state(app).message);
await pinch({ x: -0.15, y: 1.3, z: -3.4 });
await pinch({ x: 0.66, y: 1.3, z: -3.4 });
msg = state(app).message;
check('real door added past the end of a traced wall', /Real door added/.test(msg), msg);
// A real-wall cutout is now a unified ribbon target.
setState(app,'tool','cutout');
await pinch({x:-1.45,y:.65,z:-3.4});
await pinch({x:-1.05,y:1.1,z:-3.4});
setState(app,'tool','select');
await aim({x:-1.25,y:.85,z:-3.4});
const cutHover=spatial();
check('cutout body uses the same ribbon and dot',cutHover.hover?.visible&&cutHover.pointer?.visible);
await pinch({x:-1.25,y:.85,z:-3.4});
check('cutout body selects the aperture',state(app).selectedKind==='cutout');
await clickUi('cutout-color');
const inspectorEntity=cli(['ecs','find'],{namePattern:'^inspector$'}).result.entities[0].entityIndex;
check('cutout outline can be recolored in the inspector',cli(['ui','inspect'],{entityIndex:inspectorEntity,selector:'#cutout-color-label'}).result.elements[0]?.text==='Outline: Blue');
await clickUi('insp-close');
setState(app,'cutoutShape','free');setState(app,'tool','cutout');
for(const p of [{x:-.9,y:.45},{x:-.35,y:.45},{x:-.28,y:.95},{x:-.58,y:1.5},{x:-.92,y:1.08},{x:-.9,y:.45}])await pinch({...p,z:-3.4});
setState(app,'tool','select');
await pinch({x:-.57,y:.85,z:-3.4});
const free=spatial(),polygon=free.cutouts.find(c=>c.id===state(app).selectedId);
check('freehand cutout exposes individually draggable vertices and center',polygon?.points.length===5&&free.handles.length===6);
if(polygon?.points.length===5&&free.handles.length===6){
  const [x,y,z]=free.handles[3];
  await aim({x,y,z});cli(['xr','set-select-value'],{device:RIGHT,value:1});await sleep(450);
  await aim({x:x-.12,y:y+.15,z});await sleep(500);
  cli(['xr','set-select-value'],{device:RIGHT,value:0});await sleep(350);
  const changed=spatial().cutouts.find(c=>c.id===polygon.id);
  check('dragging one vertex changes only that vertex',changed?.points.length===5&&changed.points.filter((p,i)=>Math.hypot(p.u-polygon.points[i].u,p.v-polygon.points[i].v)>.15).length===1);
}
setState(app, 'spaceSetupIgnored', false);
const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
