import type { Frame,UV } from '../core/photo-measure.js';
import { project,probe,distance,reconstruct } from '../core/photo-measure.js';
import type { Anchor } from '../core/aiSpatial.js';
import { worldToPlan } from '../core/alignment.js';
import { INCH_M } from '../core/units.js';

type Plane={label:string;points:readonly {x:number;y:number;z:number}[]};
type Reference={plane:number;at:UV;point:Anchor};
export type Verification={reason:string;pointerErrorIn?:number;matches:number;tested:number;planes:number;decoded:number};

// Take a sparse set of independent references on the physical scan. Stay
// inside each convex patch. Never use the virtual design or assumed floor.
function references(f:Frame,planes:readonly Plane[]){
  const cells=new Map<number,Reference>();
  const eye=reconstruct(f,[.5,.5],1);
  for(let i=0;i<Math.min(planes.length,96);i++){
    const {label,points}=planes[i];
    if(!['floor','ceiling','table','wall'].includes(label))continue;
    const closed=points.length===5&&points[0].x===points[4].x&&points[0].y===points[4].y&&points[0].z===points[4].z;
    if(points.length!==4&&!closed)continue;
    const [a,b,c,d]=points;
    // Reject malformed or concave quads before interpolating.
    const cross=(p:typeof a,q:typeof a,r:typeof a)=>{
      const x=q.x-p.x,y=q.y-p.y,z=q.z-p.z,u=r.x-q.x,v=r.y-q.y,w=r.z-q.z;
      return [y*w-z*v,z*u-x*w,x*v-y*u];
    };
    const n=cross(a,b,c);
    if([cross(b,c,d),cross(c,d,a),cross(d,a,b)].some(m=>m[0]*n[0]+m[1]*n[1]+m[2]*n[2]<=0))continue;
    for(let x=1;x<=5;x++)for(let y=1;y<=5;y++){
      const u=x/6,v=y/6;
      const mix=(k:'x'|'y'|'z')=>(a[k]*(1-u)+b[k]*u)*(1-v)+(d[k]*(1-u)+c[k]*u)*v;
      const point={...worldToPlan(f.transform,{x:mix('x'),z:mix('z')}),z:mix('y')/INCH_M};
      const at=project(f,point);
      if(!at||at[0]<.04||at[0]>.96||at[1]<.04||at[1]>.96)continue;
      const cell=Math.floor(at[0]*10)+10*Math.floor(at[1]*10);
      const previous=cells.get(cell);
      if(!previous||distance(eye,previous.point)>distance(eye,point))cells.set(cell,{plane:i,at,point});
    }
  }
  return cells;
}

export function verifyDepth(f:Frame,pointer:Anchor|undefined,planes:readonly Plane[],decoded:number):Verification{
  const result:Verification={reason:'no pointer',matches:0,tested:0,planes:0,decoded};
  if(!decoded){result.reason='empty';return result;}
  const uv=pointer&&project(f,pointer);
  if(pointer&&!uv)result.reason='pointer outside depth view';
  if(pointer&&uv)try{
    const s=probe(f,uv),error=distance(s.point,pointer);
    result.pointerErrorIn=Math.round(error*100)/100;
    result.reason=s.support<5?'unstable pointer':error<2?'pointer':'pointer mismatch';
    if(result.reason==='pointer')return result;
  }catch{result.reason='missing or mixed pointer depth';}
  if(!planes.length)return result;
  const counts=new Map<number,number>();
  let left=1,right=0,top=1,bottom=0;
  for(const ref of references(f,planes).values()){
    try{
      const s=probe(f,ref.at);
      if(s.support<5)continue;
      result.tested++;
      if(distance(s.point,ref.point)>=2)continue;
      counts.set(ref.plane,(counts.get(ref.plane)??0)+1);
      result.matches++;
      left=Math.min(left,ref.at[0]);right=Math.max(right,ref.at[0]);
      top=Math.min(top,ref.at[1]);bottom=Math.max(bottom,ref.at[1]);
    }catch{ /* missing or mixed samples cannot validate the frame */ }
  }
  result.planes=[...counts.values()].filter(n=>n>=3).length;
  if(result.planes>=2&&result.matches>=8&&result.matches>=result.tested*.6&&right-left>.25&&bottom-top>.25)
    result.reason='scanned surfaces';
  return result;
}

export type ScannedPlanes=readonly Plane[];
