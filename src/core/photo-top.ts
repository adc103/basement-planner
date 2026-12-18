import { probe, project, type Frame, type UV } from './photo-measure.js';
import { INCH_M } from './units.js';

type Estimate = { longSideIn:number; shortSideIn:number; elevationIn:number };
type Check = { reason:string; estimate?:Estimate };

// Only run when the model inspects a region. Work on a bounded one-inch
// grid in plan space. A level top can vary greatly in camera depth.
export function inspectTop(f:Frame,seed:UV):Check {
  const {point,support}=probe(f,seed);
  const m=f.pose,p=f.projection;
  if(support<5||point.z<4||m[13]/INCH_M-point.z<6)return {reason:'no reliable elevated seed below camera'};
  const sample={...point};
  // Compare the observed elevation at the projected pixel with the seed.
  // Missing depth and points outside the view never count as an edge.
  function delta(x:number,y:number){
    sample.x=point.x+x;sample.y=point.y+y;
    const at=project(f,sample);
    if(!at)return NaN;
    const u=Math.min(f.width-1,Math.floor(at[0]*f.width));
    const v=Math.min(f.height-1,Math.floor(at[1]*f.height));
    const mm=f.mm[v*f.width+u];
    if(!mm)return NaN;
    const a=(2*(u+.5)/f.width-1+p[8])/p[0],b=(1-2*(v+.5)/f.height+p[9])/p[5];
    return (m[13]+(m[1]*a+m[5]*b-m[9])*mm/1000)/INCH_M-point.z;
  }
  const radius=64,w=2*radius+1,center=radius*w+radius;
  const queue=new Int32Array(w*w),seen=new Uint8Array(w*w);
  const steps=[1,-1,w,-w],boundary:number[]=[];
  let count=1;
  queue[0]=center;seen[center]=1;
  for(let k=0;k<count;k++){
    const i=queue[k],x=i%w-radius,y=Math.floor(i/w)-radius;
    if(Math.abs(x)===radius||Math.abs(y)===radius)return {reason:'surface exceeds search area'};
    let edge=false;
    for(const step of steps){
      const j=i+step;
      if(!seen[j]){
        const h=delta(j%w-radius,Math.floor(j/w)-radius);
        seen[j]=Math.abs(h)<=1.25?1:2;
        if(seen[j]===1)queue[count++]=j;
      }
      if(seen[j]===2)edge=true;
    }
    if(edge)boundary.push(i);
  }
  if(count<100)return {reason:'too little level surface'};

  // Minimum-area oriented rectangle, independent of room and headset yaw.
  let area=Infinity,c=1,s=0,left=0,right=0,near=0,far=0;
  for(let deg=0;deg<90;deg+=2){
    const cos=Math.cos(deg*Math.PI/180),sin=Math.sin(deg*Math.PI/180);
    let lo=0,hi=0,min=0,max=0;
    for(const i of boundary){
      const x=i%w-radius,y=Math.floor(i/w)-radius;
      const a=x*cos+y*sin,b=y*cos-x*sin;
      lo=Math.min(lo,a);hi=Math.max(hi,a);min=Math.min(min,b);max=Math.max(max,b);
    }
    const size=(hi-lo+1)*(max-min+1);
    if(size<area){
      area=size;c=cos;s=sin;left=lo-.5;right=hi+.5;near=min-.5;far=max+.5;
    }
  }
  const width=right-left,depth=far-near;
  const fill=Math.round(count*100/area);
  const incomplete={reason:'incomplete or nonrectangular surface ('+fill+'% level)'};
  if(Math.min(width,depth)<8||count<area*.70)return incomplete;
  if(count<area*.88){
    // A cup or a book can hide the interior. Only credit higher observations
    // enclosed by the measured surface. Never fill missing depth, depressions,
    // open sides, or a notch connected to the exterior.
    let minX=w,maxX=0,minY=w,maxY=0;
    for(const i of boundary){
      const x=i%w,y=Math.floor(i/w);
      minX=Math.min(minX,x);maxX=Math.max(maxX,x);
      minY=Math.min(minY,y);maxY=Math.max(maxY,y);
    }
    const start=(minY-1)*w+minX-1;
    let n=1,covered=0;
    queue[0]=start;seen[start]=3;
    for(let k=0;k<n;k++){
      const i=queue[k];
      for(const step of steps){
        const j=i+step,x=j%w,y=Math.floor(j/w);
        if(x<minX-1||x>maxX+1||y<minY-1||y>maxY+1||seen[j]===1||seen[j]===3)continue;
        seen[j]=3;queue[n++]=j;
      }
    }
    for(let y=minY;y<=maxY;y++)for(let x=minX;x<=maxX;x++){
      const state=seen[y*w+x];
      if(state!==1&&state!==3&&delta(x-radius,y-radius)>1.25)covered++;
    }
    if(count+covered<area*.88)return incomplete;
  }

  // Require measured support inside and a real drop outside every side.
  // A crop, nearby occluder, or the fit by itself cannot prove an edge.
  const height=(a:number,b:number)=>delta(a*c-b*s,a*s+b*c);
  const paired=(inside:number,outside:number)=>Math.abs(inside)<=1.25&&outside < -2.5?1:0;
  const hits=[0,0,0,0];
  for(let i=1;i<=9;i++){
    const a=left+i*width/10,b=near+i*depth/10;
    hits[0]+=paired(height(left+2,b),height(left-3,b));
    hits[1]+=paired(height(right-2,b),height(right+3,b));
    hits[2]+=paired(height(a,near+2),height(a,near-3));
    hits[3]+=paired(height(a,far-2),height(a,far+3));
  }
  if(hits.some(n=>n<7))return {reason:'insufficient edge support '+hits.join('/')+' of 9'};
  return {reason:'four supported edges',estimate:{
    longSideIn:Math.round(Math.max(width,depth)),shortSideIn:Math.round(Math.min(width,depth)),elevationIn:Math.round(point.z)
  }};
}
