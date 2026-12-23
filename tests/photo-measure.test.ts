import {measureSurface} from '../src/core/photo-surface';
import {questProfile,questTable,rgbCamera,ShutterMotion} from '../src/core/quest-photo';
import { measureTop } from '../src/core/photo-rectangle';
import { paintGuide } from '../src/capture/depth-guide';
import { jpegMessage } from '../src/ai/client';
import { inspectTop } from '../src/core/photo-top';
import { spatialFrame } from '../src/capture/spatial-frame';
import { surfaceProbe } from '../src/tools/surface-probe';
import { roomState } from '../src/app/plan-space';
import { expect, it } from 'vitest';
import { calibrationPatch, combine, describeRegion, probe, project, reconstruct, region, span, type Frame } from '../src/core/photo-measure';
import { INCH_M } from '../src/core/units';
import { PlannerTurn } from '../src/ai/planner-tools';
import { createPlanSession } from '../src/app/planSession';
import type { AIPhotoContext } from '../src/core/aiContext';

function frame():Frame{
  const f:Frame={width:101,height:101,mm:new Uint16Array(101*101).fill(3000),
    projection:[2,0,0,0,0,2,0,0,0,0,-1,-1,0,0,-.1,0],
    pose:[1,0,0,0,0,1,0,0,0,0,1,0,0,1,0,1],
    epoch:1,time:0,registered:true,transform:{theta:0,tx:0,tz:0}};
  for(let y=30;y<=70;y++)f.mm.fill(2000,y*101+20,y*101+81);
  return f;
}
it('reconstructs axial depth off axis, including asymmetric projection and rotated plan',()=>{
  const f=frame();
  f.projection[8]=.1;f.projection[9]=-.04;
  f.transform={theta:Math.PI/2,tx:1,tz:2};
  const a=reconstruct(f,[.2,.3],2000),b=reconstruct(f,[.8,.3],2000);
  expect(a.x).toBeCloseTo(-4/INCH_M,2);
  expect(a.z).toBeCloseTo(1.36/INCH_M,2);
  expect(span(a,b).distanceIn).toBeCloseTo(1.2/INCH_M,1);
  expect(project(f,a)![0]).toBeCloseTo(.2,3);
  expect(project(f,a)![1]).toBeCloseTo(.3,3);
  expect(project(f,{...a,x:500})).toBeUndefined();
});
it('isolates an object from its background and reports only visible spans',()=>{
  const f=frame(),r=region(f,[.5,.5]);
  expect(r.count).toBe(61*41);
  expect(r.clipped).toBe(false);
  const result=describeRegion(f,r);
  expect(result.across?.distanceIn).toBeCloseTo(120/101/INCH_M,1);
  expect(result.vertical?.distanceIn).toBeCloseTo(80/101/INCH_M,1);
  expect(probe(f,[.5,.5]).normal).toEqual([0,1,0]);
  expect(region(f,[.5,.5],[.3,.4,.7,.6]).clipped).toBe(true);
});
it('refuses invalid, missing and isolated samples',()=>{
  const f=frame();
  expect(()=>probe(f,[-.1,.2])).toThrow();
  f.mm.fill(0);
  expect(()=>probe(f,[.5,.5])).toThrow();
  f.mm[5100]=2300;
  expect(()=>probe(f,[.5,.5])).toThrow();
});
it('checks overlap, alignment and clipping across views',()=>{
  const view=(f:Frame)=>({f,r:region(f,[.5,.5])});
  const a=view(frame()),b=frame();
  b.pose[12]=.1;
  expect(combine([a,view(b)],0).observedExtentsIn[1]).toBe(0);
  b.epoch=2;
  expect(()=>combine([a,view(b)],0)).toThrow(/alignment/);
  b.epoch=1;b.pose[12]=5;
  expect(()=>combine([a,view(b)],0)).toThrow(/overlapping/);
  expect(()=>combine([{f:b,r:region(b,[.1,.1])}],0)).toThrow(/boundary/);
});
it('restricts JPEG points to registered views and keeps raw depth out of tool results',()=>{
  const {store,review}=createPlanSession({storage:null});
  const f=frame();
  const context:AIPhotoContext={registration:'head-direction-only',roomId:null,cameraPosition:[0,0,0],
    lookDirection:[0,-1],centerHit:null,depthView:{width:101,height:101,target:[.5,.5],source:'view-center'}};
  const turn=new PlannerTurn({plan:store.plan,marks:[{id:'p',kind:'point',surface:'wall',x:0,y:0,z:0}],
    photos:[{context,frame:f}],epoch:1},review,[]);
  const run=(name:string,args:unknown)=>turn.execute({id:'t',type:'function',function:{name,arguments:JSON.stringify(args)}},()=>{});
  expect(turn.definitions).toHaveLength(13);
  const line={photoIndex:0,start:[.25,.5],end:[.75,.5]};
  expect(run('measurePhoto',line)).toHaveProperty('error');
  expect(run('probeSurface',{photoIndex:0})).toHaveProperty('point');
  expect(run('probeSurface',{photoIndex:1})).toHaveProperty('error');
  expect(run('measureBetween',{from:{markId:'p'},to:{photoIndex:0}})).toHaveProperty('distanceIn');
  context.registration='xr-view';
  expect(turn.definitions).toHaveLength(14);
  const result=run('measurePhoto',line);
  expect(result).toHaveProperty('distanceIn');
  expect(JSON.stringify(result)).not.toContain('"mm"');
  expect(run('inspectObject',{views:[{photoIndex:0}],yaw:0})).toHaveProperty('observedExtentsIn');
  expect(run('inspectPhotoRegion',{photoIndex:0})).toHaveProperty('across');
  expect(turn.edited).toBe(false);
  f.epoch++;
  expect(run('measurePhoto',line)).toHaveProperty('error');
});

