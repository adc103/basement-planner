import {describe,expect,it} from 'vitest';
import {createEmptyPlan,PlanSchema} from '../src/core/plan';
import {ProposalReview,type Proposal} from '../src/core/proposal';
import {PlanStore} from '../src/core/store';
import {resolveSpatialSurface,readSurfaceParam,type SpatialSurface} from '../src/core/spatialUI';
import {setSpatialParam} from '../src/app/spatial-surface-actions';
import {createPlanSession} from '../src/app/planSession';
import {PlanEditTarget} from '../src/app/edit-target';
import {buildAIContext} from '../src/core/aiContext';
import {addWallBetween,placeFixture} from '../src/core/ops';

describe('dependency-aware proposal review',()=>{
  it('drops and restores descendants with stable generated references and applies only kept operations',()=>{
    const store=new PlanStore(createEmptyPlan()),review=new ProposalReview();
    const proposal:Proposal={summary:'Wall and floor',changes:[
      {kind:'addWall',ref:'new-wall',a:{x:0,y:0},b:{x:120,y:0},height:96},
      {kind:'addOpening',ref:'new-door',opening:{wallId:'new-wall',type:'door',offset:60,width:32,height:80,sill:0,hinge:'a',swing:'left',kind:'new',look:'panel'}},
      {kind:'patchWall',id:'new-wall',patch:{paint:'gray'}},
      {kind:'patchSettings',patch:{defaultFloorFinish:'lvp',applyToRooms:false}},
    ]};
    review.propose(store.plan,proposal);
    const wall=review.resolveReference('wall','new-wall'),door=review.resolveReference('door','new-door');
    review.toggleChange(store.plan,0,false);
    expect([0,1,2,3].map(i=>review.includesChange(i))).toEqual([false,false,false,true]);
    expect(review.keptCount).toBe(1);expect(review.previewPlan!.walls).toHaveLength(0);
    expect(review.previewPlan!.openings).toHaveLength(0);
    review.toggleChange(store.plan,1,true);
    expect(review.keptCount).toBe(4);expect(review.resolveReference('wall','new-wall')).toBe(wall);
    expect(review.resolveReference('door','new-door')).toBe(door);
    review.toggleChange(store.plan,0,false);
    expect(review.apply(store)).toBe(true);
    expect(store.plan.walls).toHaveLength(0);expect(store.plan.settings.defaultFloorFinish).toBe('lvp');
  });
  it('keeps the review open when every operation is dropped',()=>{
    const store=new PlanStore(createEmptyPlan()),review=new ProposalReview();
    review.propose(store.plan,{summary:'Floor',changes:[{kind:'patchSettings',patch:{defaultFloorFinish:'tile',applyToRooms:true}}]});
    review.toggleChange(store.plan,0,false);
    expect(review.keptCount).toBe(0);expect(review.apply(store)).toBe(false);
    expect(review.activeProposal).not.toBeNull();expect(review.previewPlan).toBe(store.plan);
    review.toggleChange(store.plan,0,true);expect(review.apply(store)).toBe(true);
  });
  it('preserves independent numeric preview edits across filtering, and refuses a conflicting drop',()=>{
    const session=createPlanSession({storage:null});
    const target=new PlanEditTarget(session);
    try{
      let wall='';
      session.store.edit('Base',d=>{
        wall=addWallBetween(d,{x:0,y:0},{x:120,y:0},{height:96,thickness:4.5})!;
        placeFixture(d,{shape:'box',kind:'new',category:'table',label:'Table',x:60,y:-80,z:0,width:30,depth:24,height:30,attachment:{kind:'floor'}},'table');
      });
      const base=session.store.plan;
      session.review.propose(base,{summary:'Layout',changes:[{kind:'patchWall',id:wall,patch:{height:90}},{kind:'patchFixture',id:'table',patch:{width:36}}]});
      const bind={kind:'fixture' as const,id:'table',property:'width' as const};
      setSpatialParam(session,target,{kind:'setParam',bind,value:42});
      expect(readSurfaceParam(session.review.previewPlan!,bind,1)).toBe(42);
      expect(session.store.plan).toBe(base);
      session.review.toggleChange(base,0,false);
      expect(session.review.previewPlan!.fixtures[0].width).toBe(42);
      expect(session.review.previewPlan!.walls[0].height).toBe(96);
      expect(()=>session.review.toggleChange(base,1,false)).toThrow(/conflicts/);
      expect(session.review.keptCount).toBe(1);
      session.review.setComparisonFade(0);
      expect(session.review.effectivePlan(base)).toBe(base);
      session.review.setComparisonFade(.5);
      expect(session.review.comparisonFade).toBe(.5);
      expect(session.review.effectivePlan(base)).toBe(session.review.previewPlan);
      expect(()=>setSpatialParam(session,target,{kind:'setParam',bind,value:-1})).toThrow(/range/);
    }finally{session.dispose();}
  });
  it('validates checklist indices and slider bounds before rendering',()=>{
    const plan=createEmptyPlan();
    const surface:SpatialSurface={id:'review',title:'Review',anchor:{kind:'viewer'},blocks:[
      {kind:'checklist',items:[{label:'Floor',changeIndex:0,checked:true}]},
      {kind:'slider',label:'Compare',min:0,max:1,step:.1,value:1,unit:'',bind:{kind:'proposal',property:'fade'}},
    ]};
    expect(resolveSpatialSurface(surface,plan,undefined,1)).toEqual(surface);
    expect(()=>resolveSpatialSurface(surface,plan)).toThrow(/active proposal/);
    const b=surface.blocks[1];if(b.kind==='slider')b.max=2;
    expect(()=>resolveSpatialSurface(surface,plan,undefined,1)).toThrow(/range/);
  });
});
describe('persistent design brief',()=>{
  it('defaults on old plans, enforces the cap and enters the AI context',()=>{
    const {designBrief:_,...old}=createEmptyPlan();
    expect(PlanSchema.parse(old).designBrief).toBe('');
    expect(PlanSchema.safeParse({...old,designBrief:'x'.repeat(601)}).success).toBe(false);
    expect(buildAIContext(PlanSchema.parse({...old,designBrief:'Warm oak, under budget'}),[],null).designBrief).toBe('Warm oak, under budget');
  });
  it('inherits brief on variant save/switch and preserves an active preview on a metadata edit',()=>{
    const map=new Map<string,string>();
    const storage={getItem:(k:string)=>map.get(k)??null,setItem:(k:string,v:string)=>{map.set(k,v);},removeItem:(k:string)=>{map.delete(k);}};
    const session=createPlanSession({storage});
    try{
      session.store.edit('Brief',d=>{d.designBrief='Warm oak';});
      const base=session.store.plan;
      session.review.propose(base,{summary:'Floor',changes:[{kind:'patchSettings',patch:{defaultFloorFinish:'lvp',applyToRooms:true}}]});
      session.store.edit('Brief',d=>{d.designBrief='Keep the sofa';});
      session.review.rebaseDesignBrief(base,session.store.plan);
      expect(session.review.isCurrent(session.store.plan)).toBe(true);
      expect(session.review.previewPlan!.designBrief).toBe('Keep the sofa');
      const variant=session.savePlanAsVariant(session.review.previewPlan!,'Floor');
      expect(variant.plan!.designBrief).toBe('Keep the sofa');
      session.store.edit('Brief',d=>{d.designBrief='New shared brief';});
      session.flush();session.openLayoutVariant(variant.id);
      expect(session.store.plan.designBrief).toBe('New shared brief');
      expect(session.store.plan.settings.defaultFloorFinish).toBe('lvp');
    }finally{session.dispose();}
  });
});


