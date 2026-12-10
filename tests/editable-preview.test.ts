import { CutoutSchema } from '../src/core/plan';
import { describe, expect, it, vi } from 'vitest';
import { createPlanSession } from '../src/app/planSession';
import { addWallBetween, addOpening, slideOpening, setOpeningHeight, setOpeningSill, addCutout, moveCutout, setCutoutBounds, cutoutBounds, updateFixture } from '../src/core/ops';
import { parseLength } from '../src/core/units';
import { aiService } from '../src/ai/service';
import { defaultAIConfig } from '../src/ai/config';

describe('editable proposal snapshots',()=>{
  it('keeps preview edits isolated, validates locks, saves adjusted variants, forwards and applies the adjusted geometry',async()=>{
    const values=new Map<string,string>();
    const session=createPlanSession({storage:{getItem:key=>values.get(key)??null,setItem:(key,value)=>{values.set(key,value);}}});
    const {store,review}=session;
    let wall='',locked='';
    store.edit('Walls',d=>{
      wall=addWallBetween(d,{x:0,y:0},{x:180,y:0},{height:96,thickness:4.5})!;
      locked=addWallBetween(d,{x:0,y:100},{x:180,y:100},{height:96,thickness:4.5})!;
      d.walls.find(w=>w.id===locked)!.locked=true;
    });
    const base=store.plan;
    review.propose(base,{summary:'Furniture and opening',changes:[
      {kind:'placeFixture',fixture:{id:'table',kind:'new',shape:'box',category:'table',label:'Table',x:60,y:50,z:0,width:30,depth:24,height:30,attachment:{kind:'floor'}}},
      {kind:'addOpening',opening:{wallId:wall,type:'door',offset:50,width:32,height:80,sill:0,hinge:'a',swing:'left'}}
    ]});
    const door=review.previewPlan!.openings[0]!.id;
    expect(review.isEditingPreview(base)).toBe(true);
    expect(review.editPreview(base,d=>{
      updateFixture(d,'table',{x:85,y:65,yaw:Math.PI/2,width:42});
      slideOpening(d,door,90);
    })).toBe(true);
    const adjusted=review.previewPlan!;
    expect(adjusted.fixtures[0]).toMatchObject({x:85,y:65,yaw:Math.PI/2,width:42});
    expect(adjusted.openings[0]!.offset).toBe(90);
    expect(store.plan).toBe(base);
    expect(store.plan.fixtures).toHaveLength(0);
    expect(review.changedFixtures.has('table')).toBe(true);
    expect(review.changedOpenings.has(door)).toBe(true);
    expect(review.editPreview(base,d=>{d.walls.find(w=>w.id===locked)!.height=40;})).toBe(false);
    expect(review.previewPlan).toBe(adjusted);
    review.previewCompareMode='before';
    expect(review.effectivePlan(base)).toBe(base);
    expect(review.editPreview(base,d=>{d.fixtures=[];})).toBe(false);
    const variant=session.savePlanAsVariant(review.previewPlan!,'Adjusted');
    expect(variant.plan?.fixtures[0]).toMatchObject({x:85,width:42});
    review.previewCompareMode='after';
    const fetch=vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({choices:[{message:{content:JSON.stringify({reply:'OK'})}}]}));
    await aiService.ask({config:defaultAIConfig('custom'),plan:base,selection:null,marks:[],prompt:'Add chairs',activeProposal:review.activeProposal,adjustedPreviewPlan:adjusted},{fetch});
    const content=JSON.parse(String(fetch.mock.calls[0]![1]?.body)).messages.at(-1).content;
    const payload=JSON.parse(content.split('\n\nUser request:')[0].split('JSON):\n')[1]);
    expect(payload.adjustedPreviewPlan.fixtures[0]).toMatchObject({id:'table',yaw:Math.PI/2,size:[42,24,30]});
    expect(review.apply(store)).toBe(true);
    expect(store.plan.fixtures[0]).toMatchObject({x:85,width:42});
    expect(store.plan.openings[0]!.offset).toBe(90);
    store.undo();expect(store.plan).toEqual(base);
    session.dispose();
  });
});