it('copies the active CPU frame, rejects a hidden scan and separates hand aim from the shutter',async()=>{
  const f=frame();
  const data=new Float32Array(f.mm.length).fill(2);
  const matrix=new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
  const view={projectionMatrix:f.projection,transform:{matrix:f.pose}};
  const xr={getSession:()=>({depthUsage:'cpu-optimized',depthDataFormat:'float32'}),
    getReferenceSpace:()=>({}),getFrame:()=>({getViewerPose:()=>({views:[view]}),
      getDepthInformation:()=>({width:f.width,height:f.height,rawValueToMeters:1,data:data.buffer,normDepthBufferFromNormView:{matrix}})})};
  const renderer={xr,getContext:()=>({})} as unknown as Parameters<typeof spatialFrame>[0];
  const ctx:AIPhotoContext={registration:'head-direction-only',cameraPosition:[0,0,1/INCH_M],lookDirection:[0,-1],
    gazeDirection:[0,-1,0],centerHit:null,roomId:null,
    physicalHit:{kind:'surface',source:'scan-box',point:[0,-3/INCH_M,1/INCH_M],distanceIn:3/INCH_M,objectSizeIn:[45,46,47]}};
  const signal=new AbortController().signal;
  surfaceProbe.hit=true;
  surfaceProbe.p.set(.5,1,-2);
  const old=roomState.ready;
  roomState.ready=true;
  try{
    const extra=await spatialFrame(renderer,f.transform,undefined,signal,false);
    expect(extra?.frame.mm[5100]).toBe(2000);
    expect(extra?.image).toBeUndefined();
    expect(ctx.depthView).toBeUndefined();
    const shot=spatialFrame(renderer,f.transform,ctx,signal,false);
    data.fill(0);
    const result=await shot;
    expect(result?.frame.mm[5100]).toBe(2000);
    expect(ctx.physicalHit?.depthCheck).toBe('conflict');
    expect(ctx.physicalHit?.objectSizeIn).toBeUndefined();
    expect(ctx.depthView?.target).toEqual([.5,.5]);
    expect(ctx.depthView?.pointer).toBeDefined();
    expect(JSON.stringify(ctx)).not.toContain('"mm"');
    expect(await spatialFrame(renderer,f.transform,ctx,signal,false)).toBeUndefined();
  }finally{surfaceProbe.hit=false;roomState.ready=old;}
});

it('does not trust a unity scale on an unsigned-short frame without independent physical agreement',async()=>{
  const {decodePixels}=await import('../src/capture/depth-units');
  const f=frame(),pixels=new Uint8Array(f.mm.length*4);
  const pointer=reconstruct(f,[.5,.5],2000);
  for(let i=0;i<f.mm.length;i++)pixels.set([0,0,208,7],i*4);
  expect(decodePixels(f,pixels,true,pointer).count).toBe(10201);
  expect(f.mm[5100]).toBe(2000);
  expect(decodePixels(f,pixels,true,{...pointer,y:pointer.y+6}).count).toBe(0);
  expect(f.mm.some(Boolean)).toBe(false);
  expect(decodePixels(f,pixels,true).count).toBe(0);
  pixels.fill(0);
  expect(decodePixels(f,pixels,true,pointer).rawRange).toBe('empty');
});

it('measures two tracked hits without camera registration or a depth frame',()=>{
  const {store,review}=createPlanSession({storage:null});
  const shot=(x:number):{context:AIPhotoContext}=>({context:{cameraPosition:[0,0,60],lookDirection:[0,-1],
    roomId:null,centerHit:null,pointerHit:{point:[x,10,36],epoch:2,nearAim:true}}});
  const photos=[shot(0),shot(48)];
  const turn=new PlannerTurn({plan:store.plan,marks:[],photos,epoch:2},review,[]);
  const run=()=>turn.execute({id:'r',type:'function',function:{name:'measureBetween',
    arguments:JSON.stringify({from:{photoIndex:0,pointer:true},to:{photoIndex:1,pointer:true}})}},()=>{});
  expect(run()).toMatchObject({distanceIn:48});
  photos[1].context.pointerHit!.epoch++;
  expect(run()).toHaveProperty('error');
});

it('accepts normalized depth only when the same point agrees with the physical hit test',async()=>{
  const {decodeDepthComponent}=await import('../src/capture/depth-units');
  const f=frame(),pixels=new Uint8Array(f.mm.length*4);
  const pointer=reconstruct(f,[.5,.5],2000);
  const raw=Math.round(65535*(1/.1-1/2)/(1/.1-1/100));
  for(let i=0;i<f.mm.length;i++)pixels.set([0,0,raw%256,raw>>8],i*4);
  expect(decodeDepthComponent(f,pixels,.1,100,pointer).count).toBe(10201);
  expect(Math.abs(f.mm[5100]-2000)).toBeLessThan(2);
  expect(decodeDepthComponent(f,pixels,.05,100,pointer).count).toBe(0);
  expect(decodeDepthComponent(f,pixels,.1,100).count).toBe(0);
  expect(f.mm.some(Boolean)).toBe(false);
});

