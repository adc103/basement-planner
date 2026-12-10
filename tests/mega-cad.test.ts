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
  expect(supportsPanelLayers({enabledFeatures:['layers'],renderState:{baseLayer:null,layers:[]}} as unknown as XRSession,{createQuadLayer(){}})).toBe(false);
  expect(nativePanelGripPriority(true,false)).toBe(true);
  expect(nativePanelGripPriority(false,true)).toBe(true);
  expect(nativePanelGripPriority(false,false)).toBe(false);
});