describe('proposal replay regression coverage',()=>{
  it('preserves nodes and split wall IDs across unrelated toggles',()=>{
    const store=new PlanStore(createEmptyPlan()),review=new ProposalReview();
    store.edit('Base',d=>{addWallBetween(d,{x:0,y:0},{x:120,y:0},{height:96,thickness:4.5});});
    const base=store.plan,original=base.walls[0].id;
    review.propose(base,{summary:'Partition',changes:[
      {kind:'addWall',ref:'partition',a:{x:60,y:0},b:{x:60,y:100}},
      {kind:'patchSettings',patch:{defaultFloorFinish:'tile',applyToRooms:true}}
    ]});
    const wall=review.resolveReference('wall','partition');
    const split=review.previewPlan!.walls.find(w=>w.id!==wall&&w.id!==original)!;
    const endpoint=review.previewPlan!.walls.find(w=>w.id===wall)!.b;
    expect(review.editPreview(base,d=>{d.nodes.find(n=>n.id===endpoint)!.y=110;d.walls.find(w=>w.id===split.id)!.height=90;})).toBe(true);
    review.toggleChange(base,1,false);
    expect(review.previewPlan!.nodes.find(n=>n.id===endpoint)!.y).toBe(110);
    expect(review.previewPlan!.walls.find(w=>w.id===split.id)!.height).toBe(90);
    review.toggleChange(base,1,true);
    expect(review.previewPlan!.nodes.find(n=>n.id===endpoint)!.y).toBe(110);
  });
  it('drops a named room when its enclosing partition is dropped',()=>{
    const store=new PlanStore(createEmptyPlan()),review=new ProposalReview();
    store.edit('Outer room',d=>{
      const points=[{x:0,y:0},{x:200,y:0},{x:200,y:200},{x:0,y:200}];
      for(let i=0;i<4;i++)addWallBetween(d,points[i],points[(i+1)%4],{height:96,thickness:4.5});
    });
    const base=store.plan;
    review.propose(base,{summary:'Bedroom',changes:[
      {kind:'addWall',a:{x:100,y:0},b:{x:100,y:200}},
      {kind:'upsertRoom',seed:{x:50,y:100},name:'Bedroom'},
      {kind:'patchSettings',patch:{defaultFloorFinish:'tile',applyToRooms:true}}
    ]});
    review.toggleChange(base,0,false);
    expect(review.includesChange(1)).toBe(false);
    expect(review.previewPlan!.rooms).toHaveLength(0);
    review.toggleChange(base,1,true);
    expect(review.includesChange(0)).toBe(true);
    expect(review.previewPlan!.rooms).toHaveLength(1);
  });
  it('keeps only the latest unused swatch and records the selected operations',()=>{
    const store=new PlanStore(createEmptyPlan()),review=new ProposalReview(),base=store.plan;
    review.propose(base,{summary:'Floor and wall',changes:[{kind:'patchSettings',patch:{defaultFloorFinish:'tile',applyToRooms:true}},{kind:'addWall',a:{x:0,y:0},b:{x:120,y:0}}]});
    review.previewMaterial(base,{kind:'default-floor'},{label:'Red',hex:'#ff0000'});
    review.previewMaterial(base,{kind:'default-floor'},{label:'Blue',hex:'#0000ff'});
    expect(review.outcome).not.toBe('edited');
    expect(Object.keys(review.previewPlan!.materials)).toEqual(['swatch-0000ff']);
    review.toggleChange(base,1,false);
    expect(review.previewPlan!.settings.defaultFloorMaterialId).toBe('swatch-0000ff');
    expect(review.apply(store)).toBe(true);
    expect(review.lastAppliedSelection!.changes).toHaveLength(1);
    expect(Object.keys(store.plan.materials)).toEqual(['swatch-0000ff']);
  });
});

it('invalidates an in-flight AI request when a preview is edited, undone, replaced or filtered',()=>{
  const store=new PlanStore(createEmptyPlan()),review=new ProposalReview(),base=store.plan;
  review.propose(base,{summary:'Layout',changes:[{kind:'addWall',a:{x:0,y:0},b:{x:120,y:0}},{kind:'patchSettings',patch:{defaultFloorFinish:'tile',applyToRooms:true}}]});
  const state=review.requestState(base),undo=review.captureEditState()!;
  expect(review.matchesRequest(base,state)).toBe(true);
  expect(review.editPreview(base,d=>{d.walls[0].height=90;})).toBe(true);
  expect(review.matchesRequest(base,state)).toBe(false);
  expect(review.restoreEditState(base,undo)).toBe(true);
  expect(review.matchesRequest(base,state)).toBe(false);
  const beforeToggle=review.requestState(base);
  review.toggleChange(base,1,false);
  expect(review.matchesRequest(base,beforeToggle)).toBe(false);
  const beforeDiscard=review.requestState(base);
  review.discard();expect(review.matchesRequest(base,beforeDiscard)).toBe(false);
});