it('retains decoded counts and pointer error for a rejected Quest depth capture',async()=>{
  const {decodeDepthComponent}=await import('../src/capture/depth-units');
  const f=frame(),bytes=new Uint8Array(f.mm.length*4),raw=Math.round(.95*65535);
  for(let i=0;i<f.mm.length;i++)bytes.set([0,0,raw%256,raw>>8],i*4);
  const result=decodeDepthComponent(f,bytes,.1,Infinity,reconstruct(f,[.5,.5],1500));
  expect(result.count).toBe(0);
  expect(result.verification.decoded).toBe(10201);
  expect(result.verification.reason).toBe('pointer mismatch');
  expect(result.verification.pointerErrorIn).toBeGreaterThan(19);
  expect(f.mm.some(Boolean)).toBe(false);
});

it('requires distributed agreement across independent physical surfaces without a pointer',async()=>{
  const {decodeDepthComponent}=await import('../src/capture/depth-units');
  const f=frame(),bytes=new Uint8Array(f.mm.length*4);
  for(let i=0;i<f.mm.length;i++){
    const raw=Math.round(65535*(1-.1/(i%101<50?2:3)));
    bytes.set([0,0,raw%256,raw>>8],i*4);
  }
  const wall=(x:number,w:number,z:number)=>({label:'wall',points:[
    {x,y:.1,z},{x:x+w,y:.1,z},{x:x+w,y:1.9,z},{x,y:1.9,z}]});
  const a=wall(-.9,.8,-2),b=wall(.15,1.2,-3);
  b.points.push(b.points[0]);
  expect(decodeDepthComponent(f,bytes,.1,Infinity,undefined,[a]).count).toBe(0);
  expect(decodeDepthComponent(f,bytes,.1,Infinity,undefined,[a,{...b,label:'planned'}]).count).toBe(0);
  const accepted=decodeDepthComponent(f,bytes,.1,Infinity,undefined,[a,b]);
  expect(accepted.verification.reason).toBe('scanned surfaces');
  expect(accepted.count).toBe(10201);
  expect(decodeDepthComponent(f,bytes,.2,Infinity,undefined,[a,b]).count).toBe(0);
});

it('never validates a cleared depth texture as a one-meter surface',async()=>{
  const {decodeDepthComponent}=await import('../src/capture/depth-units');
  const f=frame(),bytes=new Uint8Array(f.mm.length*4);
  for(let i=0;i<f.mm.length;i++)bytes.set([232,3,255,255],i*4);
  const result=decodeDepthComponent(f,bytes,.1,Infinity,reconstruct(f,[.5,.5],1000));
  expect(result.verification.decoded).toBe(0);
  expect(result.count).toBe(0);
  expect(f.mm.some(Boolean)).toBe(false);
});

it('keeps calibration local to the measured patch and skips the background and gaps',()=>{
  const f=frame(),target:[number,number]=[.5,.5];
  const center=probe(f,target).point;
  for(let y=0;y<f.height;y++)f.mm.fill(3000,y*101+54,(y+1)*101);
  const dots=calibrationPatch(f,target);
  expect(dots.length).toBeGreaterThan(5);
  expect(dots.length).toBeLessThanOrEqual(113);
  for(const p of dots){
    expect(p.y).toBe(center.y);
    expect(span(center,p).distanceIn).toBeLessThanOrEqual(8);
  }
  f.mm[5100]=0;
  expect(calibrationPatch(f,target)).toEqual([]);
});

it('tests visible sections of large concave scan polygons and preserves their gaps',async()=>{
  const {verifyDepth}=await import('../src/capture/depth-validation');
  const f=frame();
  f.mm.fill(2000);
  const wall={label:'wall',points:[[-20,-20],[20,-20],[20,20],[0,20],[0,0],[-20,0]].map(([x,y])=>({x,y,z:-2}))};
  const r=verifyDepth(f,undefined,[wall],f.mm.length);
  expect(r.scan).toContain('1 valid polygons, 50 in-view rays');
  expect(r.matches).toBe(50);
  expect(r.reason).not.toBe('scanned surfaces');
  expect(verifyDepth(f,undefined,[],f.mm.length).scan).toContain('no physical planes');
  expect(verifyDepth(f,undefined,[{...wall,label:'planned'}],f.mm.length).tested).toBe(0);
});

// Synthetic depth from a 45-degree downward view. The far edge is well
// beyond the generic region grower's 14% axial depth limit.
function tableFrame(mode='complete'){
  const f=frame(),c=Math.SQRT1_2,top=17*INCH_M;
  const w=256;
  f.width=f.height=w;f.mm=new Uint16Array(w*w);
  f.projection[0]=f.projection[5]=1.2;
  f.pose=[1,0,0,0,0,c,-c,0,0,c,c,0,0,top+1,1,1];
  f.registered=false;
  const a=Math.PI/6;
  for(let i=0;i<w*w;i++){
    const u=(2*(i%w+.5)/w-1)/1.2,v=(1-2*(Math.floor(i/w)+.5)/w)/1.2;
    const d=1/(c*(1-v)),x=u*d/INCH_M,y=(1-c*(1+v)*d)/INCH_M;
    const r=x*Math.cos(a)+y*Math.sin(a),s=y*Math.cos(a)-x*Math.sin(a);
    const inside=mode==='round'?Math.hypot(r,s)<18:Math.abs(s)<14&&r>=-20&&(mode==='cropped'||r<=20);
    const outside=r>20&&Math.abs(s)<18;
    const interior=r>3&&r<16&&Math.abs(s)<7;
    const depth=interior&&mode==='clutter'?d*.8:interior&&mode==='hole'?0:
      inside?d:outside&&mode==='missing'?0:outside&&mode==='blocked'?d*.8:d*(1+top);
    if(depth>0&&depth<15)f.mm[i]=Math.round(depth*1000);
  }
  return f;
}

