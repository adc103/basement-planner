import {describe,expect,it} from 'vitest';
import {runInNewContext} from 'node:vm';
import {PlannerTurn} from '../src/ai/planner-tools.js';
import type {Sandbox} from '../src/ai/code-runner.js';
import {newChat,recordExchange,questionsFor,discardCapture,exchangeLog} from '../src/capture/photo-diagnostics.js';
import {ProposalReview} from '../src/core/proposal.js';
import {createEmptyPlan as emptyPlan} from '../src/core/plan.js';
import type {Frame} from '../src/core/photo-measure.js';

// A level camera 1.5 m up, facing a flat wall 2 m away.
function wall():Frame{
  const width=192,height=144;
  return {width,height,mm:new Uint16Array(width*height).fill(2000),registered:true,
    projection:[1,0,0,0,0,4/3,0,0,0,0,-1,-1,0,0,-.2,0],
    pose:[1,0,0,0,0,1,0,0,0,0,1,0,0,1.5,0,1],transform:{theta:.4,tx:1,tz:2},epoch:0,time:0};
}
// Runs the same program the headset's worker runs.
const vmSandbox:Sandbox=async(program,data)=>{
  let out:unknown;
  const self={postMessage:(m:unknown)=>{out=m;},onmessage:undefined as undefined|((e:{data:unknown})=>void)};
  runInNewContext(program,{self});
  // A real worker gets a copy.
  self.onmessage!({data:{...data,keep:structuredClone(data.keep)}});
  return JSON.parse(JSON.stringify(out));
};
const turn=()=>new PlannerTurn({plan:emptyPlan(),marks:[],viewer:undefined as never,detectedObjects:[],epoch:0,sandbox:vmSandbox,
  photos:[{frame:wall(),context:{registration:'xr-view',depthView:{width:192,height:144,target:[.5,.5],source:'head-direction'}} as never}]},
  new ProposalReview(),[],undefined);
const run=(t:PlannerTurn,code:string)=>t.runCode({id:'1',type:'function',function:{name:'runCode',arguments:JSON.stringify({photoIndex:0,code})}},()=>{}) as
  Promise<{result?:any;drawnIn?:number[];error?:string;logs:string[]}>;

describe('the model measures with its own code',()=>{
  it('is offered instead of the app fitting tools',()=>{
    const names=turn().definitions.map(d=>d.type==='function'&&d.function.name);
    expect(names).toContain('runCode');
    expect(names).not.toContain('inspectPhotoRegion');
  });
  it('gets every reading placed in the room',async()=>{
    const out=await run(turn(),`console.log('n',readings.count);
      return {d:depthAt(.5,.5),there:project(point(.3,.6,70)),wide:distance(point(.25,.5,40),point(.75,.5,40))};`);
    expect(out.logs).toEqual(['n 27648']);
    expect(out.result.d).toBeCloseTo(2/.0254,1);
    [.3,.6,70].forEach((v,i)=>expect(out.result.there[i]).toBeCloseTo(v,3));
    expect(out.result.wide).toBeCloseTo(40,3);
  });
  it('draws what the code returns',async()=>{
    const t=turn();
    const out=await run(t,`const p=[[.25,.5],[.75,.5],[.75,.7]].map(([u,v])=>point(u,v,40));
      return {show:{subject:'box',points:p,edges:[[0,1],[1,2]]}};`);
    expect(out.drawnIn![0]).toBeCloseTo(40,0);
    expect(t.preview?.edges).toEqual([[0,1],[1,2]]);
    expect(t.preview?.subject).toBe('box');
  });
  it('shows a drawing at once and offers one correction of it',async()=>{
    const t=turn(),drafts:unknown[]=[];
    t.onDraft=shape=>drafts.push(shape);
    const draw=`return {show:{subject:'box',points:[point(.25,.5,40),point(.75,.5,40)]}};`;
    expect((await run(t,draw) as {note?:string}).note).toBeUndefined();
    expect((await run(t,draw) as {note?:string}).note).toContain('reply now');
    expect(drafts).toHaveLength(2);
    expect(t.preview?.subject).toBe('box');
  });
  it('keeps values between runs, even from a run that fails',async()=>{
    const t=turn();
    await run(t,'keep.width=31; return 1;');
    await run(t,'keep.height=35; nothing();');
    expect((await run(t,'return keep;')).result).toEqual({width:31,height:35});
    expect((await run(turn(),'return keep;')).result).toEqual({});
    expect((await run(t,"keep.big='x'.repeat(200000); return 1;")).logs.join()).toContain('too large');
    expect((await run(t,'return keep;')).result).toEqual({width:31,height:35});
  });
  it('has ready-made planes and a depth check',async()=>{
    // The wall is flat and 2 m along the camera axis.
    const out=await run(turn(),`const wall=fitPlane(within([[.2,.2],[.8,.2],[.8,.8],[.2,.8]]));
      const a=onPlane(.25,.5,wall),b=onPlane(.75,.5,wall);
      const near=[point(.25,.5,40),point(.75,.5,40)],far=[point(.25,.5,120),point(.75,.5,120)];
      return {rmse:wall.rmse,d:[project(a)[2],project(b)[2]],up:project(onPlane(.5,.3,uprightPlane(a,b)))[2],
        on:check([a,b],[[0,1]])[0],front:check(near)[0],behind:check(far)[0],floor:floor.normal};`);
    const inches=2/.0254;
    expect(out.error).toBeUndefined();
    expect(out.result.rmse).toBeLessThan(.01);
    [...out.result.d,out.result.up].forEach(d=>expect(d).toBeCloseTo(inches,1));
    expect(out.result.on).toMatchObject({samples:25,match:25,medianOffIn:0});
    expect(out.result.front.farther).toBe(25);
    expect(out.result.behind.nearer).toBe(25);
    expect(out.result.floor).toEqual([0,0,1]);
  });
  it('hands errors back so the model can fix its code',async()=>{
    expect((await run(turn(),'return nothing.here;')).error).toContain('nothing');
    expect((await run(turn(),'return {show:{points:[[0,0,0]]}};')).error).toContain('not drawn');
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
