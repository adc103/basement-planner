import {readOptics} from '../src/core/quest-optics';
import {expect,it} from 'vitest';
import {measurePath,projectDepth} from '../src/core/photo-path';
import {type Frame,type UV,project,reconstruct} from '../src/core/photo-measure';
import {rgbCamera} from '../src/core/quest-photo';
import {allCaptures,discardCapture,lastCapture,MAX_CAPTURES,recordAttempt,rememberCapture,type CaptureRecord} from '../src/capture/photo-diagnostics';

function panel():Frame{
  // A vertical circular surface, with no horizontal top.
  const width=201,mm=new Uint16Array(width*width);
  for(let i=0;i<mm.length;i++)if(Math.hypot(i%width-100,Math.floor(i/width)-100)<90)mm[i]=2000;
  return {width,height:width,mm,registered:false,epoch:1,time:1,transform:{theta:.3,tx:.1,tz:-.4},
    pose:[1,0,0,0,0,1,0,0,0,0,1,0,0,1,0,1],projection:[2,0,0,0,0,2,0,0,0,0,-1,-1,0,0,-.1,0]};
}
it('directly measures arbitrary vertical, horizontal and diagonal segments on a circular face',()=>{
  const f=panel(),points:UV[]=[[.25,.5],[.75,.5],[.5,.25],[.5,.75]];
  const result=measurePath(f,points,'depth-guide');
  expect(result.segments[0]?.horizontalIn).toBeCloseTo(39.17,0);
  expect(result.segments[1]?.distanceIn).toBeCloseTo(27.7,0);
  expect(result.segments[2]?.riseIn).toBeCloseTo(-39.17,0);
  expect(()=>measurePath(f,points,'photo')).toThrow();
  expect(measurePath(f,[...points,[0,0]],'depth-guide').segments.at(-1)).toBeNull();
});
it('projects tilted RGB rays and rejects a gap without connecting other spans',()=>{
  const f=panel();
  const settings={width:640,height:480,lensCalibration:[1167,1167,869,860,0],
    lensRotation:{x:-.99559,y:.00459,z:-.00253,w:.09366},
    lensTranslation:{x:-.032,y:-.017,z:-.064}};
  f.quest={viewer:f.pose.slice(),side:-1,optics:readOptics(settings,640,480,-1)};
  const rgb=rgbCamera(f,f.pose,-1);
  const points=([ [.27,.5],[.72,.5],[.5,.5],[.5,.68] ] as UV[]).map(p=>project(rgb,reconstruct(f,p,2000))!);
  expect(measurePath(f,points,'photo').segments[0]?.distanceIn).toBeCloseTo(35.3,0);
  let checked=0;
  projectDepth(f,rgb,(i,u,v)=>{
    if(i%471!==0)return;
    const at=project(rgb,reconstruct(f,[(i%201+.5)/201,(Math.floor(i/201)+.5)/201],2000))!;
    expect(Math.hypot(u-at[0],v-at[1])).toBeLessThan(.001);checked++;
  });
  expect(checked).toBeGreaterThan(10);
  for(let y=88;y<=112;y++)f.mm.fill(0,y*201+88,y*201+113);
  const result=measurePath(f,points,'photo');
  expect(result.segments[0]).toBeTruthy();
  expect(result.segments.slice(1)).toEqual([null,null]);
});
it('records attempts on the matching shot and ignores other frames and late results after clear',()=>{
  discardCapture();
  const f=panel(),r:CaptureRecord={photo:new Blob(),frame:f,evidence:{},timestamp:'test',diagnostics:{},attempts:[]};
  rememberCapture(r);
  const attempt={name:'probeSurface',args:{photoIndex:0},result:{}};
  recordAttempt(panel(),attempt);recordAttempt(f,attempt);
  expect(lastCapture()?.attempts).toHaveLength(1);
  discardCapture();recordAttempt(f,attempt);expect(lastCapture()).toBeUndefined();
});

