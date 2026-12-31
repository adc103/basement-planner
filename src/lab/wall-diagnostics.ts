import type { Point, Wall } from './reconstruction/room-map.js';
import type { MeasuredCorner } from './reconstruction/local-corner.js';
import type { ModelResponse, QueryMessage } from './reconstruction/worker.js';
import type { RGBJunction } from './rgb-junction.js';
import type { RGBImage } from './diagnostic-camera.js';

export interface ImageView { eye:string; pose:number[]; projection:number[] }
export interface ImageContext {
  at:number; xrTime:number; head:number[]; roomFromBase:number[]; views:ImageView[];
  epoch:number; tracking:string; aligned:boolean; depthAt:number|null; modelAt:number|null;
  clicks:number[]; aim?:Point|null; marker:Point|null; markerSource?:'aim'|'rgb'|'depth'|'existing'|null; first:Point|null; preview:Wall|null; walls:Wall[];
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
  const m=view.pose,p=view.projection,dx=point[0]-m[12],dy=point[1]-m[13],dz=point[2]-m[14];
  const x=m[0]*dx+m[1]*dy+m[2]*dz,y=m[4]*dx+m[5]*dy+m[6]*dz,z=m[8]*dx+m[9]*dy+m[10]*dz;
  const w=p[3]*x+p[7]*y+p[11]*z+p[15];
  if(z>=0||w<=0)return null;
  const u=(p[0]*x+p[4]*y+p[8]*z+p[12])/w,v=(p[1]*x+p[5]*y+p[9]*z+p[13])/w;
  return [(u+1)*width/2,(1-v)*height/2];
}
export function cornerDifference(a:MeasuredCorner|null,b:MeasuredCorner|null):number|null{
  return a&&b?Math.hypot(a.point[0]-b.point[0],a.point[1]-b.point[1],a.point[2]-b.point[2]):a===b?0:null;
}
