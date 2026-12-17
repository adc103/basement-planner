import { it, expect } from 'vitest';
import { createPlanSession } from '../src/app/planSession';
import { addWallBetween, addOpening, addCutout, moveCutoutVertex, duplicateItem, centerItemOnWall, nearestParallelWall, cutoutBounds } from '../src/core/ops';
import { slideWallTo } from '../src/core/slide';
import { parseAIResponse } from '../src/ai/service';
import { supportsPanelLayers } from '../src/ui/native-panel-layers';
import { nativePanelGripPriority } from '../src/input/interaction-router';

it('edits freehand vertices transactionally and refuses invalid polygons',()=>{
  const {store}=createPlanSession({storage:null});
  let wall='',cut='';
  store.edit('setup',d=>{
    wall=addWallBetween(d,{x:0,y:0},{x:200,y:0},{kind:'existing',height:96,thickness:4})!;
    cut=addCutout(d,wall,[{u:10,v:10},{u:40,v:10},{u:50,v:30},{u:40,v:50},{u:10,v:50}])!;
  });
  expect(store.edit('vertex',d=>moveCutoutVertex(d,cut,0,-4,10.2))).toBe(true);
  expect(store.plan.cutouts[0].points[0]).toEqual({u:0,v:10});
  expect(store.edit('crossing',d=>moveCutoutVertex(d,cut,0,49,40,0))).toBe(false);
  store.undo();expect(store.plan.cutouts[0].points[0].u).toBe(10);
  store.redo();expect(store.plan.cutouts[0].points[0].u).toBe(0);
});
it('duplicates and centers items and slides to exact clear gap',()=>{
  const {store}=createPlanSession({storage:null});
  let wall='',door='';
  store.edit('setup',d=>{
    wall=addWallBetween(d,{x:0,y:0},{x:200,y:0},{kind:'existing',height:96,thickness:4})!;
    addWallBetween(d,{x:0,y:80},{x:200,y:80},{kind:'new',height:96,thickness:4});
    door=addOpening(d,{wallId:wall,type:'door',offset:30,width:30,height:80})!;
  });
  expect(store.edit('center',d=>centerItemOnWall(d,'door',door))).toBe(true);
  expect(store.plan.openings[0].offset).toBe(100);
  expect(typeof store.edit('duplicate',d=>duplicateItem(d,'door',door))).toBe('string');
  expect(store.plan.openings[1].width).toBe(30);
  store.undo();expect(store.plan.openings.length).toBe(1);
  const gap=nearestParallelWall(store.plan,wall)!;
  expect(gap.gap).toBe(76);
  expect(slideWallTo(store,wall,gap.normal,0,gap.gap-60)).toBe(16);
  expect(nearestParallelWall(store.plan,wall)?.gap).toBe(60);
  const response=parseAIResponse(JSON.stringify({reply:'Look here',focus:[{kind:'wall',id:wall,label:'Real wall'},{kind:'wall',id:'unknown'},{kind:'bad',id:wall}]}),store.plan);
  expect(response.result?.focus).toEqual([{kind:'wall',id:wall,label:'Real wall'}]);
});
it('requires real WebXR layer capability and prioritizes routed or native grabs',()=>{
  expect(supportsPanelLayers(null,null)).toBe(false);
  expect(supportsPanelLayers({enabledFeatures:['layers'],renderState:{baseLayer:null,layers:[{}]}} as unknown as XRSession,{createQuadLayer(){}})).toBe(true);
  expect(supportsPanelLayers({enabledFeatures:['layers'],renderState:{baseLayer:null,layers:[]}} as unknown as XRSession,{createQuadLayer(){}})).toBe(false);
  expect(nativePanelGripPriority(true,false)).toBe(true);
  expect(nativePanelGripPriority(false,true)).toBe(true);
  expect(nativePanelGripPriority(false,false)).toBe(false);
});

import { handlesFor } from '../src/core/handles';
import { dragClearanceWarning } from '../src/core/takeoff';
import { placeFixture } from '../src/core/ops';

