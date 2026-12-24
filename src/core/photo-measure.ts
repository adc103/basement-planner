import { worldToPlan, type PlanTransform } from './alignment.js';
import { INCH_M } from './units.js';
import type { Anchor } from './aiSpatial.js';

export type UV=[number,number];
export type Frame={
  /** This shot's own anchor (see capture/shot-pin). */
  pin?:import('../capture/shot-pin.js').ShotPin;
  /** Where drawings made from this photo ended up (see capture/placement-log). */
  placed?:import('../capture/placement-log.js').Placement[];
  width:number; height:number; mm:Uint16Array;
  projection:number[]; pose:number[]; transform:PlanTransform;
  epoch:number; time:number; registered:boolean;
  quest?:import("./quest-photo.js").QuestLens;
  /** Height of the lowest scanned floor, in plan inches. */
  floorIn?:number;
};
export type Region={seed:UV;left:UV;right:UV;top:UV;bottom:UV;bounds:Anchor[];clipped:boolean;count:number};
const round=(n:number)=>Math.round(n*100)/100;
export const distance=(a:Anchor,b:Anchor)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
export function span(a:Anchor,b:Anchor){
  return {a,b,distanceIn:round(distance(a,b)),horizontalIn:round(Math.hypot(a.x-b.x,a.y-b.y)),riseIn:round(b.z-a.z)};
}

// WebXR depth is axial (camera-plane distance), not Euclidean range.
// Undo the asymmetric eye projection before transforming to plan inches.
export function reconstruct(f:Frame,[u,v]:UV,mm:number):Anchor{
  const p=f.projection,m=f.pose,d=mm/1000;
  const x=(2*u-1+p[8])*d/p[0],y=(1-2*v+p[9])*d/p[5];
  const at=(i:number)=>m[i]*x+m[i+4]*y-m[i+8]*d+m[i+12];
  const q=worldToPlan(f.transform,{x:at(0),z:at(2)});
  const z=at(1)/INCH_M;
  if(!(mm>0&&mm<15000&&Number.isFinite(q.x+q.y+z)))throw Error('Invalid depth or projection.');
  return {x:round(q.x),y:round(q.y),z:round(z)};
}

export function project(f:Frame,a:Anchor):UV|undefined{
  const {theta,tx,tz}=f.transform,c=Math.cos(theta),s=Math.sin(theta);
  const p=f.projection,m=f.pose;
  const x=(c*a.x-s*a.y)*INCH_M+tx-m[12],y=a.z*INCH_M-m[13],z=(s*a.x+c*a.y)*INCH_M+tz-m[14];
  const dot=(i:number)=>m[i]*x+m[i+1]*y+m[i+2]*z;
  const d=-dot(8);
  if(d<=0)return;
  const u=(1+p[0]*dot(0)/d-p[8])/2,v=(1-p[5]*dot(4)/d+p[9])/2;
  if(u>=0&&v>=0&&u<=1&&v<=1)return [u,v];
}

function cell(f:Frame,[u,v]:UV){
  if(!(u>=0&&u<=1&&v>=0&&v<=1))throw Error('Point outside view.');
  return [Math.min(f.width-1,Math.floor(u*f.width)),Math.min(f.height-1,Math.floor(v*f.height))];
}
function uv(f:Frame,i:number):UV{return [(i%f.width+.5)/f.width,(Math.floor(i/f.width)+.5)/f.height];}

export function probe(f:Frame,at:UV){
  const [x,y]=cell(f,at),w=f.width;
  const center=f.mm[y*w+x];
  if(!center)throw Error('Missing depth. Choose another point.');
  const samples:number[]=[];
  for(let j=Math.max(0,y-1);j<=Math.min(y+1,f.height-1);j++)
    for(let i=Math.max(0,x-1);i<=Math.min(x+1,w-1);i++){
      const d=f.mm[j*w+i];
      if(d&&Math.abs(d-center)<=Math.max(35,center*.025))samples.push(d);
    }
  if(samples.length<4)throw Error('Unstable edge. Move slightly inside the subject.');
  samples.sort((a,b)=>a-b);
  const median=samples[Math.floor(samples.length/2)];
  const point=reconstruct(f,uv(f,y*w+x),median);
  let normal:number[]|undefined;
  if(x>0&&y>0&&x+1<w&&y+1<f.height&&samples.length===9){
    const i=y*w+x;
    const at=(j:number)=>reconstruct(f,uv(f,j),f.mm[j]);
    const a=at(i-1),b=at(i+1),c=at(i+w),d=at(i-w);
    const u=[b.x-a.x,b.y-a.y,b.z-a.z],v=[d.x-c.x,d.y-c.y,d.z-c.z];
    const n=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];
    const length=Math.hypot(...n);
    // Swapping world Y/Z for plan coordinates reverses handedness.
    if(length>0)normal=n.map(k=>round(-k/length)||0);
  }
  return {point,normal,support:samples.length,spreadMm:samples[samples.length-1]-samples[0],
    cellWidthIn:round(2*median/1000/(w*Math.abs(f.projection[0])*INCH_M))};
}

