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
