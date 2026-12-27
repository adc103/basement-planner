import { ProposalReview } from '../src/core/proposal';
import { singlePreviewSubject } from '../src/core/ai-followup';
import { expect, it } from 'vitest';
import { buildGuide } from '../src/core/ai-guides';
import { PlannerTurn } from '../src/ai/planner-tools';
import { validSubject } from '../src/core/ai-followup';
import { createEmptyPlan, FixtureSchema, WallSchema, OpeningSchema } from '../src/core/plan';
import { recordingDetector, spokenText } from '../src/ai/voice';

function room() {
  const plan=createEmptyPlan();
  plan.nodes.push({id:'a',x:0,y:0},{id:'b',x:124.5,y:0});
  plan.walls.push(WallSchema.parse({id:'w',a:'a',b:'b',kind:'existing',height:96,thickness:5.5}));
  plan.openings.push(OpeningSchema.parse({id:'d',wallId:'w',type:'door',offset:50,width:32,height:80}));
  return plan;
}
const wall={kind:'wall',id:'w'};

it('reads the visible geometry again for follow-ups and keeps fractions pronounceable',()=>{
  const plan=room();
  const length=buildGuide(plan,{...wall,guide:'length'})!;
  expect(length.label).toBe(`10' 4 1/2"`);
  expect(spokenText('Wall '+length.label)).toContain('10 feet 4.5 inches');
  plan.walls[0].height=90;
  expect(buildGuide(plan,{...wall,guide:'height'})?.label).toBe(`7' 6"`);
  expect(buildGuide(plan,{...wall,guide:'thickness'})?.label).toBe('5 1/2"');
  plan.walls[0].demolish=true;
  expect(validSubject(plan,wall)).toBeNull();
  expect(validSubject(plan,{kind:'door',id:'d'})).toBeNull();
});

it('uses validated dimensions only for compatible targets',()=>{
  const plan=room(), door={kind:'door',id:'d'}, fixture={kind:'fixture',id:'f'};
  plan.fixtures.push(FixtureSchema.parse({id:'f',kind:'new',shape:'box',category:'table',attachment:{kind:'floor'},
    x:60,y:60,z:0,width:60,depth:36,height:30}));
  expect(buildGuide(plan,{...door,guide:'width'})?.label).toBe(`2' 8"`);
  expect(buildGuide(plan,{...fixture,guide:'depth'})?.label).toBe(`3' 0"`);
  expect(buildGuide(plan,{...door,guide:'depth'})).toBeUndefined();
  expect(buildGuide(plan,{...wall,guide:'width'})).toBeUndefined();
  plan.fixtures=[];
  expect(validSubject(plan,fixture)).toBeNull();
});

it('shortens only automatic wrist questions, leaving dictation and push-to-talk alone',()=>{
  const wrist=recordingDetector(false,true), dictate=recordingDetector(false,false), hold=recordingDetector(true,true);
  for (const d of [wrist,dictate,hold]) {
    expect(d.update(0,1200)).toBe(false);
    expect(d.update(.1,1400)).toBe(false);
    expect(d.update(0,2250)).toBe(false);
  }
  expect(wrist.update(0,2300)).toBe(true);
  expect(dictate.update(0,2300)).toBe(false);
  expect(dictate.update(0,2700)).toBe(true);
  expect(hold.update(0,20000)).toBe(false);
  expect(hold.update(0,30000)).toBe(true);
});

it('keeps one preview object as the subject while pointing at a destination, including after manual edits',()=>{
  const plan=room(), review=new ProposalReview();
  const fixture=FixtureSchema.parse({id:'desk',kind:'new',shape:'box',category:'desk',attachment:{kind:'floor'},
    x:60,y:60,z:0,width:60,depth:36,height:30});
  const mark={kind:'point' as const,id:'floor-1',surface:'floor' as const,x:50,y:90,z:0};
  review.propose(plan,{summary:'Desk',changes:[{kind:'placeFixture',fixture}]});
  const subject=singlePreviewSubject(review.previewPlan!,review);
  expect(subject).toEqual({kind:'fixture',id:'desk'});
  expect(singlePreviewSubject(plan,review)).toBeNull();
  review.editPreview(plan,d=>{d.fixtures[0].width=66;});
  const current=review.effectivePlan(plan);
  const turn=new PlannerTurn({plan,marks:[mark]},review,[],undefined);
  const move=(markId:string)=>{
    const call={id:markId,type:'function' as const,function:{name:'moveObject',arguments:JSON.stringify({id:'desk',direction:'point',markId})}};
    turn.batch([call]);
    return turn.execute(call,()=>{});
  };
  expect(move('stale')).toHaveProperty('error');
  expect(move(mark.id)).toMatchObject({x:50,y:90,width:66});
  expect(current.fixtures[0].x).toBe(60);
  review.discard();
  expect(validSubject(review.effectivePlan(plan),subject)).toBeNull();
});

it('never guesses between multiple fixtures and refuses to move locked furniture',()=>{
  const plan=room(), review=new ProposalReview();
  const f=FixtureSchema.parse({id:'one',kind:'new',shape:'box',category:'desk',attachment:{kind:'floor'},
    x:60,y:60,z:0,width:60,depth:36,height:30});
  review.propose(plan,{summary:'Desks',changes:[
    {kind:'placeFixture',fixture:f},{kind:'placeFixture',fixture:{...f,id:'two',y:130}}]});
  expect(singlePreviewSubject(review.previewPlan!,review)).toBeNull();
  const mark={kind:'point' as const,id:'m',surface:'floor' as const,x:50,y:90,z:0};
  for(const fixture of [{...f,locked:true},{...f,kind:'real' as const,locked:true}]) {
    const turn=new PlannerTurn({plan:{...plan,fixtures:[fixture]},marks:[mark]},new ProposalReview(),[]);
    expect(turn.execute({id:'test',type:'function',function:{name:'moveObject',
      arguments:JSON.stringify({id:fixture.id,direction:'point',markId:'m'})}},()=>{})).toHaveProperty('error');
  }
});
