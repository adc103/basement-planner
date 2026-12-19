import type {Anchor} from './aiSpatial.js';
import type {Measurement} from './measurement.js';
import {distance,project,reconstruct,type Frame} from './photo-measure.js';
import {worldToPlan} from './alignment.js';
import {INCH_M} from './units.js';

const sub=(a:Anchor,b:Anchor)=>({x:a.x-b.x,y:a.y-b.y,z:a.z-b.z});
const add=(a:Anchor,b:Anchor,t=1)=>({x:a.x+b.x*t,y:a.y+b.y*t,z:a.z+b.z*t});
const dot=(a:Anchor,b:Anchor)=>a.x*b.x+a.y*b.y+a.z*b.z;
const cross=(a:Anchor,b:Anchor)=>({x:a.y*b.z-a.z*b.y,y:a.z*b.x-a.x*b.z,z:a.x*b.y-a.y*b.x});
const length=(a:Anchor)=>Math.hypot(a.x,a.y,a.z);
function unit(a:Anchor){
  const n=length(a);
  return {x:a.x/n,y:a.y/n,z:a.z/n};
}

export function perimeter(m:Measurement){
  const n=m.height?.bottom??m.points.length;
  if(n<3||m.edges.length!==n+(m.height?1:0))return;
  for(let i=0;i<n;i++)if(m.edges[i][0]!==i||m.edges[i][1]!==((i+1)%n))return;
  return m.points.slice(0,n);
}

// Estimate only translation parallel to the observed face. Never change
// dimensions, assume square corners or stretch the outline to fit shadows.
export function edgeShift(f:Frame,points:Anchor[]){
  const origin=points[0],n=points.length;
  let area={x:0,y:0,z:0};
  for(let i=0;i<n;i++)area=add(area,cross(sub(points[i],origin),sub(points[(i+1)%n],origin)));
  if(length(area)<32)return;
  const normal=unit(area);
  if(points.some(p=>Math.abs(dot(normal,sub(p,origin)))>.2))return;
  const eye={...worldToPlan(f.transform,{x:f.pose[12],z:f.pose[14]}),z:f.pose[13]/INCH_M};
  const side=Math.sign(dot(normal,sub(eye,origin)));
  if(!side)return;
  const u=unit(sub(points[1],origin)),v=cross(normal,u);
  let xx=0,yy=0,xy=0,bx=0,by=0;
  const rows:{x:number;y:number;d:number}[]=[];
  for(let i=0;i<n;i++){
    const a=points[i],axis=sub(points[(i+1)%n],a);
    if(length(axis)<5)continue;
    const out=unit(cross(axis,normal)),offsets:number[]=[];
    for(let j=1;j<=11;j++){
      const center=add(a,axis,j/12);
      let inside=0,outside=0,last=-1,inner=0,boundary=0;
      for(let k=-6;k<=6;k++){
        const uv=project(f,add(center,out,k*.4));
        if(!uv)break;
        const x=Math.floor(uv[0]*f.width),y=Math.floor(uv[1]*f.height),index=y*f.width+x;
        if(x>=f.width||y>=f.height)break;
        if(last===index)continue;
        last=index;
        const mm=f.mm[index];
        if(!mm||mm>=15000){inside=outside=0;continue;}
        const p=reconstruct(f,[(x+.5)/f.width,(y+.5)/f.height],mm);
        const gap=dot(normal,sub(p,origin))*side;
        if(Math.abs(gap)<1.1){inside++;outside=0;inner=k;}
        else if(gap< -1.4&&inside>=2){
          if(++outside===1)boundary=(inner+k)*.2;
          else {offsets.push(boundary);break;}
        }else inside=outside=0;
      }
    }
    if(offsets.length<4)continue;
    offsets.sort((a,b)=>a-b);
    const d=offsets[offsets.length>>1];
    if(offsets.filter(t=>Math.abs(t-d)<=.6).length<4)continue;
    const x=dot(out,u),y=dot(out,v);
    rows.push({x,y,d});
    xx+=x*x;yy+=y*y;xy+=x*y;bx+=x*d;by+=y*d;
  }
  const det=xx*yy-xy*xy;
  if(rows.length<Math.max(3,n*.6)||det<1)return;
  const x=(bx*yy-by*xy)/det,y=(by*xx-bx*xy)/det;
  if(Math.hypot(x,y)>1.6||rows.some(r=>Math.abs(r.x*x+r.y*y-r.d)>.7))return;
  return add({x:u.x*x,y:u.y*x,z:u.z*x},v,y);
}

// Compare separate views against the SAME initial geometry. Commit once,
// so a noisy sequence cannot accumulate drift.
export class OutlineCheck{
  private views:{eye:Anchor;shift:Anchor}[]=[];
  private tries=0;
  done=false;
  observe(frame:Frame,shape:Measurement){
    if(this.done||shape.evidence.includes('adjusted'))return;
    const points=perimeter(shape);
    if(!points)return;
    const m=frame.pose;
    const eye={...worldToPlan(frame.transform,{x:m[12],z:m[14]}),z:m[13]/INCH_M};
    if(this.views.some(v=>distance(v.eye,eye)<6))return;
    if(++this.tries>=4)this.done=true;
    const shift=edgeShift(frame,points);
    if(!shift)return;
    const match=this.views.find(v=>distance(v.shift,shift)<.55);
    this.views.push({eye,shift});
    if(!match)return;
    this.done=true;
    const mean=add(shift,match.shift);
    const delta={x:mean.x/2,y:mean.y/2,z:mean.z/2};
    if(length(delta)<.25)return;
    return delta;
  }
}
