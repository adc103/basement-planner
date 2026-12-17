import { expect, it } from 'vitest';
import { createPlanSession } from '../src/app/planSession';
import { PlanEditTarget } from '../src/app/edit-target';
import { PreviewConversation } from '../src/app/preview-conversation';
import { followUpSubject, previewCommand } from '../src/core/ai-followup';
import { addOpening, addWallBetween } from '../src/core/ops';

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
  const ask=(text:string,selection:typeof desk|null=desk)=>
    chat.revise(session,edit,previewCommand(text)!,selection,viewer,[]);
  return {session,store,review,edit,chat,door,wall,ask};
}

it('moves relative to the user from the adjusted pose, preserving other operations and undo',()=>{
  const {store,review,edit,ask}=setup();
  review.propose(store.plan,{summary:'Office',changes:[placement,{kind:'patchSettings',patch:{defaultFloorFinish:'lvp'}}]});
  edit.edit('Resize',d=>{d.fixtures[0].width=44;d.fixtures[0].y=72;});
  const prompt='Move that a little farther left.';
  expect(followUpSubject(review.previewPlan!,prompt,desk)).toEqual(desk);
  expect(ask(prompt).reply).toContain('6" left');
  expect(review.previewPlan!.fixtures[0]).toMatchObject({x:80,y:66,width:44});
  ask('Another 1 foot forward');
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
  expect(previewCommand('Move that left and paint it blue')).toBeUndefined();
  expect(previewCommand('Move that 20 meters left')).toBeUndefined();
  ask('Move that left',null);
  const result=chat.revise(session,edit,previewCommand('Move it 24 inches left')!,desk,viewer,
    [{label:'cabinet',center:[80,56,15],size:[20,18,30]}]);
  expect(result.reply).toContain('unchanged');
  review.setComparisonFade(0);
  ask('Move it left');
  expect(review.previewPlan).toBe(old);
  expect(edit.canUndo).toBe(false);
  expect(store.plan.fixtures).toHaveLength(0);
});

it.each(['patchOpening','deleteOpening'])('restores just the original door after %s',kind=>{
  const {store,review,door,edit,ask}=setup();
  review.propose(store.plan,{summary:'Options',changes:[placement,{kind,id:door,patch:{width:36}}]});
  const before=review.previewPlan;
  expect(ask('Actually, keep the original door.',null).reply).toContain('Restored');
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
  ask('Try the other color',desk);
  expect(review.previewPlan).toBe(old);
  expect(ask('Try the other color',target).reply).toContain('Sage');
  expect(ask('Try the other color',target).reply).toContain('Navy');
  expect(Object.keys(review.previewPlan!.materials)).toHaveLength(1);
  expect(store.plan.walls[0].materialId).toBeUndefined();
  review.discard();
  review.propose(store.plan,{summary:'Replacement',changes:[placement]});
  const next=review.previewPlan;
  ask('Try the other color',target);
  expect(review.previewPlan).toBe(next);
});
