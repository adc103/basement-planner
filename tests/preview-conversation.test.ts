import { singlePreviewSubject } from '../src/core/ai-followup';
import { FixtureSchema } from '../src/core/plan';
import { regionForFixture, restoreHiddenRegion, saveHiddenRegion } from '../src/core/hidden-regions';
import { expect, it } from 'vitest';
import { createPlanSession } from '../src/app/planSession';
import { PlanEditTarget } from '../src/app/edit-target';
import { PreviewConversation } from '../src/app/preview-conversation';
import { PlannerTurn } from '../src/ai/planner-tools';
import { aiService } from '../src/ai/service';
import { defaultAIConfig } from '../src/ai/config';
import type { AIDetectedObject } from '../src/core/aiContext';

function call(name:string,args:unknown,id='one') {
  return {id,type:'function' as const,function:{name,arguments:JSON.stringify(args)}};
}
import { addCutout, addOpening, addWallBetween } from '../src/core/ops';

const viewer={forward:[1,0],right:[0,1]};
const desk={kind:'fixture',id:'desk'};
const placement={kind:'placeFixture',fixture:{id:'desk',kind:'new',category:'desk',shape:'box',
  x:80,y:80,z:0,width:36,height:30,depth:18,attachment:{kind:'floor'}}};

function setup() {
  const session=createPlanSession({storage:null});
  const {store,review}=session;
  const edit=new PlanEditTarget(session);
  const chat=new PreviewConversation();
  let door='',wall='';
  store.edit('Room',d=>{
    wall=addWallBetween(d,{x:0,y:0},{x:180,y:0},{kind:'existing',height:96,thickness:4})!;
    door=addOpening(d,{wallId:wall,type:'door',offset:40,width:32,height:80})!;
  });
  const ask=(name:string,args:unknown,detectedObjects:AIDetectedObject[]=[])=>{
    const request=review.requestState(store.plan);
    const turn=new PlannerTurn({plan:store.plan,marks:[],viewer,detectedObjects},review,edit.recentPreviewEdits(),chat.choices(session));
    const result=turn.execute(call(name,args),()=>{});
    turn.finish({reply:'Done'});
    if(turn.pending) {
      expect(edit.publishPreview(turn.pending,request,review.comparisonFade)).toBe(true);
      if(turn.swatches) chat.remember(session,turn.swatches);
    }
    return result;
  };
  return {session,store,review,edit,chat,door,wall,ask};
}

it('distinguishes point spans from design intersections at a chosen height',()=>{
  const {store,review,wall}=setup();
  store.edit('Cut',d=>{addCutout(d,wall,[{u:80,v:10},{u:120,v:10},{u:100,v:60}]);});
  const check=(x:number,heightIn:number)=>{
    const turn=new PlannerTurn({plan:store.plan,viewer,marks:[
      {kind:'point',surface:'floor',id:'a',x,y:-20,z:0},
      {kind:'point',surface:'wall',id:'b',x,y:20,z:30}
    ]},review,[]);
    const result=turn.execute(call('inspectSpace',{from:{kind:'mark',id:'a'},to:{kind:'mark',id:'b'},heightIn}),()=>{});
    expect(turn.edited).toBe(false);
    return result;
  };
  expect(check(40,30)).toMatchObject({anchorSpan:{straightIn:50,horizontalIn:40,riseIn:30,rightIn:40,forwardIn:0},totalTouches:0});
  expect(check(40,90)).toMatchObject({planSliceTouches:[{kind:'wall',id:wall}]});
  expect(check(90,20)).toMatchObject({totalTouches:0});
  expect(check(90,50)).toMatchObject({totalTouches:1});
  store.edit('Remove',d=>{d.walls[0].demolish=true;});
  expect(check(90,50)).toMatchObject({totalTouches:0,nearestPlanFootprints:[]});
});

it('moves relative to the user from the adjusted pose, preserving other operations and undo',()=>{
  const {store,review,edit,ask}=setup();
  review.propose(store.plan,{summary:'Office',changes:[placement,{kind:'patchSettings',patch:{defaultFloorFinish:'lvp'}}]});
  edit.edit('Resize',d=>{d.fixtures[0].width=44;d.fixtures[0].y=72;});
  expect(ask('moveObject',{id:'desk',direction:'left',inches:6})).toMatchObject({y:66});
  expect(review.previewPlan!.fixtures[0]).toMatchObject({x:80,y:66,width:44});
  ask('moveObject',{id:'desk',direction:'forward',inches:12});
  expect(review.previewPlan!.fixtures[0].x).toBe(92);
  edit.undo();
  expect(review.previewPlan!.fixtures[0]).toMatchObject({x:80,y:66,width:44});
  expect(review.previewPlan!.settings.defaultFloorFinish).toBe('lvp');
  expect(store.plan.fixtures).toHaveLength(0);
  expect(review.keptCount).toBe(2);
});