it('round trips binary depth and capture metadata even when previews are unavailable',async()=>{
  const {exportCapture}=await import('../src/capture/photo-export');
  const {unzipSync,strFromU8}=await import('fflate');
  const f=panel();
  const r:CaptureRecord={timestamp:'test',photo:new Blob(['rgb']),guide:new Blob(['guide']),frame:f,
    evidence:{raw:new Uint8Array([0,1,2,3])},diagnostics:{},attempts:[]};
  const blob=await exportCapture(r,'redacted report');
  const files=unzipSync(new Uint8Array(await blob.arrayBuffer()));
  expect(strFromU8(files['photo.jpg'])).toBe('rgb');
  expect(strFromU8(files['depth-guide.jpg'])).toBe('guide');
  expect(files['readback.bin']).toEqual(r.evidence.raw);
  expect(new DataView(files['depth-mm.u16'].buffer).getUint16(2*(100*201+100),true)).toBe(2000);
  const meta=JSON.parse(strFromU8(files['capture.json']));
  expect(meta.frame.pose).toEqual(f.pose);
  expect(meta.frame.mm).toBeUndefined();
  expect(meta.verified).toBe(true);
});

it('keeps the last shots, oldest first, and exports each in its own folder',async()=>{
  const {exportCaptures}=await import('../src/capture/photo-export');
  const {unzipSync,strFromU8}=await import('fflate');
  const shot=(name:string):CaptureRecord=>({timestamp:name,photo:new Blob([name]),frame:panel(),
    evidence:{},diagnostics:{},attempts:[]});
  discardCapture();
  for(let i=0;i<MAX_CAPTURES+2;i++)rememberCapture(shot('s'+i));
  expect(allCaptures().map(r=>r.timestamp)).toEqual(Array.from({length:MAX_CAPTURES},(_,i)=>'s'+(i+2)));
  const first=allCaptures()[0]!;
  recordAttempt(first.frame,{name:'probeSurface',args:{photoIndex:0},result:{}});
  expect(first.attempts).toHaveLength(1);
  expect(lastCapture()?.attempts).toHaveLength(0);
  const blob=await exportCaptures(allCaptures().slice(0,2),'report');
  const files=unzipSync(new Uint8Array(await blob.arrayBuffer()));
  expect(strFromU8(files['report.txt']!)).toBe('report');
  expect(strFromU8(files['shot-01/photo.jpg']!)).toBe('s2');
  expect(strFromU8(files['shot-02/photo.jpg']!)).toBe('s3');
  expect(JSON.parse(strFromU8(files['shot-02/capture.json']!)).timestamp).toBe('s3');
  expect(files['photo.jpg']).toBeUndefined();
  discardCapture();expect(allCaptures()).toHaveLength(0);
});

it('puts each question, its answer and its steps in the export, without the key',async()=>{
  const {exportCaptures}=await import('../src/capture/photo-export');
  const {recordExchange}=await import('../src/capture/photo-diagnostics');
  const {unzipSync,strFromU8}=await import('fflate');
  discardCapture();
  const f=panel();
  const r:CaptureRecord={timestamp:'t',photo:new Blob(['rgb']),frame:f,evidence:{},diagnostics:{},attempts:[]};
  recordExchange({at:'t',model:'m',question:'How big?',seconds:12.3,reply:'30 in',tools:[{name:'viewPhoto',arguments:'{}'}],frames:[f,undefined]});
  const files=unzipSync(new Uint8Array(await (await exportCaptures([r],'report')).arrayBuffer()));
  expect(JSON.parse(strFromU8(files['questions.json']!))).toEqual([{chat:1,at:'t',model:'m',question:'How big?',seconds:12.3,
    reply:'30 in',tools:[{name:'viewPhoto',arguments:'{}'}],photos:['this shot','not kept']}]);
  discardCapture();
});
