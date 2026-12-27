import {expect,it} from 'vitest';
import {createEmptyPlan,PlanSchema} from '../src/core/plan';
import {fixturesFromScan,reconcileScanFixtures} from '../src/core/roomScan';
import {sameLayout,uniqueRoomFit} from '../src/core/physical-memory';
import {deleteFixture,updateFixture} from '../src/core/ops';
import {PlanStore} from '../src/core/store';
import {RoomLock} from '../src/plan/room-lock';
import {buildAIContext} from '../src/core/aiContext';
import {saveSpans} from '../src/ui/room-assistant';
import {MeasurementEdit,measurementPath} from '../src/core/measurement';

function table(x:number,width=48) {
  const corners=[0,30].flatMap(z=>[[x,0],[x+width,0],[x+width,24],[x,24]].map(([x,y])=>({p:{x,y},z})));
  return fixturesFromScan(createEmptyPlan(),[{label:'table',corners}])[0];
}
function room(...xs:number[]){
  const p=createEmptyPlan();
  p.fixtures=reconcileScanFixtures(p,xs.map(x=>table(x)));
  return p;
}
it('preserves identity and corrections through a move, missing scan, reload and return',()=>{
  const plan=room(0),id=plan.fixtures[0].id;
  updateFixture(plan,id,{width:50,x:25,label:'Work table'});
  plan.fixtures=reconcileScanFixtures(plan,[]);
  const copy=PlanSchema.parse(JSON.parse(JSON.stringify(plan)));
  expect(buildAIContext(copy,[],null).fixtures[0].physicalStatus).toBe('last known');
  copy.fixtures=reconcileScanFixtures(copy,[table(100)]);
  expect(copy.fixtures).toHaveLength(1);
  expect(copy.fixtures[0]).toMatchObject({id,label:'Work table',width:50,x:125,observation:{x:124,state:'seen'}});
  expect(reconcileScanFixtures(copy,[table(100)])).toEqual(copy.fixtures);
});
it('holds two indistinguishable moves and matches once a stationary object returns',()=>{
  const plan=room(0,60);
  plan.fixtures=reconcileScanFixtures(plan,[table(200),table(360)]);
  expect(plan.fixtures).toHaveLength(2);
  expect(plan.fixtures.every(f=>f.observation?.state==='ambiguous')).toBe(true);
  const moved=reconcileScanFixtures(plan,[table(200),table(1)]);
  expect(moved.map(f=>f.x)).toEqual([25,224]);
});
it('keeps a locked fixture in place and ignores a deleted object despite scan jitter',()=>{
  const plan=room(0,60);
  plan.fixtures[0].locked=true;
  deleteFixture(plan,plan.fixtures[1].id);
  const next=reconcileScanFixtures(plan,[table(100),table(61)]);
  expect(next).toHaveLength(1);
  expect(next[0]).toMatchObject({locked:true,x:24,observation:{x:124}});
});
it('reuses pre-import identity, retains saved corrections and keeps manual undo independent',()=>{
  const plan=room(0);
  const id=plan.fixtures[0].id;
  plan.roomMemory={objects:plan.fixtures,walls:[]};
  plan.fixtures=[];
  const measurement=measurementPath([{x:0,y:0,z:30},{x:48,y:0,z:30},{x:48,y:24,z:30},{x:0,y:24,z:30}],true)!;
  measurement.subject='Office table';
  const edit=new MeasurementEdit(measurement);
  edit.move(0,{x:1,y:0,z:30});
  expect(saveSpans(plan,edit.context())).toBe(id);
  plan.fixtures=reconcileScanFixtures(plan,[table(1)]);
  delete plan.roomMemory;
  const store=new PlanStore(PlanSchema.parse(plan));
  store.edit('Rename',p=>updateFixture(p,id,{label:'Mine'}));
  store.refreshScanFixtures(p=>reconcileScanFixtures(p,[table(120)]));
  expect(store.plan.fixtures[0].label).toBe('Mine');
  store.undo();
  expect(store.plan.fixtures[0]).toMatchObject({x:144,id,label:'table'});
  store.redo();
  expect(store.plan.measures[0]).toMatchObject({subject:'Office table',adjusted:true,physicalId:id,truth:null});
});
it('requires matching room structure and rejects partial or ambiguous anchor recovery',()=>{
  const walls=[0,50,90,120].map(x=>({a:{x,y:0},b:{x,y:40}}));
  expect(sameLayout(walls,walls.map(w=>({a:w.b,b:w.a})).reverse())).toBe(true);
  expect(sameLayout(walls,walls.slice(1))).toBe(false);
  const fit={rms:.012,pairs:500,matched:.92,covered:.98};
  expect(uniqueRoomFit(fit,0)).toBe(true);
  expect(uniqueRoomFit(fit,1)).toBe(false);
  expect(uniqueRoomFit({...fit,covered:.4},0)).toBe(false);
});
it('does not anchor remembered furniture at an arbitrary origin when the handle disappears',()=>{
  const lock=new RoomLock({readHandle:()=>null,writeHandle:()=>{},now:()=>0,say:()=>{},log:()=>{},needsRoomMatch:()=>true});
  lock.planChanged('existing');
  lock.sessionStarted({});
  lock.floorSpaceReady();
  lock.frame(()=>null,()=>{throw Error('premature anchor');});
  expect(lock.status).toBe('lost');
  expect(lock.ready).toBe(false);
});

it('keeps adjusted outlines across routine photos and reapplies them only to a matching moved top',async()=>{
  const {ObjectMemory}=await import('../src/core/object-memory');
  const plan=room(0);
  let data='';
  const cache={getItem:()=>data||null,setItem:(_:string,s:string)=>{data=s;},removeItem:()=>{data='';}};
  const memory=new ObjectMemory(cache,'plan',()=>plan);
  function reading(x:number){
    const shape=measurementPath([{x,y:0,z:30},{x:x+48,y:0,z:30},{x:x+48,y:24,z:30},{x,y:24,z:30}],true)!;
    shape.subject='desk';
    return new MeasurementEdit(shape);
  }
  const edit=reading(0);
  edit.move(0,{x:1,y:0,z:30});
  memory.remember(edit);
  for(let i=1;i<=7;i++)memory.remember(reading(i*200));
  plan.fixtures=reconcileScanFixtures(plan,[table(90)]);
  const fresh=reading(90);
  const next=new ObjectMemory(cache,'plan',()=>plan);
  expect(next.restore(fresh)).toBe(true);
  expect(fresh.shape.points[0].x).toBe(91);
  expect(next.restore(reading(130))).toBe(false);
});

it('migrates an edited pre-memory box without snapping it back to the scan',()=>{
  const plan=createEmptyPlan();
  plan.fixtures=[table(0)];
  const id=plan.fixtures[0].id;
  updateFixture(plan,id,{x:28,y:15,width:53});
  plan.fixtures=reconcileScanFixtures(plan,[table(0)]);
  expect(plan.fixtures[0]).toMatchObject({id,x:28,y:15,width:53,observation:{x:24}});
  expect(reconcileScanFixtures(plan,[table(50)])[0]).toMatchObject({id,x:78,y:15,width:53});
});
