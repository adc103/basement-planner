import {afterEach,expect,it,vi} from 'vitest';
import {fitLandmarks,type GeometryInput} from '../src/core/landmark-fit';
import {project,type Frame} from '../src/core/photo-measure';
import {createEmptyPlan} from '../src/core/plan';
import {ProposalReview} from '../src/core/proposal';
import {PlannerTurn} from '../src/ai/planner-tools';
import {defaultAIConfig} from '../src/ai/config';
import {aiService} from '../src/ai/service';
import * as client from '../src/ai/client';
import * as local from '../src/ai/landmarks';

function panel():GeometryInput{
  const width=160,height=160;
  const frame:Frame={width,height,registered:true,epoch:1,time:1,mm:new Uint16Array(width*height).fill(2000),
    transform:{theta:.3,tx:.1,tz:-.4},pose:[1,0,0,0,0,1,0,0,0,0,1,0,0,1,0,1],
    projection:[2,0,0,0,0,2,0,0,0,0,-1,-1,0,0,-.1,0]};
  return {frame,lens:frame,width,height,rgba:new Uint8ClampedArray(width*height*4),
    kind:'face',subject:'panel',points:[[.25,.25],[.75,.25],[.75,.75],[.25,.75]]};
}
afterEach(()=>{vi.restoreAllMocks()});

it('preserves measured depth and projects the plan preview back to each marked corner',()=>{
  const input=panel(),result=fitLandmarks(input);
  expect(result.dimensionsIn).toEqual({shortSide:39.37,longSide:39.37});
  expect(result.validation.absolute).toBeCloseTo(0);
  result.preview.points.forEach((p,i)=>{
    const uv=project(input.frame,p)!;
    expect(uv[0]).toBeCloseTo(input.points[i][0],4);
    expect(uv[1]).toBeCloseTo(input.points[i][1],4);
  });
});

it('rejects crossed corners, missing floor, empty scan and missing calibration',async()=>{
  const data=panel(),[a,b,c,d]=data.points;
  expect(()=>fitLandmarks({...data,points:[a,c,b,d]})).toThrow(/convex/);
  expect(()=>fitLandmarks({...data,kind:'rail',points:Array(10).fill(a)})).toThrow(/floor/);
  data.frame.mm.fill(0);
  expect(()=>fitLandmarks(data)).toThrow(/depth/);
  await expect(local.fitPhoto({...data.frame,registered:false},new Blob(),data)).rejects.toThrow(/calibration/);
});

it('answers a simple photo measurement in one model turn with an editable preview',async()=>{
  const data=panel(),{frame,kind,subject,points}=data,plan=createEmptyPlan();
  const photos=[{frame,blob:new Blob(['photo'],{type:'image/jpeg'}),context:{
    registration:'xr-view' as const,cameraPosition:[0,1,0] as [number,number,number],lookDirection:[0,0] as [number,number],
    roomId:null,centerHit:null}}];
  const tools=new PlannerTurn({plan,marks:[],photos,epoch:1},new ProposalReview(),[]);
  const draft=vi.fn();
  tools.onDraft=draft;
  vi.spyOn(local,'fitPhoto').mockResolvedValue(fitLandmarks(data));
  const complete=vi.fn<ReturnType<typeof client.createAIClient>['complete']>(async(_m,_s,_l,_t,batch)=>{
    expect(batch?.think).toBe(false);
    batch!.calls.push({id:'test',type:'function',function:{name:'measureLandmarks',
      arguments:JSON.stringify({photoIndex:0,kind,subject,points,dimensionsOnly:true})}});
    return '';
  });
  vi.spyOn(client,'createAIClient').mockReturnValue({complete,answeredBy:'test',sdk:{} as ReturnType<typeof client.createAIClient>['sdk']});
  const result=await aiService.ask({tools,photos,plan,marks:[],selection:null,prompt:'Measure this panel',config:defaultAIConfig()});
  expect(result.reply).toContain('39.4″');
  expect(complete).toHaveBeenCalledOnce();
  expect(draft).toHaveBeenCalledOnce();
  expect(tools.previewFrame).toBe(frame);
});