it('exposes each freehand vertex and rejects a collapsing outline',()=>{
  const {store}=createPlanSession({storage:null});
  let wall='',cut='';
  store.edit('setup',d=>{
    wall=addWallBetween(d,{x:0,y:0},{x:100,y:0},{kind:'existing',height:96,thickness:4})!;
    cut=addCutout(d,wall,[{u:2,v:2},{u:10,v:2},{u:11,v:2.5},{u:10,v:3},{u:2,v:6}])!;
  });
  const handles=handlesFor(store.plan,'cutout',cut);
  expect(handles.filter(h=>h.kind==='cutout-vertex')).toHaveLength(5);
  expect(handles.filter(h=>h.kind==='aperture')).toHaveLength(1);
  expect(store.edit('collapse',d=>moveCutoutVertex(d,cut,4,2,2.1,0))).toBe(false);
  expect(store.edit('lock',d=>{d.cutouts[0]!.locked=true;})).toBeUndefined();
  expect(store.edit('locked vertex',d=>moveCutoutVertex(d,cut,0,5,2))).toBe(false);
});
it('reports a narrow clear gap and a fixture blocking a door swing',()=>{
  const {store}=createPlanSession({storage:null});
  let wall='',door='',fixture='';
  store.edit('setup',d=>{
    wall=addWallBetween(d,{x:0,y:0},{x:200,y:0},{height:96,thickness:4})!;
    addWallBetween(d,{x:0,y:-32},{x:200,y:-32},{height:96,thickness:4});
    door=addOpening(d,{wallId:wall,type:'door',offset:60,width:32,height:80,swing:'left',hinge:'a'})!;
    fixture=placeFixture(d,{kind:'new',shape:'box',category:'table',x:55,y:12,z:0,width:24,depth:16,height:30,attachment:{kind:'floor'}});
  });
  expect(dragClearanceWarning(store.plan,'wall',wall)).toContain('28" hallway');
  expect(dragClearanceWarning(store.plan,'fixture',fixture)).toBe('Door swing blocked');
  expect(dragClearanceWarning(store.plan,'door',door)).toBe('Door swing blocked');
});
it('duplicates a fixture and a cutout without losing their editable properties and respects locks',()=>{
  const {store}=createPlanSession({storage:null});
  let wall='',fixture='',cut='';
  store.edit('setup',d=>{
    wall=addWallBetween(d,{x:0,y:0},{x:200,y:0},{kind:'existing',height:96,thickness:4})!;
    fixture=placeFixture(d,{kind:'new',shape:'box',category:'table',label:'Side table',x:30,y:40,z:0,width:24,depth:18,height:30,yaw:.4,attachment:{kind:'floor'}});
    cut=addCutout(d,wall,[{u:10,v:10},{u:30,v:10},{u:30,v:30},{u:10,v:30}])!;
    d.cutouts[0].color='#4d9fff';
  });
  const f=store.edit('duplicate fixture',d=>duplicateItem(d,'fixture',fixture));
  expect(store.plan.fixtures.find(x=>x.id===f)).toMatchObject({label:'Side table',x:60,y:40,width:24,depth:18,height:30,yaw:.4});
  const c=store.edit('duplicate cutout',d=>duplicateItem(d,'cutout',cut));
  const copy=store.plan.cutouts.find(x=>x.id===c)!;
  expect(copy.color).toBe(store.plan.cutouts[0].color);
  expect(cutoutBounds(copy)).toMatchObject({width:20,height:20});
  expect(store.edit('center',d=>centerItemOnWall(d,'cutout',c!))).toBe(true);
  expect(cutoutBounds(store.plan.cutouts.find(x=>x.id===c)!)).toMatchObject({u:90,width:20});
  store.edit('lock',d=>{d.fixtures[0].locked=true;});
  expect(store.edit('locked duplicate',d=>duplicateItem(d,'fixture',fixture))).toBeNull();
});

import { SpatialAIPresence } from '../src/ui/spatial-ai-presence';
import { IDENTITY } from '../src/core/alignment';