// Shutter-only calibration. Lay out a small metric disk on the local
// tangent plane, then snap each dot to observed depth. Reject gaps,
// background surfaces and grazing views rather than painting through them.
export function calibrationPatch(f:Frame,target:UV):Anchor[]{
  const dots:Anchor[]=[];
  let sample:ReturnType<typeof probe>;
  try{sample=probe(f,target);}catch{return dots;}
  if(!sample.normal)return dots;
  const {point:p,normal:[x,y,z]}=sample;
  const len=Math.hypot(x,y,z);
  if(!len)return dots;
  const h=Math.hypot(x,y);
  const a=h>0?[-y/h,x/h,0]:[1,0,0];
  const b=[-z*a[1]/len,z*a[0]/len,(x*a[1]-y*a[0])/len];
  const used=new Set<number>();
  for(let i=-6;i<=6;i++)for(let j=-6;j<=6;j++){
    if(i*i+j*j>36)continue;
    const offset=(k:number)=>1.25*(i*a[k]+j*b[k]);
    const expected={x:p.x+offset(0),y:p.y+offset(1),z:p.z+offset(2)};
    const at=project(f,expected);
    if(!at||Math.hypot(at[0]-target[0],at[1]-target[1])>.15)continue;
    const [u,v]=cell(f,at),index=v*f.width+u;
    if(used.has(index)||!f.mm[index])continue;
    const hit=reconstruct(f,uv(f,index),f.mm[index]);
    if(distance(expected,hit)>1||distance(p,hit)>8)continue;
    used.add(index);
    dots.push(hit);
  }
  return dots;
}

// Grow a connected patch around a seed. Interrupt at occlusion boundaries,
// reject thin specks, and limit drift on sloping backgrounds. This is a
// visible surface extent, never evidence of an unseen back face.
export function region(f:Frame,seed:UV,box:[number,number,number,number]=[0,0,1,1]):Region{
  probe(f,seed);
  const {width:w,height:h,mm}=f,[x,y]=cell(f,seed);
  const [x0,y0]=cell(f,[box[0],box[1]]),[x1,y1]=cell(f,[box[2],box[3]]);
  if(x<x0||x>x1||y<y0||y>y1)throw Error('Seed outside region.');
  const start=y*w+x,d=mm[start],seen=new Uint8Array(mm.length),q=new Int32Array(mm.length);
  let n=1; q[0]=start;seen[start]=1;
  for(let k=0;k<n;k++){
    const i=q[k],u=i%w,v=Math.floor(i/w);
    for(let j=0;j<4;j++){
      if(j===0?u<=x0:j===1?u>=x1:j===2?v<=y0:v>=y1)continue;
      const next=i+(j===0?-1:j===1?1:j===2?-w:w);
      if(seen[next]||!mm[next]||Math.abs(mm[next]-d)>Math.max(120,.14*d)||
        Math.abs(mm[next]-mm[i])>Math.max(40,.035*d))continue;
      seen[next]=1;q[n++]=next;
    }
  }
  if(n<16)throw Error('Too few connected samples.');
  let left=start,right=start,top=start,bottom=start,clipped=false;
  while(left%w>x0&&seen[left-1])left--;
  while(right%w<x1&&seen[right+1])right++;
  while(top>=w*(y0+1)&&seen[top-w])top-=w;
  while(bottom<w*y1&&seen[bottom+w])bottom+=w;
  const bounds:Anchor[]=[];
  for(let i=0;i<n;i++){
    const a=q[i],u=a%w,v=Math.floor(a/w);
    if(u===x0||u===x1||v===y0||v===y1)clipped=true;
    if(i%Math.max(1,Math.ceil(n/512))===0)bounds.push(reconstruct(f,uv(f,a),mm[a]));
  }
  for(const a of [left,right,top,bottom])bounds.push(reconstruct(f,uv(f,a),mm[a]));
  return {seed,left:uv(f,left),right:uv(f,right),top:uv(f,top),bottom:uv(f,bottom),bounds,count:n,clipped};
}

export function describeRegion(f:Frame,r:Region){
  const axis=(a:UV,b:UV)=>{
    try{return span(probe(f,a).point,probe(f,b).point);}catch{return null;}
  };
  return {seed:r.seed,clipped:r.clipped,samples:r.count,left:r.left,right:r.right,top:r.top,bottom:r.bottom,
    across:axis(r.left,r.right),vertical:axis(r.top,r.bottom),scope:'Connected visible patch only. Extents may include adjacent surfaces or end at a crop.'};
}

// Require the same physical patch to overlap across captures. Project all
// observed points onto one horizontal basis so camera rotation cannot inflate size.
export function combine(views:{f:Frame;r:Region}[],yaw:number){
  if(!views.length)throw Error('No observations.');
  const first=views[0], c=Math.cos(yaw),s=Math.sin(yaw);
  const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
  for(const {f,r} of views){
    if(f.epoch!==first.f.epoch)throw Error('Room alignment changed. Retake the photos.');
    if(r.clipped)throw Error('Patch touches a boundary. Choose a wider view.');
    if(f!==first.f&&!r.bounds.some(a=>first.r.bounds.some(b=>distance(a,b)<4)))
      throw Error('No overlapping surface. Confirm the subject from another angle.');
    for(const a of r.bounds){
      const p=[a.x*c+a.y*s,-a.x*s+a.y*c,a.z];
      for(let i=0;i<3;i++){min[i]=Math.min(min[i],p[i]);max[i]=Math.max(max[i],p[i]);}
    }
  }
  return {observedExtentsIn:max.map((v,i)=>round(v-min[i])),yaw,views:views.length,
    scope:'Observed spans along supplied width, depth and up axes. Hidden sides are unknown. Confirm before sizing a model.'};
}
