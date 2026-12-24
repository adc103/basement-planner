import {describe,expect,it} from 'vitest';
import {PlannerTurn} from '../src/ai/planner-tools.js';
import {newChat,recordExchange,questionsFor,discardCapture,exchangeLog} from '../src/capture/photo-diagnostics.js';
import {ProposalReview} from '../src/core/proposal.js';
import {createEmptyPlan as emptyPlan} from '../src/core/plan.js';
import type {Frame} from '../src/core/photo-measure.js';

// A level camera 1.5 m up, facing a flat wall 2 m away.
function wall():Frame{
  const width=192,height=144;
  return {width,height,mm:new Uint16Array(width*height).fill(2000),registered:true,
    projection:[1,0,0,0,0,4/3,0,0,0,0,-1,-1,0,0,-.2,0],
    pose:[1,0,0,0,0,1,0,0,0,0,1,0,0,1.5,0,1],transform:{theta:0,tx:0,tz:0},epoch:0,time:0};
}
const turn=()=>new PlannerTurn({plan:emptyPlan(),marks:[],viewer:undefined as never,detectedObjects:[],epoch:0,
  photos:[{frame:wall(),context:{registration:'xr-view',depthView:{width:192,height:144,target:[.5,.5],source:'head-direction'}} as never}]},
  new ProposalReview(),[],undefined);
const call=(args:object)=>({id:'1',type:'function' as const,function:{name:'inspectPhotoRegion',arguments:JSON.stringify(args)}});

describe('the model reads depth and places points itself',()=>{
  it('writes out the depth of each photo',()=>{
    const notes=turn().depthNotes();
    expect(notes).toContain('Depth readings for photo 0.');
    expect(notes).toContain(' 79 79 ');
  });
  it('places points at the distances the model chose',()=>{
    const t=turn();
    const out=t.execute(call({photoIndex:0,view:'photo',points:[[.25,.5],[.75,.5]],distancesIn:[40,40]}),()=>{}) as {segments:{distanceIn:number}[]};
    // Half the picture of a 90 degree lens at 40 in is 40 in across.
    expect(out.segments[0]!.distanceIn).toBeCloseTo(40,1);
    expect(t.preview?.points).toHaveLength(2);
  });
  it('asks for one distance per point',()=>{
    const out=turn().execute(call({photoIndex:0,view:'photo',points:[[.2,.5],[.8,.5]],distancesIn:[40]}),()=>{});
    expect(out).toHaveProperty('error');
  });
});

describe('testing across chats',()=>{
  it('keeps every question asked about a shot, numbered by chat',()=>{
    discardCapture();
    const f=wall(),entry=(question:string)=>({at:'',model:'m',question,seconds:1,tools:[],frames:[f]});
    recordExchange(entry('how wide?'));newChat();newChat();
    recordExchange(entry('how tall?'));recordExchange(entry('how wide?'));
    expect(questionsFor(f)).toEqual(['how wide?','how tall?']);
    expect(exchangeLog([]).map(e=>e.chat)).toEqual([1,2,2]);
    discardCapture();
  });
});

describe('flat surfaces',()=>{
  const outline=[[.25,.25],[.75,.25],[.75,.75],[.25,.75]];
  const run=(args:object)=>turn().execute(call({photoIndex:0,view:'photo',outline,distancesIn:[89,79,79,89],...args}),()=>{}) as
    {distancesUsedIn:number[];surfaces:{flat:boolean}[];error?:string};
  it('takes corner distances from the whole surface',()=>{
    const out=run({face:true});
    expect(out.distancesUsedIn).toEqual([79,79,79,79]);
    expect(out.surfaces[0]!.flat).toBe(true);
  });
  it('keeps chosen distances when the outline is not a surface',()=>{
    expect(run({face:false}).distancesUsedIn).toEqual([89,79,79,89]);
  });
  it('keeps them when only background is inside',()=>{
    expect(run({distancesIn:[40,40,40,40],face:true}).distancesUsedIn).toEqual([40,40,40,40]);
  });
  it('asks whether an outline is flat',()=>{
    expect(run({})).toHaveProperty('error');
  });
});