it('returns a supported top through the unregistered pointer tool and reports the evidence',()=>{
  const f=tableFrame(),{store,review}=createPlanSession({storage:null});
  const context:AIPhotoContext={registration:'head-direction-only',roomId:null,cameraPosition:[0,0,0],
    lookDirection:[0,-1],centerHit:null,depthView:{width:256,height:256,target:[.5,.5],pointer:[.5,.5],source:'physical-pointer'}};
  const turn=new PlannerTurn({plan:store.plan,marks:[],photos:[{context,frame:f}],epoch:1},review,[]);
  const inspect=(args:object)=>turn.execute({id:'t',type:'function',function:{name:'inspectPhotoRegion',arguments:JSON.stringify(args)}},()=>{});
  const result=inspect({photoIndex:0,pointer:true}) as {horizontalTop:{longSideIn:number;shortSideIn:number;elevationIn:number}};
  expect(Math.abs(result.horizontalTop.longSideIn-40)).toBeLessThanOrEqual(2);
  expect(Math.abs(result.horizontalTop.shortSideIn-28)).toBeLessThanOrEqual(2);
  expect(result.horizontalTop.elevationIn).toBe(17);
  expect(turn.regionChecks[0]).toContain('pointer four supported edges');
  expect(inspect({photoIndex:0,at:[.5,.5]})).toHaveProperty('error');
  expect(turn.regionChecks[1]).toContain('not registered');
});

it('withholds full dimensions for missing, cropped, occluded and nonrectangular edges',()=>{
  for(const mode of ['missing','cropped','blocked','round'])
    expect(inspectTop(tableFrame(mode),[.5,.5]).estimate,mode).toBeUndefined();
  expect(inspectTop(frame(),[.5,.5]).estimate).toBeUndefined();
});

it('copies tracked plane poses in the eye reference space, independent of scene transforms',async()=>{
  const {shutterPlanes}=await import('../src/plan/space-setup');
  const {verifyDepth}=await import('../src/capture/depth-validation');
  const ref={} as XRReferenceSpace;
  const space={},lost={};
  const matrix=new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,-2,1]);
  const xr={getPose:(s:object,r:unknown)=>s===space&&r===ref?{transform:{matrix}}:null} as unknown as XRFrame;
  function entity(planeSpace:object){
    const polygon=[[-3,-3],[3,-3],[3,3],[-3,3]].map(([x,z])=>({x,y:0,z}));
    return {getValue:()=>({semanticLabel:'FLOOR',planeSpace,polygon})};
  }
  const entities=[entity(space),entity(lost)] as unknown as Parameters<typeof shutterPlanes>[0];
  const snapshot=shutterPlanes(entities,xr,ref);
  expect(snapshot.source).toBe('XR shutter 1/2');
  matrix[14]=42;
  expect(snapshot.planes[0].points[0]).toEqual({x:-3,y:0,z:-5});
  const f=frame();
  f.pose=[1,0,0,0,0,0,-1,0,0,1,0,0,0,1.6,-2,1];
  f.mm.fill(1600);
  const r=verifyDepth(f,undefined,snapshot.planes,f.mm.length);
  expect(r.scan).toContain('100 in-view rays, eye above 1/1 floors');
  expect(r.matches).toBe(100);
  expect(r.reason).not.toBe('scanned surfaces');
  const wrong=verifyDepth(f,reconstruct(f,[.5,.5],980),snapshot.planes,f.mm.length);
  expect(wrong.reason).toBe('pointer mismatch');
  expect(wrong.pointerDepth).toContain('hit 39 in, depth 63 in');
});

it('checks depth without any Space Setup planes using distinct recent hit-test points',async()=>{
  const {RecentHits}=await import('../src/capture/recent-hits');
  const {decodeDepthComponent}=await import('../src/capture/depth-units');
  const f=frame(),hits=new RecentHits(),bytes=new Uint8Array(f.mm.length*4);
  const raw=Math.round(.95*65535);
  for(let i=0;i<f.mm.length;i++)bytes.set([0,0,raw%256,raw>>8],4*i);
  for(let i=0;i<10;i++)hits.add({x:0,y:1,z:-2},1,i*60);
  const still=hits.snapshot(f.transform,1,600);
  expect(still).toHaveLength(1);
  expect(decodeDepthComponent(f,bytes,.1,Infinity,undefined,[],still).count).toBe(0);
  for(let i=0;i<8;i++)hits.add({x:(i-4)*.12,y:1,z:-2},1,700+i*60);
  const recent=hits.snapshot(f.transform,1,1200);
  expect(recent).toHaveLength(8);
  const result=decodeDepthComponent(f,bytes,.1,Infinity,undefined,[],recent);
  expect(result.verification.reason).toBe('recent physical hits');
  expect(result.count).toBe(f.mm.length);
  expect(decodeDepthComponent(f,bytes,.2,Infinity,undefined,[],recent).count).toBe(0);
  expect(hits.snapshot(f.transform,2,1200)).toEqual([]);
  for(let i=0;i<50;i++)hits.add({x:0,y:1,z:-2},1,1250+i*60);
  expect(hits.snapshot(f.transform,1,4300)).toHaveLength(8);
  expect(hits.snapshot(f.transform,1,9500)).toEqual([]);
  hits.clear();
  expect(hits.snapshot(f.transform,1,1200)).toEqual([]);
});

