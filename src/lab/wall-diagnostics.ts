import type { Point, Wall } from './reconstruction/room-map.js';
import type { MeasuredCorner } from './reconstruction/local-corner.js';
import type { ModelResponse, QueryMessage } from './reconstruction/worker.js';
import type { RGBJunction } from './rgb-junction.js';
import type { RGBImage } from './diagnostic-camera.js';

export interface ImageView { eye:string; pose:number[]; projection:number[] }
export interface ImageContext {
  at:number; xrTime:number; head:number[]; roomFromBase:number[]; views:ImageView[];
  epoch:number; tracking:string; aligned:boolean; depthAt:number|null; modelAt:number|null;
  sceneId?:number; clicks:number[]; aim?:Point|null; marker:Point|null; markerSource?:'aim'|'rgb'|'depth'|'existing'|null; markerAt?:number|null; first:Point|null; preview:Wall|null; walls:Wall[];
}
export type RGBRecord=ImageContext&Omit<RGBImage,'bytes'>&{file:string;cameraView?:ImageView;visionAim?:Point;vision?:RGBJunction|null;visionCorner?:MeasuredCorner|null;visionIssue?:string;visionAppliedAt?:number;visionState?:'no-aim'|'moving'|'worker-busy'|'uncalibrated'|'submitted'};
export interface ModelTrace {
  request:QueryMessage;
  response:Omit<ModelResponse,'snapshot'>&{frames:number};
  applied:boolean;
}
/** Project a room-space point into a top-first calibrated image. The pose
 * maps camera to room, not room to camera. Unregistered photos must not use
 * this function with a guessed eye pose. */
export function project(point:Point,view:ImageView,width:number,height:number):[number,number]|null{
  return projectCamera(cameraPoint(point,view),view.projection,width,height);
}

function cameraPoint(point:Point,view:ImageView):Point{
  const m=view.pose,dx=point[0]-m[12],dy=point[1]-m[13],dz=point[2]-m[14];
  return [m[0]*dx+m[1]*dy+m[2]*dz,m[4]*dx+m[5]*dy+m[6]*dz,m[8]*dx+m[9]*dy+m[10]*dz];
}
function projectCamera([x,y,z]:Point,p:number[],width:number,height:number):[number,number]|null{
  const w=p[3]*x+p[7]*y+p[11]*z+p[15];
  if(z>=0||w<=0)return null;
  const u=(p[0]*x+p[4]*y+p[8]*z+p[12])/w,v=(p[1]*x+p[5]*y+p[9]*z+p[13])/w;
  return [(u+1)*width/2,(1-v)*height/2];
}
/** Clip the wall edge in camera space, not by discarding an entire edge
 * whenever one endpoint is behind the camera. The canvas clips its borders. */
export function projectSegment(a:Point,b:Point,view:ImageView,width:number,height:number):[[number,number],[number,number]]|null{
  let p=cameraPoint(a,view),q=cameraPoint(b,view);
  const near=-.03;
  if(p[2]>near&&q[2]>near)return null;
  if(p[2]>near)[p,q]=[q,p];
  if(q[2]>near){
    const t=(near-p[2])/(q[2]-p[2]);
    q=[p[0]+t*(q[0]-p[0]),p[1]+t*(q[1]-p[1]),near];
  }
  const u=projectCamera(p,view.projection,width,height),v=projectCamera(q,view.projection,width,height);
  return u&&v?[u,v]:null;
}
export function cornerDifference(a:MeasuredCorner|null,b:MeasuredCorner|null):number|null{
  return a&&b?Math.hypot(a.point[0]-b.point[0],a.point[1]-b.point[1],a.point[2]-b.point[2]):a===b?0:null;
}
