import {copyMeshes,type CaptureEvidence} from './photo-diagnostics.js';
import type { Anchor } from '../core/aiSpatial.js';
import type { WebGLRenderer } from '@iwsdk/core';
import { debugLog } from '../app/debug-report.js';
import { roomState } from '../app/plan-space.js';
import { surfaceProbe } from '../tools/surface-probe.js';
import { worldToPlan, type PlanTransform } from '../core/alignment.js';
import { pinShot } from './shot-pin.js';
import { INCH_M } from '../core/units.js';
import { distance, project, probe, type Frame, type UV } from '../core/photo-measure.js';
import type { AIPhotoContext } from '../core/aiContext.js';
import { photoJPEG } from './photo-jpeg.js';
import type { ScannedPlanes } from './depth-validation.js';
import { decodePixels,decodeDepthComponent } from './depth-units.js';
import { readTexture } from './depth-readback.js';

type Camera={width:number;height:number};
type Binding={
  getDepthInformation?:(view:XRView)=>{texture:WebGLTexture;textureType?:string;imageIndex?:number;projectionMatrix?:Float32Array;transform?:XRRigidTransform;depthNear?:number;depthFar?:number;
    width:number;height:number;normDepthBufferFromNormView:XRRigidTransform;rawValueToMeters:number}|null;
  getCameraImage?:(camera:Camera)=>WebGLTexture|null;
};
export type Snapshot={frame:Frame;image?:Blob};


async function rawImage(g:WebGL2RenderingContext,b:Binding,c:Camera,signal:AbortSignal){
  const texture=b.getCameraImage?.(c);
  if(!texture)return;
  const w=Math.min(c.width,768),h=Math.round(w*c.height/c.width);
  if(!w||!h||h>1536)return;
  const data=await readTexture(g,texture,w,h,signal);
  if(!data.some((v,i)=>i%4!==3&&v>0))return;
  const canvas=document.createElement('canvas');
  canvas.width=w;canvas.height=h;
  const ctx=canvas.getContext('2d');
  if(!ctx)return;
  const img=ctx.createImageData(w,h);
  img.data.set(data);ctx.putImageData(img,0,0);
  const blob=await photoJPEG(canvas,signal,.84);
  return blob?{blob,w,h}:undefined;
}

function checkSurface(f:Frame,ctx:AIPhotoContext){
  const hit=ctx.physicalHit;
  if(!hit)return;
  const a={x:hit.point[0],y:hit.point[1],z:hit.point[2]};
  const at=project(f,a);
  if(!at)return;
  let observed;
  try{observed=probe(f,at).point;}catch{
    hit.depthCheck='mixed';
    delete hit.objectSizeIn;delete hit.surfaceSizeIn;delete hit.semanticLabel;
    return;
  }
  const conflict=distance(a,observed)>Math.max(4,hit.distanceIn*.08);
  hit.depthCheck=conflict?'conflict':'consistent';
  if(conflict){
    delete hit.objectSizeIn;delete hit.surfaceSizeIn;delete hit.semanticLabel;
    hit.point=[observed.x,observed.y,observed.z];
    const [x,y,z]=ctx.cameraPosition;
    hit.distanceIn=Math.round(distance({x,y,z},observed)*100)/100;
    hit.source='depth';
    ctx.centerHit=ctx.planHit&&ctx.planHit.distanceIn<hit.distanceIn?ctx.planHit:hit;
  }
}