it('shows a dotted physical reticle without a room scan and hides it when tracking ends',async()=>{
  const {CameraBounds}=await import('../src/ui/camera-bounds');
  const {interaction}=await import('../src/input/interaction-router');
  const camera=new CameraBounds(),old=interaction.roomPointerActive,hit=surfaceProbe.hit;
  const pos=surfaceProbe.p.clone(),normal=surfaceProbe.n.clone();
  const hud={show(){},hide(){}} as unknown as Parameters<typeof camera.update>[3];
  try{
    Object.assign(interaction,{roomPointerActive:true});
    surfaceProbe.hit=true;
    surfaceProbe.p.set(1,.45,-2);surfaceProbe.n.set(0,1,0);
    camera.update([],[],camera.root,hud,false);
    const dots=camera.root.getObjectByName('Camera surface dots')!;
    expect(camera.root.visible&&dots.visible).toBe(true);
    expect(dots.position.y).toBeCloseTo(.458);
    expect(normal.clone().set(0,0,1).applyQuaternion(dots.quaternion).y).toBeCloseTo(1);
    surfaceProbe.hit=false;
    camera.update([],[],camera.root,hud,false);
    expect(dots.visible).toBe(false);
  }finally{
    camera.dispose();
    Object.assign(interaction,{roomPointerActive:old});
    surfaceProbe.hit=hit;surfaceProbe.p.copy(pos);surfaceProbe.n.copy(normal);
  }
});

it('requires both the physical hit and distributed floor evidence to recover reversed depth rows',async()=>{
  const {decodeDepthComponent}=await import('../src/capture/depth-units');
  const f=tableFrame(),w=f.width,h=f.height;
  const col=128,row=106,i=row*w+col;
  const at:[number,number]=[(col+.5)/w,(row+.5)/h];
  const pointer=reconstruct(f,at,f.mm[i]);
  const pack=(reverse:boolean,onlyPatch=false)=>{
    const bytes=new Uint8Array(w*h*4);
    for(let j=0;j<f.mm.length;j++){
      if(!f.mm[j]||onlyPatch&&(Math.abs(j%w-col)>4||Math.abs(Math.floor(j/w)-row)>4))continue;
      const raw=Math.round(65535*(1-100/f.mm[j]));
      const k=4*(reverse?(h-1-Math.floor(j/w))*w+j%w:j);
      bytes[k+2]=raw%256;bytes[k+3]=raw>>8;
    }
    return bytes;
  };
  const normal=pack(false),reversed=pack(true),patch=pack(true,true);
  const middle=reconstruct(f,[.5,.5],f.mm[128*w+128]);
  // The center ray alone agrees even with the rows reversed.
  const center=decodeDepthComponent(f,reversed,.1,Infinity,middle);
  expect(center.verification.reason).toBe('pointer and floor');
  expect(inspectTop(f,[.5,.5]).estimate?.elevationIn).toBe(17);
  expect(decodeDepthComponent(f,normal,.1,Infinity,pointer).verification.reason).toBe('pointer');
  const recovered=decodeDepthComponent(f,reversed,.1,Infinity,pointer);
  expect(recovered.verification.reason).toBe('pointer and floor');
  expect(recovered.verification.orientation).toContain('reversed rows accepted');
  expect(inspectTop(f,at).estimate?.elevationIn).toBe(17);
  expect(decodeDepthComponent(f,reversed,.2,Infinity,pointer).count).toBe(0);
  expect(decodeDepthComponent(f,reversed,.1,Infinity).count).toBe(0);
  expect(decodeDepthComponent(f,patch,.1,Infinity,pointer).count).toBe(0);
  expect(f.mm.some(Boolean)).toBe(false);
  // A pointer on something thinner than a depth sample reads the background.
  const rail=reconstruct(f,at,Math.round(70/(1-(reversed[4*((h-1-row)*w+col)+2]!+256*reversed[4*((h-1-row)*w+col)+3]!)/65535)));
  const earlier=[[90,100],[170,110],[128,150]].map(([x,y])=>{
    const j=4*((h-1-y!)*w+x!),raw=reversed[j+2]!+256*reversed[j+3]!;
    return reconstruct(f,[(x!+.5)/w,(y!+.5)/h],Math.round(100/(1-raw/65535)));
  });
  expect(decodeDepthComponent(f,reversed,.1,Infinity,rail).count).toBe(0);
  const confirmed=decodeDepthComponent(f,reversed,.1,Infinity,rail,[],[rail,...earlier]);
  expect(confirmed.verification.reason).toBe('floor and recent hits');
  expect(inspectTop(f,at).estimate?.elevationIn).toBe(17);
});

it('shares a full-view depth field across eyes without a pointer or scanned planes',async()=>{
  const {CameraDepthField}=await import('../src/ui/camera-depth-field');
  const field=new CameraDepthField();
  const texture={};
  let reads=0;
  const eye=field.points;
  const xr={
    getSession:()=>({depthUsage:'gpu-optimized',depthDataFormat:'unsigned-short'}),
    getCamera:()=>({cameras:[eye]}),getDepthTexture:()=>texture,
    getReferenceSpace:()=>({}),getFrame:()=>({getViewerPose:()=>({views:[{}]})}),
    getBinding:()=>({getDepthInformation:()=>{reads++;return {textureType:'texture-array',
      rawValueToMeters:1,depthNear:.1,depthFar:Infinity,imageIndex:0};}})
  };
  const renderer={xr} as unknown as Parameters<typeof field.update>[0];
  try{
    field.update(renderer,100);
    field.update(renderer,200);
    expect(reads).toBe(1);
    expect(field.points.visible).toBe(true);
    const grid=field.points.geometry.getAttribute('position');
    expect(grid.count).toBe(96*96);
    expect(grid.getX(0)).toBeLessThan(.01);
    expect(grid.getY(grid.count-1)).toBeGreaterThan(.99);
    expect(field.points.material.uniforms.invFar.value).toBe(0);
    expect(field.points.material.uniforms.roomDepth.value).toBe(texture);
    field.hide();
    expect(field.points.visible).toBe(false);
    expect(field.points.material.uniforms.roomDepth.value).toBeNull();
    field.update({xr:{...xr,getDepthTexture:()=>null}} as unknown as typeof renderer,300);
    expect(field.points.visible).toBe(false);
  }finally{field.dispose();}
});