it('refuses ambiguous, blocked and Before edits and leaves compound requests for the provider',()=>{
  const {session,review,store,chat,edit,ask}=setup();
  review.propose(store.plan,{summary:'Office',changes:[placement]});
  const old=review.previewPlan;
  expect(ask('moveObject',{direction:'left'})).toHaveProperty('error');
  expect(ask('moveObject',{id:'desk',direction:'left',inches:24},
    [{label:'cabinet',center:[80,56,15],size:[20,18,30]}])).toHaveProperty('error');
  review.setComparisonFade(0);
  expect(ask('moveObject',{id:'desk',direction:'left',inches:6})).toHaveProperty('error');
  expect(review.previewPlan).toBe(old);
  expect(edit.canUndo).toBe(false);
  expect(store.plan.fixtures).toHaveLength(0);
});

it.each(['patchOpening','deleteOpening'])('restores just the original door after %s',kind=>{
  const {store,review,door,edit,ask}=setup();
  review.propose(store.plan,{summary:'Options',changes:[placement,{kind,id:door,patch:{width:36}}]});
  const before=review.previewPlan;
  expect(ask('revertChange',{index:1})).toMatchObject({kept:1});
  expect(review.previewPlan!.openings[0].width).toBe(32);
  expect(review.previewPlan!.fixtures[0].id).toBe('desk');
  expect(review.keptCount).toBe(1);
  edit.undo();
  expect(review.previewPlan).toBe(before);
  expect(review.keptCount).toBe(2);
});

it('switches between two distinct tapped swatches only on their current preview',()=>{
  const {session,store,review,edit,chat,wall,ask}=setup();
  const target={kind:'wall' as const,id:wall};
  const tap=(label:string,hex:string)=>chat.swatch(session,edit,{kind:'previewMaterial',target,material:{label,hex}});
  tap('Sage','#718477');
  tap('Navy','#223366');
  tap('Navy','#223366');
  const old=review.previewPlan;
  const other=()=>{const {material,target}=chat.choices(session)!.other!;return ask('previewMaterial',{target,material});};
  expect(review.previewPlan).toBe(old);
  expect(other()).toMatchObject({previewed:'Sage'});
  expect(other()).toMatchObject({previewed:'Navy'});
  expect(Object.keys(review.previewPlan!.materials)).toHaveLength(1);
  expect(store.plan.walls[0].materialId).toBeUndefined();
  review.discard();
  review.propose(store.plan,{summary:'Replacement',changes:[placement]});
  const next=review.previewPlan;
  expect(chat.choices(session)).toBeUndefined();
  expect(review.previewPlan).toBe(next);
});

const config={...defaultAIConfig('openrouter'),apiKey:'test-only-key'};
const complete=(content:string|null,tool_calls?:unknown[])=>Response.json({choices:[{message:{content,tool_calls}}]});

it('streams fragmented native calls, feeds results back in order and publishes one undo step',async()=>{
  const {store,review,edit}=setup();
  review.propose(store.plan,{summary:'Office',changes:[placement]});
  const state=review.requestState(store.plan);
  const tools=new PlannerTurn({plan:store.plan,marks:[],viewer},review,[]);
  let round=0;
  const stages:string[]=[];
  const thought={type:'reasoning.encrypted',index:0,id:'one',data:'signed'};
  await aiService.ask({tools,plan:store.plan,marks:[],config:{...config,provider:'openrouter',apiKey:'test-key'},selection:desk,prompt:'Give me a bit more elbow room',
    adjustedPreviewPlan:review.previewPlan,onProgress:s=>stages.push(s)},{
    fetch:async(_url,init)=>{
      const body=JSON.parse(String(init?.body));
      expect(body.tools.some((t:{function:{name:string}})=>t.function.name==='inspectSpace')).toBe(true);
      expect(review.previewPlan).toBe(state.preview);
      if (++round===1) {
        const move=call('moveObject',{id:'desk',direction:'left',inches:7});
        const args=move.function.arguments;
        move.function.arguments=args.slice(0,6);
        const parts=[[{...move,index:0}],[{index:0,function:{arguments:args.slice(6)}},
          {...call('measure',{...desk,dimension:'width'},'two'),index:1}]];
        return new Response(parts.map((tool_calls,i)=>'data: '+JSON.stringify({choices:[{delta:{tool_calls,...(i?{}:{reasoning_details:[thought]})}}]})+'\n\n').join('')+'data: [DONE]\n\n',
          {headers:{'Content-Type':'text/event-stream'}});
      }
      if (round===2) {
        // The provider's signed reasoning goes back with the calls it made.
        expect(body.messages.at(-3).reasoning_details).toEqual([thought]);
        expect(body.messages.slice(-2).map((m:{tool_call_id:string})=>m.tool_call_id)).toEqual(['one','two']);
        expect(JSON.parse(body.messages.at(-2).content).y).toBe(73);
        expect(JSON.parse(body.messages.at(-1).content).inches).toBeCloseTo(36);
        return complete(null,[call('modifyElement',{...desk,patch:{width:42}},'three')]);
      }
      return complete('{"reply":"Ready to review."}');
    }});
  expect(round).toBe(3);
  expect(stages).toEqual(expect.arrayContaining(['moveObject','measure','modifyElement']));
  expect(edit.publishPreview(tools.pending!,state,null)).toBe(true);
  expect(review.previewPlan!.fixtures[0]).toMatchObject({width:42,y:73});
  edit.undo();
  expect(review.previewPlan).toBe(state.preview);
  expect(edit.canUndo).toBe(false);
});

