import { it, expect, vi } from 'vitest';
import { WorkspaceSystem } from '../src/workspace';
import { WorkspaceVoice } from '../src/ui/workspace-voice';
import { VoiceRecorder } from '../src/ai/voice';
import { answerSurface } from '../src/core/answer-card';
import { createEmptyPlan, CutoutSchema, WallSchema, FixtureSchema, OpeningSchema } from '../src/core/plan';
import { IDENTITY } from '../src/core/alignment';
import { pickMarkTarget } from '../src/core/pick';
import { INCH_M } from '../src/core/units';
import { ProposalReview } from '../src/core/proposal';

it('points through open geometry, retaining real boundaries and the actual target', () => {
  const plan = createEmptyPlan();
  for (const y of [40, 130]) {
    plan.nodes.push({id:'a'+y,x:0,y},{id:'b'+y,x:100,y});
    plan.walls.push(WallSchema.parse({id:'w'+y,a:'a'+y,b:'b'+y,kind:y===40?'existing':'new',height:96,thickness:4}));
  }
  plan.fixtures.push(FixtureSchema.parse({id:'box',kind:'new',category:'desk',shape:'box',attachment:{kind:'floor'},
    x:50,y:90,z:0,width:30,height:50,depth:24,yaw:0}));
  const ray={origin:{x:50*INCH_M,y:32*INCH_M,z:0},dir:{x:0,y:0,z:1}};
  const hit=(planned=true,fixture=true)=>pickMarkTarget(plan,IDENTITY,ray,planned,()=>fixture);
  expect(hit(false)?.wall?.id).toBe('w40');
  plan.cutouts.push(CutoutSchema.parse({id:'c',wallId:'w40',points:[{u:10,v:0},{u:90,v:0},{u:50,v:60}]}));
  expect(hit()?.fixture?.id).toBe('box');
  expect(hit(true,false)?.wall?.id).toBe('w130');
  expect(hit(false,false)).toBeNull();
  plan.cutouts=[];
  plan.openings.push(OpeningSchema.parse({id:'o',wallId:'w40',type:'door',offset:50,width:32,height:80}));
  expect(hit()?.fixture?.id).toBe('box');
  plan.openings=[];
  plan.walls[0].demolish=true;
  expect(hit()?.fixture?.id).toBe('box');
});

it('returns validated feedback for speech and history',()=>{
  const plan=createEmptyPlan(), review=new ProposalReview();
  const system=Object.assign(Object.create(WorkspaceSystem.prototype),{say:vi.fn(),request:{seconds:1}});
  const finish=(data:object)=>system.finishAIReply({store:{plan},review},data,review.requestState(plan));
  expect(finish({reply:'Done!',issue:'Could not preview.'})).toBe('Could not preview.');
  expect(finish({reply:'Preview ready.',warnings:['Door blocked.']})).toMatch(/^Check: Door blocked\./);
});

it('stops an existing reply before recording starts',async()=>{
  const stop=vi.fn();
  const voice=Object.assign(Object.create(WorkspaceVoice.prototype),{playback:{stop}});
  const record=vi.spyOn(VoiceRecorder.prototype,'record').mockRejectedValue(new Error('denied'));
  try {
    await expect(voice.listen({},true)).rejects.toThrow('denied');
    expect(stop.mock.invocationCallOrder[0]).toBeLessThan(record.mock.invocationCallOrder[0]);
  } finally { record.mockRestore(); }
});

it('offers an explicit camera action from panel-free questions',()=>{
  expect(answerSurface({camera:true},null).blocks[0]).toMatchObject({
    items:[{action:{kind:'openCamera'}},{action:{kind:'openChat'}}]
  });
});