it('allows enclosed raised clutter but never counts blank interior depth as support',()=>{
  const top=inspectTop(tableFrame('clutter'),[.5,.5]);
  expect(top.estimate?.elevationIn).toBe(17);
  expect(Math.abs(top.estimate!.longSideIn-40)).toBeLessThanOrEqual(2);
  expect(Math.abs(top.estimate!.shortSideIn-28)).toBeLessThanOrEqual(2);
  expect(inspectTop(tableFrame('hole'),[.5,.5]).estimate).toBeUndefined();
});

it('keeps an indicated tabletop separate when gaze lands on the floor',()=>{
  const f=tableFrame(),{store,review}=createPlanSession({storage:null});
  const context:AIPhotoContext={registration:'head-direction-only',roomId:null,cameraPosition:[0,0,0],
    lookDirection:[0,-1],centerHit:null,depthView:{width:256,height:256,target:[.13,.7],pointer:[.5,.5],source:'head-direction'}};
  const turn=new PlannerTurn({plan:store.plan,marks:[],photos:[{context,frame:f}],epoch:1},review,[]);
  const result=turn.execute({id:'t',type:'function',function:{name:'inspectPhotoRegion',arguments:'{"photoIndex":0}'}},()=>{});
  expect(result).toHaveProperty('pointerTop.elevationIn',17);
  expect(result).not.toHaveProperty('horizontalTop');
  expect(turn.regionChecks.join(' ')).toContain('pointer four supported edges');
});

function outline(f:Frame,radius=20){
  const a=Math.PI/6,c=Math.cos(a),s=Math.sin(a);
  return [[-radius,-14],[radius,-14],[radius,14],[-radius,14]].map(([r,t])=>
    project(f,{x:r*c-t*s,y:r*s+t*c,z:17})!);
}

it('intersects imperfect visual corners with a level plane and refines rotated edges despite clutter',()=>{
  for(const mode of ['complete','clutter','hole']){
    const f=tableFrame(mode);
    const top=measureTop(f,outline(f,18));
    expect(top.elevationIn).toBe(17);
    expect(Math.abs(top.longSideIn-40)).toBeLessThanOrEqual(1);
    expect(Math.abs(top.shortSideIn-28)).toBeLessThanOrEqual(1);
    expect(top.corners).toHaveLength(4);
    expect(Math.min(...top.edgeSupportOfNine)).toBeGreaterThanOrEqual(7);
  }
});

it('rejects false rectangles, missing sides, foreground occlusion and crossed points',()=>{
  for(const mode of ['cropped','missing','blocked','round']){
    const f=tableFrame(mode);
    expect(()=>measureTop(f,outline(f))).toThrow();
  }
  const f=tableFrame(),[a,b,c,d]=outline(f);
  expect(()=>measureTop(f,outline(f,12))).toThrow();
  expect(()=>measureTop(f,[a,c,b,d])).toThrow();
  f.mm.fill(0);
  expect(()=>measureTop(f,[a,b,c,d])).toThrow();
});

it('keeps guide pixels in depth coordinates and pairs them with the correct color photo',async()=>{
  const f=tableFrame(),buffer=new Uint8ClampedArray(4*f.mm.length);
  f.mm[325]=0;
  paintGuide(f,buffer);
  expect([...buffer.slice(1300,1304)]).toEqual([0,0,0,255]);
  expect(buffer[4*326]).toBeGreaterThan(0);
  const jpeg=(s:string)=>new Blob([s],{type:'image/jpeg'});
  const msg=await jpegMessage('test',[jpeg('a'),jpeg('b')],undefined,[],[undefined,jpeg('c')]);
  const json=JSON.stringify(msg.content);
  expect(json).toMatch(/Photo 0 color.*YQ==.*Photo 1 color.*Yg==.*Photo 1 depth-guide.*Yw==/);
  expect(json).not.toContain('Photo 0 depth-guide');
});

it('gates corner coordinates on the actual view and epoch and produces a complete perimeter',()=>{
  const f=tableFrame(),{store,review}=createPlanSession({storage:null});
  const context:AIPhotoContext={registration:'head-direction-only',roomId:null,cameraPosition:[0,0,0],
    lookDirection:[0,-1],centerHit:null,depthView:{width:256,height:256,target:[.5,.5],source:'view-center'}};
  const photo={context,frame:f,guide:undefined as Blob|undefined};
  const turn=new PlannerTurn({plan:store.plan,marks:[],photos:[photo],epoch:1},review,[]);
  const inspect=(view:string,extra={})=>turn.execute({id:'t',type:'function',function:{name:'inspectPhotoRegion',
    arguments:JSON.stringify({photoIndex:0,corners:outline(f),view,...extra})}},()=>{});
  expect(inspect('depth-guide')).toHaveProperty('error');
  photo.guide=new Blob(['test'],{type:'image/jpeg'});
  expect(inspect('photo')).toHaveProperty('error');
  expect(inspect('depth-guide',{pointer:true})).toHaveProperty('error');
  expect(inspect('depth-guide')).toHaveProperty('horizontalTop.elevationIn',17);
  expect(turn.preview?.edges).toHaveLength(4);
  context.registration='xr-view'; f.registered=true;
  expect(inspect('photo')).toHaveProperty('horizontalTop.elevationIn',17);
  f.epoch++;
  expect(inspect('photo')).toHaveProperty('error');
});

