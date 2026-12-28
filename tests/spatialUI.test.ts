import { describe, expect, it } from 'vitest';
import { Euler, Group, Vector3 } from '@iwsdk/core';
import { createEmptyPlan } from '../src/core/plan';
import { PlanStore } from '../src/core/store';
import { addWallBetween } from '../src/core/ops';
import { ProposalReview, type Proposal } from '../src/core/proposal';
import { SpatialSurfaceSchema, resolveSpatialSurface, type SpatialSurface, type SurfaceAction } from '../src/core/spatialUI';
import { parseAIResponse } from '../src/ai/service';
import { previewSpatialMaterial } from '../src/app/spatial-surface-actions';
import { PlanEditTarget } from '../src/app/edit-target';
import { createPlanSession } from '../src/app/planSession';
import { placeSpatialSurface } from '../src/ui/spatial-surface-system';

function surface(id:string):SpatialSurface {
  return {id:'paint',title:'Paint colors',anchor:{kind:'element',targetKind:'wall',id},blocks:[
    {kind:'swatches',target:{kind:'wall',id},items:[{label:'Sage',hex:'#718477'},{label:'Navy',hex:'#223366'},{label:'Cream',hex:'#ede2d0'}]},
    {kind:'stats',items:[{label:'Area',value:'80 ft2'}]},
  ]};
}
function sample(){
  const session=createPlanSession({storage:null});
  let id='';
  session.store.edit('Wall',d=>{id=addWallBetween(d,{x:0,y:0},{x:120,y:0},{kind:'new',height:96,thickness:4.5})!;});
  return {session,id,target:new PlanEditTarget(session)};
}
describe('spatial surface contract',()=>{
  it('rejects markup, extra layout properties, unknown actions and oversized catalogs',()=>{
    const s=surface('wall');
    expect(SpatialSurfaceSchema.safeParse(s).success).toBe(true);
    for(const invalid of [
      {...s,title:'x'.repeat(49)}, {...s,uikitml:'<Button />'}, {...s,blocks:[]},
      {...s,anchor:{kind:'viewer',x:0}}, {...s,blocks:[{kind:'raw',html:'<div/>'}]},
      {...s,blocks:[{kind:'actions',items:[{label:'Run',variant:'primary',action:{kind:'executeCode',code:'alert(1)'}}]}]},
      {...s,blocks:[{kind:'slider',label:'Width',min:10,max:5,step:1,value:7,unit:'in',bind:{kind:'fixture',id:'a',property:'width'}}]},
    ])expect(SpatialSurfaceSchema.safeParse(invalid).success).toBe(false);
  });
  it('validates same-proposal references without freezing the generated ID in the reply',()=>{
    const base=createEmptyPlan();
    const proposal:Proposal={summary:'New wall',changes:[{kind:'addWall',ref:'new-wall',a:{x:0,y:0},b:{x:100,y:0},height:96}]};
    const parsed=parseAIResponse(JSON.stringify({reply:'Try colors',proposal,surface:surface('new-wall')}),base);
    expect(parsed.result?.surface?.anchor).toEqual({kind:'element',targetKind:'wall',id:'new-wall'});
    const review=new ProposalReview();review.propose(base,proposal);
    const next=resolveSpatialSurface(parsed.result!.surface!,review.previewPlan!,(kind,id)=>review.resolveReference(kind,id));
    expect(next.anchor).toEqual({kind:'element',targetKind:'wall',id:review.previewPlan!.walls[0].id});
    expect(next.blocks[0]).toMatchObject({target:{id:review.previewPlan!.walls[0].id}});
    expect(parseAIResponse(JSON.stringify({reply:'Try colors',surface:surface('missing')}),base).error).toBeTruthy();
  });
  it('refuses stale or locked targets, missing materials and out-of-range checklist indices',()=>{
    const {session,id}=sample();
    try{
      const locked=new PlanStore(session.store.plan);
      locked.edit('Lock',d=>{d.walls[0].locked=true;});
      expect(()=>resolveSpatialSurface(surface(id),locked.plan)).toThrow(/unlocked/);
      const s=surface(id);
      const b=s.blocks[0];if(b.kind!=='swatches')throw Error('unexpected block');
      b.items[0].materialId='missing';
      expect(()=>resolveSpatialSurface(s,session.store.plan)).toThrow(/defined material/);
      expect(()=>resolveSpatialSurface({id:'advanced',title:'Review',anchor:{kind:'viewer'},blocks:[{kind:'checklist',items:[{label:'Wall',changeIndex:0,checked:true}]}]},session.store.plan)).toThrow(/active proposal/);
    }finally{session.dispose();}
  });
  it('creates a local preview and changes it transactionally, never writing the committed plan before Apply',()=>{
    const {session,id,target}=sample();
    const base=session.store.plan;
    const action=(hex:string):Extract<SurfaceAction,{kind:'previewMaterial'}>=>({kind:'previewMaterial',target:{kind:'wall',id},material:{label:'Color',hex}});
    try{
      previewSpatialMaterial(session,target,action('#718477'));
      const owner=session.review.activeProposal;
      expect(owner).not.toBeNull();expect(session.store.plan).toBe(base);
      expect(session.review.previewPlan!.walls[0].materialId).toBe('swatch-718477');
      session.review.previewCompareMode='before';
      previewSpatialMaterial(session,target,action('#223366'));
      expect(session.store.plan).toBe(base);
      expect(session.review.activeProposal).toBe(owner);
      expect(session.review.previewCompareMode).toBe('after');
      expect(session.review.previewPlan!.walls[0].materialId).toBe('swatch-223366');
      expect(session.review.outcome).not.toBe('edited');
      expect(Object.keys(session.review.previewPlan!.materials)).toEqual(['swatch-223366']);
      expect(target.undo()).toBe('Preview edit');
      expect(session.review.previewPlan!.walls[0].materialId).toBe('swatch-718477');
      expect(session.review.outcome).not.toBe('edited');
      expect(target.redo()).toBe('Preview edit');
      expect(session.review.apply(session.store)).toBe(true);
      expect(session.store.plan.walls[0].materialId).toBe('swatch-223366');
      expect(Object.keys(session.store.plan.materials)).toEqual(['swatch-223366']);
    }finally{session.dispose();}
  });
  it('keeps a visible workspace fixed and separates the surface sightline',()=>{
    const panel=new Group(),head=new Group(),chat=new Group();
    head.position.set(0,1.6,0);chat.position.set(.15,1.4,-.92);
    const before=chat.position.clone();
    placeSpatialSurface(panel,head,undefined,undefined,chat);
    expect(chat.position.equals(before)).toBe(true);
    expect(panel.position.distanceTo(head.position)).toBeLessThanOrEqual(1.1);
    const angle=(o:Group)=>Math.atan2(o.position.x,-o.position.z);
    expect(Math.abs(angle(panel)-angle(chat))).toBeGreaterThan(.4);
    // In front of you, not off past the far side of the chat.
    expect(Math.abs(angle(panel))).toBeLessThan(.5);
  });
  it('places a reachable upright surface without inheriting headset roll',()=>{
    const panel=new Group(),head=new Group(),space=new Group();
    head.position.set(0,1.6,0);head.rotation.set(0,0,.4);
    placeSpatialSurface(panel,head,{x:0,y:-400,z:45},space);
    const position=panel.getWorldPosition(new Vector3());
    expect(position.distanceTo(head.position)).toBeCloseTo(1.1);
    expect(position.z).toBeLessThan(0);
    expect(new Euler().setFromQuaternion(panel.quaternion,'YXZ').z).toBeCloseTo(0);
    placeSpatialSurface(panel,head,undefined,space);
    expect(panel.position.distanceTo(head.position)).toBeGreaterThan(.55);
    expect(panel.position.distanceTo(head.position)).toBeLessThanOrEqual(1.1);
    expect(panel.position.x).toBeGreaterThan(0);
  });
});