it('rejects stale publication and discards pending edits on cancellation',async()=>{
  const {store,review,edit}=setup();
  review.propose(store.plan,{summary:'Office',changes:[placement]});
  const state=review.requestState(store.plan), controller=new AbortController();
  const tools=new PlannerTurn({plan:store.plan,marks:[],viewer},review,[]);
  const move=call('moveObject',{id:'desk',direction:'left',inches:4});
  await expect(aiService.ask({tools,plan:store.plan,marks:[],config,selection:desk,prompt:'Adjust',signal:controller.signal},
    {fetch:async()=>{if(tools.edited) controller.abort();return complete(null,[move]);}})).rejects.toThrow();
  expect(review.previewPlan).toBe(state.preview);
  expect(tools.pending).toBeUndefined();
  const stale=new PlannerTurn({plan:store.plan,marks:[],viewer},review,[]);
  stale.execute(move,()=>{});
  stale.finish({reply:'Moved.'});
  edit.edit('Manual resize',d=>{d.fixtures[0].width=48;});
  expect(edit.publishPreview(stale.pending!,state,null)).toBe(false);
  expect(review.previewPlan!.fixtures[0]).toMatchObject({width:48,y:80});
});

it('falls back once on incompatible endpoints, without sending tool results to them',async()=>{
  const {store,review}=setup();
  const tools=new PlannerTurn({plan:store.plan,marks:[]},review,[]);
  let count=0;
  const result=await aiService.ask({tools,plan:store.plan,marks:[],config,selection:null,prompt:'Help'},
    {fetch:async(_url,init)=>{
      const body=JSON.parse(String(init?.body));
      if (++count===1) return Response.json({error:{message:'Tools are unsupported'}},{status:400});
      expect(body.tools).toBeUndefined();
      return complete('{"reply":"Ready."}');
    }});
  expect(count).toBe(2);
  expect(result.reply).toBe('Ready.');
});

it('does not publish a partial batch after an invalid step or accept a second use of a call ID',()=>{
  const {store,review}=setup();
  review.propose(store.plan,{summary:'Desk',changes:[placement]});
  const tools=new PlannerTurn({plan:store.plan,marks:[],viewer},review,[]);
  const calls=[call('moveObject',{id:'desk',direction:'left',inches:4}),
    call('modifyElement',{...desk,patch:{width:-1}},'bad'),
    call('modifyElement',{...desk,patch:{width:42}},'late')];
  tools.batch(calls);
  const results=calls.map(c=>tools.execute(c,()=>{}));
  expect(results[1]).toHaveProperty('error');
  expect(results[2]).toHaveProperty('error');
  expect(tools.finish({reply:'Done.'}).reply).toContain('unchanged');
  expect(tools.pending).toBeUndefined();
  expect(review.previewPlan!.fixtures[0]).toMatchObject({width:36,y:80});
  expect(()=>tools.batch(calls)).toThrow(/duplicate/i);
});

it('starts an ordinary reviewable proposal from committed geometry and never applies it',()=>{
  const {store,review,wall}=setup();
  const turn=new PlannerTurn({plan:store.plan,marks:[]},review,[]);
  turn.execute(call('modifyElement',{kind:'wall',id:wall,patch:{height:108}}),()=>{});
  const measurement=turn.execute(call('measure',{kind:'wall',id:wall,dimension:'height'}),()=>{});
  expect(measurement).toMatchObject({inches:108});
  const result=turn.finish({reply:'Preview ready.'});
  expect(result.proposal?.changes).toHaveLength(1);
  expect(review.activeProposal).toBeNull();
  expect(store.plan.walls[0].height).toBe(96);
});