function questSetup(side:-1|1,mode='complete'){
  const f=tableFrame(mode);
  const a=34*Math.PI/180,c=Math.cos(a),s=Math.sin(a);
  const viewer=[1,0,0,0,0,c,-s,0,0,s,c,0,.032,1+17*INCH_M,1,1];
  f.quest={viewer,side};
  const rgb=rgbCamera(f,viewer,side);
  expect(rgb.pose[8]).toBeCloseTo(0);
  expect(rgb.pose[9]).toBeCloseTo(.713,2);
  expect(rgb.pose[12]).toBeCloseTo(.032+side*.03214);
  return {f,corners:outline(rgb)};
}

it('fits either named camera against an independent tilted depth grid with imperfect corners',()=>{
  for(const side of [-1,1] as const){
    const {f,corners}=questSetup(side);
    corners[0][0]+=.008;
    // An unnamed stream is taken to be the right camera.
    for(const label of side===1?[1,0] as const:[-1] as const){
      f.quest!.side=label;
      const top=questTable(f,corners);
      expect(top.elevationIn).toBe(17);
      expect(Math.abs(top.longSideIn-40)).toBeLessThanOrEqual(1);
      expect(Math.abs(top.shortSideIn-28)).toBeLessThanOrEqual(1);
      expect(f.registered).toBe(false);
    }
  }
});
it('rejects occluded edges, holes at an edge and misplaced outlines',()=>{
  for(const mode of ['blocked','missing','complete']){
    const {f,corners}=questSetup(-1,mode);
    if(mode==='complete')for(const p of corners)p[0]+=.12;
    expect(()=>questTable(f,corners)).toThrow();
  }
});
it('limits the profile to supported outward streams',()=>{
  expect(questProfile('OculusBrowser','camera2 0, facing back',undefined,1280,960)).toBe(0);
  expect(questProfile('Quest 3','left','environment',640,480)).toBe(-1);
  expect(questProfile('Quest 3','front','user',1280,960)).toBeUndefined();
  expect(questProfile('Quest 3','back','environment',1280,1280)).toBeUndefined();
  expect(questProfile('Android','back','environment',1280,960)).toBeUndefined();
});
it('requires a recent still interval and resets across camera opens',()=>{
  const m=new ShutterMotion(),pose=frame().pose;
  for(let i=1;i<=12;i++)m.record(pose,i*10);
  expect(m.stable(120)).toBe(true);
  pose[12]+=.03;
  m.record(pose,130);
  expect(m.stable(130)).toBe(false);
  m.reset();
  expect(m.stable(140)).toBe(false);
});

it('allows only the Quest corner tool and keeps the stale-room and arbitrary-pixel guards',()=>{
  const {f,corners}=questSetup(-1),{store,review}=createPlanSession({storage:null});
  const context:AIPhotoContext={registration:'head-direction-only',questTableCorners:true,roomId:null,cameraPosition:[0,0,0],
    lookDirection:[0,-1],centerHit:null,depthView:{width:256,height:256,target:[.5,.5],source:'view-center'}};
  const turn=new PlannerTurn({plan:store.plan,marks:[],photos:[{context,frame:f}],epoch:1},review,[]);
  const call=(args:object)=>turn.execute({id:'t',type:'function',function:{name:'inspectPhotoRegion',
    arguments:JSON.stringify({photoIndex:0,...args})}},()=>{});
  expect(call({view:'photo',corners})).toHaveProperty('horizontalTop.longSideIn',40);
  expect(call({at:[.5,.5]})).toHaveProperty('error');
  expect(call({view:'depth-guide',corners})).toHaveProperty('error');
  f.epoch++;
  expect(call({view:'photo',corners})).toHaveProperty('error');
});

it('routes freeform Quest spans without granting unrestricted pixel access',()=>{
  const {f}=questSetup(-1),{store,review}=createPlanSession({storage:null});
  const context:AIPhotoContext={registration:'head-direction-only',questPhotoPoints:true,roomId:null,cameraPosition:[0,0,0],
    lookDirection:[0,-1],centerHit:null,depthView:{width:256,height:256,target:[.5,.5],source:'view-center'}};
  const photo={context,frame:f,guide:new Blob()};
  const turn=new PlannerTurn({plan:store.plan,marks:[],photos:[photo],epoch:1},review,[]);
  const run=(view:string,extra={})=>turn.execute({id:'t',type:'function',function:{name:'inspectPhotoRegion',
    arguments:JSON.stringify({photoIndex:0,points:[[.45,.5],[.55,.5]],view,...extra})}},()=>{});
  expect(run('photo')).toHaveProperty('segments.0.distanceIn');
  expect(run('depth-guide')).toHaveProperty('segments.0.distanceIn');
  expect(run('photo',{pointer:true})).toHaveProperty('error');
  context.questPhotoPoints=false;
  expect(run('photo')).toHaveProperty('error');
  f.epoch++;
  expect(run('depth-guide')).toHaveProperty('error');
});