describe('aperture bounds and dimensions',()=>{
  it('slides to a neighbor clearance boundary and validates height/sill and cutout bounds',()=>{
    const session=createPlanSession({storage:null}),{store}=session;
    store.edit('wall',d=>{
      const wall=addWallBetween(d,{x:0,y:0},{x:180,y:0},{kind:'existing',height:96,thickness:4.5})!;
      const window=addOpening(d,{wallId:wall,type:'window',offset:40,width:24,height:30,sill:36})!;
      addOpening(d,{wallId:wall,type:'door',offset:100,width:32,height:80});
      expect(slideOpening(d,window,120)).toBe(true);
      expect(d.openings[0]!.offset).toBe(71);
      expect(setOpeningHeight(d,window,80)).toBe(false);
      expect(setOpeningSill(d,window,80)).toBe(false);
      expect(setOpeningHeight(d,window,40)).toBe(true);
      expect(setOpeningSill(d,window,42)).toBe(true);
      const cut=addCutout(d,wall,[{u:10,v:10},{u:30,v:10},{u:30,v:40},{u:10,v:40}])!;
      expect(moveCutout(d,cut,-100,100)).toBe(true);
      expect(cutoutBounds(d.cutouts[0]!)).toEqual({u:0,v:66,width:20,height:30});
      expect(setCutoutBounds(d,cut,{width:40,height:20,sill:12})).toBe(true);
      expect(cutoutBounds(d.cutouts[0]!)).toEqual({u:0,v:12,width:40,height:20});
      expect(setCutoutBounds(d,cut,{height:100})).toBe(false);
    });
    session.dispose();
  });
  it.each([['36',36],["3'6",42],["7' 11",95],['36.5',36.5]])('parses %s as %s inches',(value,inches)=>expect(parseLength(value)).toBe(inches));
});

import { PlanEditTarget } from '../src/app/edit-target';
import { fixtureTop } from '../src/core/fixtures';
import { addSoffit } from '../src/core/ops';

it('undoes grouped preview gestures and successive tweaks, without changing the base or proposal', () => {
  const session = createPlanSession({storage:null});
  const {store,review}=session;
  const target=new PlanEditTarget(session);
  store.edit('wall',d=>addWallBetween(d,{x:0,y:0},{x:100,y:0},{height:96,thickness:4.5}));
  const base=store.plan;
  review.propose(base,{summary:'Table',changes:[{kind:'placeFixture',fixture:{id:'table',kind:'new',shape:'box',category:'table',label:'Table',x:10,y:20,z:0,width:30,depth:24,height:30,attachment:{kind:'floor'}}}]});
  const proposal=review.activeProposal;
  expect(target.canUndo).toBe(false);
  target.begin('drag');
  for(const x of [12,15,18,20]) target.edit('drag',d=>updateFixture(d,'table',{x}));
  target.end();
  target.edit('width',d=>updateFixture(d,'table',{width:36}));
  expect(target.canUndo).toBe(true); expect(target.canRedo).toBe(false);
  target.undo(); expect(target.plan.fixtures[0]).toMatchObject({x:20,width:30});
  target.undo(); expect(target.plan.fixtures[0]).toMatchObject({x:10,width:30});
  expect(target.canUndo).toBe(false);
  expect(target.undo()).toBeNull();
  expect(store.plan).toBe(base); expect(review.activeProposal).toBe(proposal);
  target.redo(); target.redo(); expect(target.plan.fixtures[0]).toMatchObject({x:20,width:36});
  target.undo(); target.edit('height',d=>updateFixture(d,'table',{height:32}));
  expect(target.canRedo).toBe(false);
  review.apply(store);
  expect(target.canUndo).toBe(true);
  target.undo(); expect(store.plan).toEqual(base);
  target.redo(); expect(store.plan.fixtures[0]).toMatchObject({x:20,height:32});
  session.dispose();
});

it('keeps a soffit attached to the joists when changing its underside', () => {
  const {store,dispose}=createPlanSession({storage:null});
  let id='';
  store.edit('soffit',d=>{d.settings.joistHeight=96;id=addSoffit(d,[{x:0,y:0},{x:30,y:0},{x:30,y:10},{x:0,y:10}],80)!;});
  store.edit('clearance',d=>updateFixture(d,id,{z:84}));
  expect(store.plan.fixtures[0]).toMatchObject({z:84,toJoists:true,height:12});
  expect(fixtureTop(store.plan,store.plan.fixtures[0]!)).toBe(96);
  const previous=store.plan;
  store.edit('invalid',d=>updateFixture(d,id,{z:96}));
  expect(store.plan).toBe(previous);
  dispose();
});

it('keeps manual cutout colors undoable and retains legacy default',()=>{
  const session=createPlanSession({storage:null}),{store}=session;
  let id='';
  store.edit('Cutout',d=>{const wall=addWallBetween(d,{x:0,y:0},{x:120,y:0},{kind:'existing',height:96,thickness:4})!;id=addCutout(d,wall,[{u:10,v:10},{u:40,v:10},{u:40,v:40},{u:10,v:40}])!;});
  expect(store.plan.cutouts[0]?.color).toBe('#f59e0b');
  store.edit('Color',d=>{d.cutouts.find(c=>c.id===id)!.color='#38bdf8';});
  expect(store.plan.cutouts[0]?.color).toBe('#38bdf8');store.undo();expect(store.plan.cutouts[0]?.color).toBe('#f59e0b');
  session.dispose();
});