it('shares furniture hiding across the inspector, AI review, Apply and Undo', () => {
  const {store,review,edit,ask} = setup();
  store.edit('Add a real desk', draft => {
    const fixture = {...placement.fixture, kind:'real'} as const;
    draft.fixtures.push(FixtureSchema.parse(fixture));
  });
  const base = store.plan;
  const target = {kind:'fixture',id:'desk'};
  const turn = new PlannerTurn({plan:base,marks:[],viewer},review,[]);
  expect(turn.execute(call('setObjectHidden',{target,hidden:true}),()=>{})).toMatchObject({hidden:true,fixtureId:'desk'});
  const result = turn.finish({reply:'Preview ready.'});
  expect(store.plan).toBe(base);
  expect(result.proposal).toBeDefined();
  review.propose(base,result.proposal!);
  const region = review.previewPlan!.hiddenRegions[0]!;
  expect(regionForFixture(edit.plan,base.fixtures[0]!)).toEqual(region);
  expect(ask('setObjectHidden',{target,hidden:true})).toMatchObject({id:region.id});
  expect(review.previewPlan!.hiddenRegions).toHaveLength(1);
  review.previewCompareMode='before';
  expect(edit.edit('Hide this', draft => { saveHiddenRegion(draft,region); return true; })).toBeUndefined();
  expect(store.plan).toBe(base);
  review.previewCompareMode='after';
  expect(edit.edit('Show real object', draft => { restoreHiddenRegion(draft,region.id); return true; })).toBe(true);
  expect(review.previewPlan!.hiddenRegions).toHaveLength(0);
  expect(edit.undo()).toBe('Preview edit');
  expect(review.previewPlan!.hiddenRegions[0]?.id).toBe(region.id);
  expect(review.apply(store)).toBe(true);
  expect(store.plan.hiddenRegions[0]?.id).toBe(region.id);
  const restore = new PlannerTurn({plan:store.plan,marks:[],viewer},review,[]);
  expect(restore.execute(call('setObjectHidden',{target,hidden:false}),()=>{})).toMatchObject({hidden:false,id:region.id});
  expect(restore.finish({reply:'Preview shown.'}).proposal?.changes).toEqual([{kind:'restoreRealRegion',id:region.id}]);
  expect(store.plan.hiddenRegions).toHaveLength(1);
  store.undo();
  expect(store.plan.hiddenRegions).toHaveLength(0);
});

it('moves a real couch as one preview operation and applies the hand-adjusted copy atomically', () => {
  const { store, review, edit } = setup();
  store.edit('Add couch', draft => {
    draft.fixtures.push(FixtureSchema.parse({
      id: 'real-couch', kind: 'real', source: 'scan', scanKey: 'scan-key',
      shape: 'box', category: 'couch', label: 'Reading couch',
      x: 80, y: 80, z: 0, width: 84, depth: 36, height: 34, yaw: .4,
      attachment: { kind: 'floor' },
    }));
  });
  const base = store.plan;
  const turn = new PlannerTurn({plan:base,marks:[],viewer},review,[]);
  const target = turn.execute(call('moveObject',{id:'real-couch',direction:'position',x:160,y:80}),()=>{});
  expect(target).toMatchObject({kind:'new',relocatedFrom:'real-couch',assetId:'couch',x:160,width:84,yaw:.4});
  const offer = turn.finish({reply:'Previewed the move.'}).proposal!;
  expect(offer.changes).toHaveLength(1);
  expect(offer.changes[0]?.kind).toBe('relocateFixture');
  review.propose(base,offer);
  const copy = review.previewPlan!.fixtures.find(f => f.kind==='new')!;
  expect(review.changeTarget(0)).toEqual({kind:'fixture',id:copy.id});
  expect(singlePreviewSubject(review.previewPlan!,review)).toEqual({kind:'fixture',id:copy.id});
  expect(review.previewPlan!.hiddenRegions[0]).toMatchObject({fixtureId:'real-couch',x:80});
  expect(store.plan).toBe(base);
  edit.edit('Drag couch', draft => { draft.fixtures.find(f => f.id===copy.id)!.x=175; });
  review.previewCompareMode='before';
  expect(edit.plan).toBe(base);
  review.previewCompareMode='after';
  expect(edit.plan.fixtures.find(f => f.id===copy.id)?.x).toBe(175);
  expect(review.apply(store)).toBe(true);
  expect(store.plan.fixtures.find(f => f.id==='real-couch')).toEqual(base.fixtures[0]);
  expect(store.plan.fixtures.find(f => f.id===copy.id)?.x).toBe(175);
  expect(store.plan.hiddenRegions).toHaveLength(1);
  store.undo();
  expect(store.plan.fixtures).toEqual(base.fixtures);
  expect(store.plan.hiddenRegions).toHaveLength(0);
});