it('publishes a complete preview for a fitted face and refuses a stale follow-up',()=>{
  const {store,review}=createPlanSession({storage:null});
  const f=frame();
  const context:AIPhotoContext={registration:'xr-view',roomId:null,cameraPosition:[0,0,0],
    lookDirection:[0,-1],centerHit:null,depthView:{width:f.width,height:f.height,target:[.5,.5],source:'view-center'}};
  const turn=new PlannerTurn({plan:store.plan,marks:[],photos:[{frame:f,context}],epoch:1},review,[]);
  const run=()=>turn.execute({id:'fit',type:'function',function:{name:'inspectPhotoRegion',
    arguments:JSON.stringify({photoIndex:0,view:'photo',face:true,outline:[[.25,.32],[.75,.32],[.75,.68],[.25,.68]]})}},()=>{});
  expect(run()).toHaveProperty('sideSpansIn');
  expect(turn.preview?.edges).toEqual([[0,1],[1,2],[2,3],[3,0]]);
  expect(turn.preview?.evidence).toEqual(Array(4).fill('fitted'));
  f.epoch++;
  expect(run()).toHaveProperty('error');
});

it('places an unnamed stream with the right camera',()=>{
  const {f,corners}=questSetup(1);
  const named=measureSurface(f,corners,'photo');
  f.quest!.side=0;
  const unnamed=measureSurface(f,corners,'photo');
  expect(unnamed.placement).toBe('supported');
  expect(unnamed.points).toEqual(named.points);
});

it('finds reversed depth rows from the room scan when there is no pointer',async()=>{
  const {decodeDepthComponent}=await import('../src/capture/depth-units');
  const f=frame(),eye=f.pose[13],bytes=new Uint8Array(f.mm.length*4);
  // A wall 2 m away above eye level and 3 m away below it, delivered bottom row first.
  for(let i=0;i<f.mm.length;i++){
    const upper=Math.floor(i/f.width)>=(f.height+1)/2;
    const raw=Math.round(65535*(1-.1/(upper?2:3)));
    bytes.set([0,0,raw%256,raw>>8],i*4);
  }
  const wall=(y:number,z:number)=>({label:'wall',points:[
    {x:-3,y,z},{x:3,y,z},{x:3,y:y+3,z},{x:-3,y:y+3,z}]});
  const result=decodeDepthComponent(f,bytes,.1,Infinity,undefined,[wall(eye,-2),wall(eye-3,-3)]);
  expect(result.units).toBe('projection checked by scanned surfaces, rows reversed');
  expect(f.mm[10*f.width+50]).toBeCloseTo(2000,-1);
  expect(f.mm[90*f.width+50]).toBeCloseTo(3000,-1);
});

it('moves the viewer pose back to when the camera frame was captured',async()=>{
  const {viewerAt}=await import('../src/core/quest-photo');
  const yaw=(a:number,x:number,y:number,z:number)=>[Math.cos(a),0,-Math.sin(a),0,0,1,0,0,Math.sin(a),0,Math.cos(a),0,x,y,z,1];
  const motion=new ShutterMotion();
  for(let t=0;t<=300;t+=10)motion.record(yaw(t/1000,t/1000,1.5,0),1000+t);
  const now=motion.at(1300)!,then=motion.at(1150)!;
  expect(motion.at(2000)).toBeUndefined();
  // In the same space the result is the earlier pose itself.
  viewerAt(now,now,then).forEach((v,i)=>expect(v).toBeCloseTo(then[i]!,8));
  // A viewer space offset from the head's keeps its offset.
  const moved=viewerAt(yaw(.3,5.3,1.5,0),yaw(.3,.3,1.5,0),yaw(.15,.15,1.5,0));
  yaw(.15,5.15,1.5,0).forEach((v,i)=>expect(moved[i]).toBeCloseTo(v,8));
  expect(motion.trail(1300)[0]![0]).toBe(0);
});

it('takes the thin object in front when a point also covers what is behind it',async()=>{
  const {measurePath}=await import('../src/core/photo-path');
  // A one-pixel rail: the pixels around the point are mostly wall.
  const f={...frame(),width:320,height:320,mm:new Uint16Array(320*320)};
  for(let i=0;i<f.mm.length;i++)f.mm[i]=i%320===160?1000:2000;
  const hit:any=measurePath(f,[[160.5/f.width,.5]],'photo').landmarks[0];
  expect(hit.foreground).toBe(true);
  expect(Math.abs(hit.point.x-reconstruct(f,[160.5/f.width,.5],1000).x)).toBeLessThan(1);
  expect(hit.point.y).toBeCloseTo(reconstruct(f,[.5,.5],1000).y,0);
});

it('slides a face that reaches below the floor back onto it, keeping its photo position',async()=>{
  const {standOnFloor}=await import('../src/core/photo-floor');
  const {project}=await import('../src/core/photo-measure');
  const f={...frame(),registered:true};
  const points=([[.4,.55],[.6,.55],[.6,.8],[.4,.8]] as [number,number][]).map(uv=>reconstruct(f,uv,3000));
  const bottom=points[2]!.z;
  const floor=bottom+2;
  const stood=standOnFloor({...f,floorIn:floor},'photo',points)!;
  expect(stood[2]!.z).toBeCloseTo(floor,1);
  stood.forEach((p,i)=>project(f,p)!.forEach((v,k)=>expect(v).toBeCloseTo(project(f,points[i]!)![k]!,2)));
  expect(standOnFloor({...f,floorIn:bottom},'photo',points)).toBeUndefined();
  expect(standOnFloor(f,'photo',points)).toBeUndefined();
});
