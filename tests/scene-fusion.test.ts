import {expect,it} from 'vitest';
import {boxAxes,describeScene, fuseScene} from '../src/core/scene-fusion';
import {IDENTITY} from '../src/core/alignment';
import {inspectSpace} from '../src/core/ai-neighborhood';
import {boxFixture, createEmptyPlan} from '../src/core/plan';
import {buildAIContext} from '../src/core/aiContext';
import {regionForFixture} from '../src/core/hidden-regions';
import {INCH_M} from '../src/core/units';

const face=(height:number)=>[[0,0],[48,0],[48,12],[0,12]].map(([x,z])=>({x:x*INCH_M,y:height*INCH_M,z:z*INCH_M}));
const top=face(60);
const shelf={label:'shelf',points:[...top,top[0]].reverse()};
const box={label:'',top,bottom:face(0)};
const floor={label:'floor',points:face(0)};

it('preserves horizontal dimensions for both Y-up and Quest Z-up mesh poses',()=>{
  expect(boxAxes([1,0,0,0,0,0,-1,0,0,1,0,0])).toEqual([0,1,2]);
  expect(boxAxes([1,0,0,0,0,1,0,0,0,0,1,0])).toEqual([0,2,1]);
});
it('joins one surface to one box, even with duplicate reports, and resolves its top by ID',()=>{
  const objects=describeScene([shelf,floor,shelf],[box,box],IDENTITY,[10,6,66]);
  expect(objects).toHaveLength(1);
  const [o]=objects;
  expect(o).toMatchObject({label:'shelf',source:'plane+mesh',sameFloorAsViewer:true});
  expect(o.size.map(Math.round)).toEqual([48,12,60]);
  const result=inspectSpace(createEmptyPlan(),{marks:[],detectedObjects:objects},{from:{kind:'scan',id:o.id}});
  expect(result.from.z).toBeCloseTo(60);
  expect(result.scanCenters[0].footprintGapIn).toBe(0);
});
it('rejects ambiguous or stale associations and keeps unsupported surfaces flat',()=>{
  expect(fuseScene([shelf,{...shelf,label:'table'}],[box])).toEqual([]);
  expect(fuseScene([shelf],[box,{...box,bottom:face(10)}])).toEqual([]);
  expect(fuseScene([shelf],[{...box,label:'desk'}]).map(b=>b.label)).toEqual(['desk']);
  const [o]=describeScene([shelf],[{...box,top:face(55)}],IDENTITY);
  expect(o.source).toBe('plane');
  expect(o.size[2]).toBe(0);
  expect(fuseScene([floor],[box])).toEqual([]);
});
it('links an imported rotated shelf and honors its hidden footprint',()=>{
  const plan=createEmptyPlan();
  const [o]=describeScene([shelf],[box],{...IDENTITY,theta:.7});
  const f=boxFixture({id:'existing',label:'shelf',category:'shelf',source:'scan',kind:'real',locked:false},
    o.footprint!,0,60,o.yaw);
  plan.fixtures.push(f);
  const context=()=>buildAIContext(plan,[],null,null,[o]).detectedObjects;
  expect(context()?.[0].fixtureId).toBe(f.id);
  plan.hiddenRegions.push(regionForFixture(plan,f)!);
  expect(context()).toEqual([]);
});

it('links floor-relative fixtures without moving the physical top',()=>{
  const plan=createEmptyPlan();
  const [o]=describeScene([{label:'floor',points:face(-1.5)},{label:'shelf',points:face(58.5)}],
    [{label:'',top:face(58.5),bottom:face(-1.5)}],IDENTITY);
  plan.fixtures.push(boxFixture({id:'room-shelf',label:'shelf',category:'shelf',source:'scan',kind:'real',locked:false},
    o.footprint!,0,60,o.yaw));
  expect(buildAIContext(plan,[],null,null,[o]).detectedObjects?.[0]).toMatchObject({
    fixtureId:'room-shelf',floorIn:-1.5,topIn:58.5,
  });
});