it('loads legacy cutouts without an explicit color',()=>{
  const legacy={id:'legacy',wallId:'wall',points:[{u:0,v:0},{u:8,v:0},{u:8,v:8}]};
  expect(CutoutSchema.parse(legacy).color).toBe('#f59e0b');
});

describe('generic proposal patches', () => {
  function seeded() {
    const session = createPlanSession({storage:null});
    const {store}=session;
    let wall='', cut='';
    store.edit('Room and furnishings',d=>{
      const points=[{x:0,y:0},{x:160,y:0},{x:160,y:120},{x:0,y:120}];
      for(let i=0;i<4;i++){
        const id=addWallBetween(d,points[i]!,points[(i+1)%4]!,{height:96,thickness:4.5,kind:i===0?'existing':'new'})!;
        if(i===0)wall=id;
      }
      cut=addCutout(d,wall,[{u:10,v:10},{u:30,v:10},{u:30,v:30},{u:10,v:30}])!;
      d.rooms.push({id:'room',seed:{x:80,y:60},name:'Room',finish:'none',ceilingType:null,ceilingHeight:null,ceilingPaint:null,locked:false});
      d.fixtures.push({id:'box',kind:'new',shape:'box',category:'table',label:'Table',x:70,y:50,z:0,width:30,depth:24,height:30,attachment:{kind:'floor'},yaw:0,source:'manual',locked:false,toJoists:false});
    });
    return {session,wall,cut};
  }
  it('applies and undoes all five patch operations atomically',()=>{
    const {session,wall,cut}=seeded(),{store,review}=session;
    const before=store.plan;
    review.propose(before,{summary:'Generic updates',changes:[
      {kind:'patchWall',id:wall,patch:{height:108,thickness:6,paint:'white',studSize:'2x6'}},
      {kind:'patchCutout',id:cut,patch:{color:'#38bdf8',width:40,height:30,sill:20}},
      {kind:'patchFixture',id:'box',patch:{label:'Desk',category:'desk',kind:'real',x:90,y:60,z:2,width:42,depth:28,height:32,yaw:1}},
      {kind:'patchRoom',id:'room',patch:{name:'Office',finish:'lvp',ceilingType:'drop',ceilingHeight:90,ceilingPaint:'gray'}},
      {kind:'patchSettings',patch:{defaultFloorFinish:'tile',wallHeight:108,joistHeight:112}},
    ]});
    const after=review.previewPlan!;
    expect(after.walls.find(w=>w.id===wall)).toMatchObject({height:108,thickness:6,paint:'white',framing:{studSize:'2x6'}});
    expect(after.cutouts[0].color).toBe('#38bdf8');
    expect(cutoutBounds(after.cutouts[0])).toMatchObject({width:40,height:30,v:20});
    expect(after.fixtures[0]).toMatchObject({label:'Desk',kind:'real',x:90,y:60,z:2,width:42,depth:28,height:32,yaw:1});
    expect(after.rooms[0]).toMatchObject({name:'Office',finish:'lvp',ceilingType:'drop',ceilingHeight:90,ceilingPaint:'gray'});
    expect(after.settings).toMatchObject({defaultFloorFinish:'tile',wallHeight:108,joistHeight:112});
    expect(review.apply(store)).toBe(true);
    store.undo();expect(store.plan).toEqual(before);
    store.redo();expect(store.plan.fixtures[0].label).toBe('Desk');
    session.dispose();
  });
  it('rejects locked geometry, out-of-bounds patches, empty patches, and invalid kind transitions',()=>{
    const {session,wall,cut}=seeded(),{store,review}=session;
    const invalid=[
      {kind:'patchCutout',id:cut,patch:{height:200,sill:20}},
      {kind:'patchWall',id:wall,patch:{kind:'new'}},
      {kind:'patchWall',id:wall,patch:{height:25}},
      {kind:'patchFixture',id:'box',patch:{width:-1}},
      {kind:'patchSettings',patch:{}},
      {kind:'patchRoom',id:'room',patch:{name:''}},
    ];
    for(const op of invalid) expect(()=>review.propose(store.plan,{summary:'Invalid',changes:[op]})).toThrow();
    store.edit('Lock',d=>{d.walls.find(w=>w.id===wall)!.locked=true;d.cutouts[0].locked=true;d.fixtures[0].locked=true;d.rooms[0].locked=true;});
    for(const op of [
      {kind:'patchWall',id:wall,patch:{paint:'black'}},
      {kind:'patchCutout',id:cut,patch:{color:'#ffffff'}},
      {kind:'patchFixture',id:'box',patch:{x:100}},
      {kind:'patchRoom',id:'room',patch:{name:'Other'}},
      {kind:'patchSettings',patch:{joistHeight:100}},
    ]) expect(()=>review.propose(store.plan,{summary:'Locked',changes:[op]})).toThrow(/lock/i);
    session.dispose();
  });
});
