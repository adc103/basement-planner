import { ProposalReview } from '../src/core/proposal';
import { pointedFollowUp, singlePreviewSubject } from '../src/core/ai-followup';
import { expect, it } from 'vitest';
import { followUpSubject, measureSubject, validSubject } from '../src/core/ai-followup';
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
  const answer=measureSubject(plan,wall,'How long is this wall?')!;
  expect(answer.focus[0].label).toBe(`10' 4 1/2"`);
  expect(spokenText(answer.reply)).toContain('10 feet 4.5 inches');
  plan.walls[0].height=90;
  const next=followUpSubject(plan,'And the height?',wall);
  expect(measureSubject(plan,next,'And the height?')?.reply).toContain(`7' 6"`);
  expect(measureSubject(plan,next,'How thick is it?')?.reply).toContain('5 1/2"');
  plan.walls[0].demolish=true;
  expect(followUpSubject(plan,'How tall is it?',wall)).toBeNull();
  expect(validSubject(plan,{kind:'door',id:'d'})).toBeNull();
});

it('answers literal opening and fixture questions only',()=>{
  const plan=room(), door={kind:'door',id:'d'}, fixture={kind:'fixture',id:'f'};
  plan.fixtures.push(FixtureSchema.parse({id:'f',kind:'new',shape:'box',category:'table',attachment:{kind:'floor'},
    x:60,y:60,z:0,width:60,depth:36,height:30}));
  expect(measureSubject(plan,door,'How wide is this door?')?.reply).toContain(`2' 8"`);
  expect(measureSubject(plan,fixture,'How deep is it?')?.reply).toContain(`3' 0"`);
  expect(measureSubject(plan,fixture,'How wide is this door?')).toBeUndefined();
  expect(measureSubject(plan,wall,'How tall is it and can you shorten it?')).toBeUndefined();
  expect(measureSubject(plan,wall,'How tall is it in meters?')).toBeUndefined();
  expect(followUpSubject(plan,'What about this room?',wall)).toBeNull();
  plan.fixtures=[];
  expect(followUpSubject(plan,'Rotate it',fixture)).toBeNull();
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
  expect(pointedFollowUp(current,'Could you move it over here?',subject,null,mark))
    .toEqual({subject,destination:mark.id});
  const dimensions=pointedFollowUp(current,'And the width?',subject,null,mark);
  expect(measureSubject(current,dimensions!.subject,'And the width?')?.reply).toContain(`5' 6"`);
  expect(pointedFollowUp(current,'Move it here',subject,wall,mark)).toBeNull();
  expect(pointedFollowUp(current,'Move it here',subject,null,{...mark,z:32})).toBeNull();
  expect(pointedFollowUp(current,'Put this here',subject,null,mark)).toBeNull();
  review.discard();
  expect(pointedFollowUp(review.effectivePlan(plan),'Move it here',subject,null,mark)).toBeNull();
});

it('never guesses between several changed fixtures or repositions real or locked ones',()=>{
  const plan=room(), review=new ProposalReview();
  const f=FixtureSchema.parse({id:'one',kind:'new',shape:'box',category:'desk',attachment:{kind:'floor'},
    x:60,y:60,z:0,width:60,depth:36,height:30});
  review.propose(plan,{summary:'Desks',changes:[
    {kind:'placeFixture',fixture:f},{kind:'placeFixture',fixture:{...f,id:'two',y:130}}]});
  expect(singlePreviewSubject(review.previewPlan!,review)).toBeNull();
  const mark={kind:'point' as const,id:'m',surface:'floor' as const,x:50,y:90,z:0};
  for(const fixture of [{...f,locked:true},{...f,kind:'real' as const}]) {
    expect(pointedFollowUp({...plan,fixtures:[fixture]},'Move it here',{kind:'fixture',id:'one'},null,mark)).toBeNull();
  }
});