// Called synchronously inside the active XR frame. Keep depth buffers out of
// AIPhotoContext, which is serialized for the provider and the retry draft.
export async function spatialFrame(renderer:WebGLRenderer,t:PlanTransform,ctx:AIPhotoContext|undefined,
  signal:AbortSignal,allowRaw:boolean,scan?:(frame:XRFrame,ref:XRReferenceSpace)=>{planes:ScannedPlanes;source:string},
  hits:readonly Anchor[]=[],side?:-1|0|1,evidence?:CaptureEvidence):Promise<Snapshot|undefined>{
  // A depth recheck shares the shutter's calibration and verification,
  // but never requests RGB, creates an attachment or rewrites its report.
  const live:typeof debugLog.live=ctx?debugLog.live:{};
  if(!ctx)allowRaw=false;
  const start=performance.now();
  let unchecked=false;
  live.photoDepth='unavailable';live.photoVideo=ctx?.framePixels?.join('×')??'unknown';
  live.photoPointerErrorIn='unavailable';live.photoRegistration='head-direction-only';
  live.photoMetersPerUnit=0;live.photoTexture='none';
  live.photoDepthSize='none';live.photoReadbackMs=0;live.photoSubmitMs=0;
  live.photoRowCheck='not needed';live.photoDecoded=0;live.photoVerification='not attempted';live.photoScanChecks='none';live.photoRecentChecks='not attempted';live.photoScanCoverage='not attempted';live.photoPlaneSource='not attempted';live.photoPointerDepth='unavailable';live.photoGeometry='eye';
  live.photoRawRange='none';live.photoSamples=0;live.photoUnits='unknown';
  live.photoPointer=surfaceProbe.hit;live.photoProjection=false;live.photoRaw=false;
  try{
    const xr=renderer.xr,session=xr.getSession(),frame=xr.getFrame(),ref=xr.getReferenceSpace();
    if(!session||!frame||!ref||!roomState.ready)return;
    const viewer=frame.getViewerPose(ref),view=viewer?.views[0];
    if(!view)return;
    const projection=Array.from(view.projectionMatrix),pose=Array.from(view.transform.matrix);
    if(!projection[0]||!projection[5]||!projection.every(Number.isFinite)||!pose.every(Number.isFinite))return;
    live.photoProjection=true;
    let camera:Camera|undefined;
    try{camera=(view as unknown as {camera?:Camera}).camera;}catch{ /* optional camera permission */ }
    live.photoRaw=!!camera;
    const mode=session.depthUsage,format=session.depthDataFormat;
    live.photoDepth=String(mode)+' '+String(format);
    const g=renderer.getContext() as WebGL2RenderingContext;
    const binding=(xr as unknown as {getBinding?:()=>Binding|null}).getBinding?.();
    const gpu=mode==='gpu-optimized'?binding?.getDepthInformation?.(view):null;
    const cpu=mode==='cpu-optimized'?frame.getDepthInformation?.(view):null;
    const info=gpu??cpu;
    if(!info)return;
    live.photoDepthSize=info.width+'×'+info.height;
    const width=Math.min(info.width,384),height=Math.min(info.height,384);
    if(!width||!height)return;
    const f:Frame={width,height,mm:new Uint16Array(width*height),projection,pose,
      transform:{...t},epoch:roomState.alignmentEpoch,time:start,registered:false};
    const viewerMatrix=viewer?.transform?.matrix;
    if(allowRaw&&evidence?.optics&&side===evidence.optics.side&&viewerMatrix?.length===16&&viewerMatrix.every(Number.isFinite))
      f.quest={viewer:Array.from(viewerMatrix),side,optics:evidence.optics};
    if(ctx&&viewerMatrix?.length===16)f.pin=pinShot(frame,ref,viewerMatrix);
    const pointer=surfaceProbe.hit?{...worldToPlan(t,surfaceProbe.p),z:surfaceProbe.p.y/INCH_M}:undefined;
    if(gpu){
      live.photoTexture=String(gpu.textureType)+' layer '+(gpu.imageIndex??0);
      live.photoMetersPerUnit=gpu.rawValueToMeters;
    }
    const normalized=!!gpu&&gpu.textureType==='texture-array'&&format==='unsigned-short'&&gpu.rawValueToMeters===1;
    const near=gpu?.depthNear||session.renderState?.depthNear||0;
    const far=gpu?.depthFar||session.renderState?.depthFar||0;
    // A runtime can expose a depth sensor with its own field of view
    // and pose. Sample that grid in its native coordinates as a pair.
    const sensor=gpu?.projectionMatrix,sensorPose=gpu?.transform?.matrix;
    let native=false;
    if(normalized&&sensor?.length===16&&sensorPose?.length===16&&sensor[0]>0&&sensor[5]>0&&
      sensor.every(Number.isFinite)&&sensorPose.every(Number.isFinite)&&
      ([0,5,8,9].some(k=>Math.abs(sensor[k]-projection[k])>1e-5)||sensorPose.some((v,i)=>Math.abs(v-pose[i])>1e-5))){
      f.projection=Array.from(sensor);
      f.pose=Array.from(sensorPose);
      native=true;
      live.photoGeometry='depth sensor';
    }
    live.photoSampler=normalized?'depth array '+near+'–'+far:'metric';
    let planes:ScannedPlanes=[];
    if((normalized||evidence)&&scan){
      try{
        const captured=scan(frame,ref);
        planes=captured.planes;
        const floors=planes.filter(s=>s.label==='floor').flatMap(s=>s.points.map(q=>q.y/INCH_M));
        if(floors.length)f.floorIn=Math.round(Math.min(...floors)*10)/10;
        live.photoPlaneSource=captured.source;
      }catch{live.photoPlaneSource='scan unavailable';}
    }
    if(evidence){
      evidence.grid=f;
      evidence.sensor={projection,pose,viewer:viewerMatrix?Array.from(viewerMatrix):undefined,
        mode,format,normalized,native,near,far:Number.isFinite(far)?far:'Infinity',width:info.width,height:info.height,
        scale:info.rawValueToMeters,layer:gpu?.imageIndex??0,depthTransform:Array.from(info.normDepthBufferFromNormView.matrix),
        pointer,hits,planes,time:frame.predictedDisplayTime,rawFormat:cpu?'native CPU '+format:'RGBA8 readback, RG metric mm LE, BA packed raw LE'};
      if(live.photoPlaneSource!=='scan hidden')try{evidence.meshes=copyMeshes(frame,ref);}catch{ /* Optional mesh API */ }
    }
    const read=gpu&&(format==='float32'||format==='unsigned-short')?readTexture(g,gpu.texture,width,height,signal,{
      matrix:native?new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]):gpu.normDepthBufferFromNormView.matrix,scale:gpu.rawValueToMeters,
      integer:format==='unsigned-short'&&!normalized,normalized,array:gpu.textureType==='texture-array',layer:gpu.imageIndex??0
    }):undefined;
    if(!read&&!cpu){live.photoDepth+=' (unsupported format)';return;}
    const rgb=!native&&allowRaw&&binding&&camera?rawImage(g,binding,camera,signal).catch(()=>undefined):undefined;
    if(cpu){
      // The CPU buffer is only valid during this frame. Copy once, then
      // resample after yielding instead of calling getDepthInMeters per pixel.
      const mat=cpu.normDepthBufferFromNormView.matrix.slice(),scale=cpu.rawValueToMeters;
      const data=format==='float32'?new Float32Array(cpu.data.slice(0)):new Uint16Array(cpu.data.slice(0));
      if(evidence)evidence.raw=new Uint8Array(data.buffer);
      const w=cpu.width,h=cpu.height;
      live.photoSubmitMs=Math.round((performance.now()-start)*100)/100;
      await new Promise(r=>setTimeout(r,0));
      for(let i=0;i<f.mm.length;i++){
        const u=(i%width+.5)/width,v=(Math.floor(i/width)+.5)/height;
        const x=Math.floor((mat[0]*u+mat[4]*v+mat[12])*w),y=Math.floor((mat[1]*u+mat[5]*v+mat[13])*h);
        if(x<0||x>=w||y<0||y>=h)continue;
        const d=data[y*w+x]*scale;
        if(d>0&&d<15)f.mm[i]=Math.round(d*1000);
      }
    }else if(read){
      live.photoSubmitMs=Math.round((performance.now()-start)*100)/100;
      const pixels=await read;
      if(signal.aborted)return;
      if(evidence)evidence.raw=pixels;
      const result=normalized?decodeDepthComponent(f,pixels,near,far,pointer,planes,hits):decodePixels(f,pixels,format==='unsigned-short'&&gpu?.rawValueToMeters===1,pointer);
      if('verification' in result){
        const v=result.verification as import('./depth-validation.js').Verification;
        live.photoRowCheck=v.orientation??'not needed';
        live.photoDecoded=v.decoded;
        live.photoVerification=v.reason;
        live.photoPointerErrorIn=v.pointerErrorIn??'unavailable';
        live.photoRecentChecks=v.recent??'not needed or no hits';
        live.photoScanCoverage=v.scan;
        live.photoPointerDepth=v.pointerDepth??'unavailable';
        live.photoScanChecks=v.matches+'/'+v.tested+' across '+v.planes+' planes';
      }
      if('checked' in result)unchecked=!result.checked;
      live.photoRawRange=result.rawRange;live.photoSamples=result.count;live.photoUnits=result.units;
    }
    live.photoReadbackMs=Math.round(performance.now()-start);
    const image=await rgb;
    if(signal.aborted||!roomState.ready||roomState.alignmentEpoch!==f.epoch){live.photoDepth+=' (cancelled or realigned)';return;}
    if(!f.mm.some(Boolean)){live.photoDepth+=live.photoDecoded?' (unverified)':' (no valid samples)';return;}
    if(!ctx)return {frame:f};
    checkSurface(f,ctx);
    let target:UV=[.5,.5],pointerUV:UV|undefined;
    let source:NonNullable<AIPhotoContext['depthView']>['source']='view-center';
    const [x,y,z]=ctx.cameraPosition;
    if(ctx.gazeDirection){
      const [dx,dy,dz]=ctx.gazeDirection;
      const range=ctx.physicalHit?.distanceIn??80;
      const aim=project(f,{x:x+dx*range,y:y+dy*range,z:z+dz*range});
      if(aim){target=aim;source='head-direction';}
    }
    if(pointer){
      const at=project(f,pointer);
      if(at)try{
        const error=distance(pointer,probe(f,at).point);
        live.photoPointerErrorIn=Math.round(error*100)/100;
        if(error<2){
          pointerUV=at;
          // A hand pressing the shutter may be far from the subject.
          // Keep the head aim unless the two rays corroborate each other.
          if(Math.hypot(at[0]-target[0],at[1]-target[1])<.08){target=at;source='physical-pointer';}
        }
      }catch{ /* no reliable point */ }
    }
    if(image){
      ctx.registration='xr-view';ctx.framePixels=[image.w,image.h];f.registered=true;
      delete f.quest;
      live.photoRegistration='xr-view';
    }else if(f.quest){
      ctx.questTableCorners=true;ctx.questPhotoPoints=true;
      live.photoRegistration='Quest photo estimates';
    }
    ctx.depthView={width,height,target,source,pointer:pointerUV,...(unchecked?{unchecked}:{})};
    if(!ctx.physicalHit)try{
      const a=probe(f,target).point;
      const hit:NonNullable<AIPhotoContext['physicalHit']>={kind:'surface',source:'depth',depthCheck:'depth-only',
        point:[a.x,a.y,a.z],distanceIn:Math.round(distance(a,{x,y,z})*100)/100};
      ctx.physicalHit=hit;
      if(!ctx.planHit||ctx.planHit.distanceIn>hit.distanceIn)ctx.centerHit=hit;
    }catch{ /* retain the snapshot even if the target has no depth */ }
    live.photoDepth=mode+' '+format+' captured';
    return {frame:f,image:image?.blob};
  }catch{
    live.photoDepth=String(live.photoDepth)+' (capture failed)';
    return;
  }
}
