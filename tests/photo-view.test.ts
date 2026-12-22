import {expect,it} from 'vitest';
import {createPlanSession} from '../src/app/planSession';
import {PlannerTurn} from '../src/ai/planner-tools';
import {ticks,viewBox} from '../src/capture/photo-view';

it('frames marked points with room around them and stays inside the photo',()=>{
  const [l,t,r,b]=viewBox({points:[[.4,.4],[.6,.5]]});
  expect([l,t,r,b].map(v=>+v.toFixed(2))).toEqual([.36,.36,.64,.54]);
  const edge=viewBox({box:[.99,0,1,.01]});
  expect(edge[2]).toBeCloseTo(1);
  expect(edge[2]-edge[0]).toBeCloseTo(.08);
  expect(edge[1]).toBe(0);
  expect(viewBox({})).toEqual([0,0,1,1]);
});
it('labels the crop in whole photo coordinates',()=>{
  expect(ticks(.36,.64)).toEqual([.4,.45,.5,.55,.6]);
  expect(ticks(0,1)).toEqual([0,.2,.4,.6,.8,1]);
});

it('offers zoom only with a photo, and limits how many images one request gets',()=>{
  const {store,review}=createPlanSession({storage:null});
  const turn=new PlannerTurn({plan:store.plan,marks:[],photos:[{blob:new Blob(['x'])}],epoch:1},review,[]);
  const names=turn.definitions.map(d=>d.type==='function'?d.function.name:'');
  expect(names).toContain('viewPhoto');
  expect(names).not.toContain('inspectPhotoRegion');
  const look=(i:number)=>turn.execute({id:'v'+i,type:'function',function:{name:'viewPhoto',arguments:'{"photoIndex":0}'}},()=>{});
  for(let i=0;i<4;i++)expect(look(i)).toHaveProperty('attached');
  expect(look(4)).toHaveProperty('error');
  expect(turn.edited).toBe(false);
  const none=new PlannerTurn({plan:store.plan,marks:[],photos:[],epoch:1},review,[]);
  expect(none.definitions.map(d=>d.type==='function'?d.function.name:'')).not.toContain('viewPhoto');
});
