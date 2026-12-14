import { Vector3 } from '@iwsdk/core';
import { EditToolsSystem } from '../src/tools/edit-tools';
import { createPlanSession } from '../src/app/planSession';
import { createAppContext } from '../src/app/context';
import { INCH_M } from '../src/core/units';
import { describe, expect, it } from 'vitest';
import { doorClearances, handlesFor, resizeVolume, volumeBounds } from '../src/core/handles';
import { addOpening, addWallBetween } from '../src/core/ops';
import { createEmptyPlan, HiddenRegionSchema, FixtureSchema } from '../src/core/plan';
import { PlanStore } from '../src/core/store';

describe('handles', () => {
  const s = new PlanStore(createEmptyPlan());
  let wallId = '';
  let doorId = '';
  s.edit('w', (d) => {
    wallId = addWallBetween(d, { x: 0, y: 0 }, { x: 120, y: 0 }, { height: 96, thickness: 4.5 })!;
    doorId = addOpening(d, { wallId, type: 'door', offset: 40, width: 32, height: 80 })!;
  });
  it('gives a wall two corner handles and a slide handle', () => {
    const h = handlesFor(s.plan, 'wall', wallId);
    expect(h.map((x) => x.kind)).toEqual(['node', 'node', 'wall']);
    expect(h[2].x).toBeCloseTo(60);
  });
  it('gives a door a center move handle and resize handles', () => {
    const h = handlesFor(s.plan, 'door', doorId);
    expect(h).toHaveLength(4);
    expect(h[0].x).toBeCloseTo(40);
  });
  it('nothing for missing or other selections', () => {
    expect(handlesFor(s.plan, 'wall', 'nope')).toEqual([]);
    expect(handlesFor(s.plan, 'room', wallId)).toEqual([]);
  });
  it('door clearances to the wall ends', () => {
    expect(doorClearances(s.plan, doorId)).toEqual({ fromA: 24, fromB: 64 });
  });
});

it('provides a move orb, four rotated face-center handles, four corners, a top and a turn handle for unlocked boxes and regions',()=>{
 const plan=createEmptyPlan();plan.fixtures.push(FixtureSchema.parse({id:'box',kind:'real',category:'table',shape:'box',source:'scan',x:10,y:20,z:0,yaw:Math.PI/2,width:40,depth:20,height:30,attachment:{kind:'floor'}}));
 plan.hiddenRegions.push(HiddenRegionSchema.parse({id:'region',label:'Hide',x:10,y:20,z:0,yaw:Math.PI/2,width:40,depth:20,height:30}));
 for(const [kind,id,region] of [['fixture','box',false],['hidden-region','region',true]] as const){
  const handles=handlesFor(plan,kind,id);expect(handles).toHaveLength(11);
  const move=handles.find(h=>h.kind==='object-move')!;
  expect(move).toMatchObject({target:region?'region':'fixture',id,x:10,y:20,z:15});
  const faces=handles.filter(h=>h.kind==='volume-resize'&&Math.abs(h.sx)+Math.abs(h.sy)+Number(h.top)===1);expect(faces).toHaveLength(5);
  expect(handles.filter(h=>h.kind==='volume-resize'&&h.sx!==0&&h.sy!==0)).toHaveLength(4);
  expect(handles.filter(h=>h.kind==='volume-rotate')).toHaveLength(1);
  const edge=handles.find(h=>h.kind==='volume-resize'&&h.sx===1&&h.sy===0)!;
  expect(edge.x).toBeCloseTo(10);expect(edge.y).toBeCloseTo(40);
  if(edge.kind!=='volume-resize')throw Error('missing resize handle');
  const bounds=volumeBounds(plan,id,region)!;
  const resized=resizeVolume(bounds,edge,37,12,99,region);
  expect(resized.width).toBe(52);expect(resized.y).toBeCloseTo(26);expect(resized.depth).toBe(20);
  const top=handles.find(h=>h.kind==='volume-resize'&&h.top)!;
  if(top.kind!=='volume-resize')throw Error('missing top');
  expect(resizeVolume(bounds,top,0,0,10,region)).toMatchObject({height:40,z:0,width:40});
 }
 plan.fixtures[0].locked=true;plan.hiddenRegions[0].locked=true;
 expect(handlesFor(plan,'fixture','box')).toEqual([]);expect(handlesFor(plan,'hidden-region','region')).toEqual([]);
});

it('commits fixture width and hidden-region height drags through EditToolsSystem',()=>{
 const session=createPlanSession({storage:null});createAppContext(session);
 try{
  session.store.edit('seed',d=>{
   d.fixtures.push(FixtureSchema.parse({id:'box',kind:'real',category:'table',shape:'box',source:'scan',x:10,y:20,z:0,yaw:0,width:40,depth:20,height:30,attachment:{kind:'floor'}}));
   d.hiddenRegions.push(HiddenRegionSchema.parse({id:'region',label:'Hide',x:10,y:20,z:0,width:40,depth:20,height:30}));
  });
  // Drive the actual drag handlers with deterministic controller samples.
  const system=Object.create(EditToolsSystem.prototype) as any;
  system.held3=new Vector3();system.reachTo=()=>1;
  const app={setValue:()=>{}};
  const drag=(kind:string,id:string,top:boolean,dx:number,dz:number)=>{
   const h=handlesFor(session.store.plan,kind,id).find(v=>v.kind==='volume-resize'&&(top?v.top:v.sx===1&&v.sy===0))!;
   system.heldPoint=()=>{system.held3.y=h.z*INCH_M;return {x:h.x,y:h.y};};
   system.beginDrag(h);
   system.heldPoint=()=>{system.held3.y=(h.z+dz)*INCH_M;return {x:h.x+dx,y:h.y};};
   system.continueVolumeResize(app,system.drag);
   session.store.end();
  };
  drag('fixture','box',false,12,0);
  expect(session.store.plan.fixtures[0]).toMatchObject({width:52,x:16,depth:20,height:30});
  drag('hidden-region','region',true,0,10);
  expect(session.store.plan.hiddenRegions[0]).toMatchObject({height:40,z:0,width:40});
 }finally{session.dispose();}
});

it('uses the same stick rotation and push/pull for hidden and fixture boxes',()=>{
 const system=Object.create(EditToolsSystem.prototype) as any;system.dt=1/72;system.held3=new Vector3();system.input={gamepads:{right:{getAxesValues:()=>({x:.8,y:.8}),getAxesEnteringLeft:()=>false,getAxesEnteringRight:()=>false}}};
 const base={kind:'fixture',shape:'box',yaw:0,rotated:false,extra:0,reach:1};const a={...base,region:false},b={...base,region:true};
 system.dragStick(a);system.dragStick(b);expect(a.yaw).not.toBe(0);expect(a.extra).not.toBe(0);expect(a.yaw).toBe(b.yaw);expect(a.extra).toBe(b.extra);
});