it('shows new focus targets on the same plan after the initial empty update and clears on tap',()=>{
  const {store,review}=createPlanSession({storage:null});let wall='';
  store.edit('wall',d=>{wall=addWallBetween(d,{x:0,y:0},{x:100,y:0},{height:96,thickness:4})!;});
  const ctx={font:'',fillStyle:'',strokeStyle:'',lineWidth:0,textBaseline:'',measureText:()=>({width:130}),clearRect(){},beginPath(){},roundRect(){},fill(){},stroke(){},fillText(){}};
  const doc={createElement:()=>({width:0,height:0,getContext:()=>ctx})} as unknown as Document;
  const presence=new SpatialAIPresence(doc);
  const update=()=>presence.update(store.plan,review,IDENTITY,true,'',false,0);
  try{
    update();
    presence.setFocus([{kind:'wall',id:wall,label:'Real wall'}],store.plan);
    update();
    expect(presence.root.getObjectByName('AI focus 0')?.visible).toBe(true);
    presence.clearFocus();update();
    expect(presence.root.getObjectByName('AI focus 0')?.visible).toBe(false);
    const guide = () => presence.setFocus([{kind:'wall',id:wall,guide:'length'}],store.plan);
    const mesh=presence.root.getObjectByName('AI focus 0')!;
    guide();
    update();
    presence.update(store.plan,review,{tx:2,tz:3,theta:.5},true,'',false,300);
    expect(mesh.visible).toBe(true);
    expect(mesh.position.toArray()).toEqual([2,0,3]);
    expect(mesh.rotation.y).toBeCloseTo(-.5);
    presence.update(store.plan,review,IDENTITY,true,'',false,12001);
    expect(mesh.visible).toBe(false);
    guide();
    update();
    store.edit('raise',d=>{d.walls[0].height=108;});
    update();
    expect(mesh.visible).toBe(false);
    guide();
    presence.update(store.plan,review,IDENTITY,true,'',true,0);
    expect(mesh.visible).toBe(false);
    presence.setFocus([{kind:'wall',id:wall}],store.plan);
    update();
    expect(mesh.visible).toBe(true);
    expect(mesh.rotation.y).toBe(0);
  }finally{presence.dispose();}
});

it('shows the actual review decision even for the last dropped item and retires it on timeout or discard',()=>{
  const {store,review}=createPlanSession({storage:null});
  let text='';
  const ctx={measureText:()=>({width:130}),clearRect(){},beginPath(){},roundRect(){},fill(){},stroke(){},fillText(value:string){text=value;}};
  const doc={createElement:()=>({width:0,height:0,getContext:()=>ctx})} as unknown as Document;
  const presence=new SpatialAIPresence(doc);
  const unsubscribe=review.subscribe(()=>presence.syncReview(store.plan,review));
  const badge=presence.root.getObjectByName('DimensionHUD-5')!;
  const update=(now:number)=>presence.update(store.plan,review,IDENTITY,true,'',false,now);
  try {
    review.propose(store.plan,{summary:'Wall',changes:[{kind:'addWall',a:{x:0,y:0},b:{x:100,y:0}}]});
    update(0);
    expect(text).toBe('After · Planned wall');
    const height=badge.position.y;
    update(300);
    expect(badge.position.y).toBeGreaterThan(height);
    review.previewCompareMode='before';
    update(400);
    expect(text).toBe('Before · No wall');
    const previous=review.previewPlan!, target=review.changeTarget(0)!;
    review.toggleChange(store.plan,0,false);
    const empty=review.previewPlan!;
    presence.showDecision(store.plan,previous,empty,target,false,500);
    update(501);
    expect(text).toBe('Dropped · wall change');
    expect(badge.visible).toBe(true);
    update(2400);
    expect(badge.visible).toBe(false);
    review.toggleChange(store.plan,0,true);
    presence.showDecision(store.plan,empty,review.previewPlan!,review.changeTarget(0)!,true,2500);
    update(2501);
    expect(text).toBe('Kept · wall change');
    review.discard();
    update(2502);
    expect(badge.visible).toBe(false);
  } finally { unsubscribe(); presence.dispose(); }
});
