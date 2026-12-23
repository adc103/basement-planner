import type { Frame,UV } from '../core/photo-measure.js';
import { project,probe,distance,reconstruct } from '../core/photo-measure.js';
import type { Anchor } from '../core/aiSpatial.js';

type Plane={label:string;points:readonly {x:number;y:number;z:number}[]};
type Reference={plane:number;at:UV;point:Anchor};
export type Verification={reason:string;pointerErrorIn?:number;matches:number;tested:number;planes:number;decoded:number;scan:string;pointerDepth?:string;recent?:string;orientation?:string};

// Use the actual polygon, including concave room outlines. Project onto
// the most stable coordinate pair for an even-odd containment test.
type Axis='x'|'y'|'z';
function surface({points}:Plane){
  const n=points.length;
  if(n<3||n>512)return;
  let x=0,y=0,z=0;
  for(let i=0,j=n-1;i<n;j=i++){
    const a=points[j],b=points[i];
    x+=(a.y-b.y)*(a.z+b.z);
    y+=(a.z-b.z)*(a.x+b.x);
    z+=(a.x-b.x)*(a.y+b.y);
  }
  const length=Math.hypot(x,y,z);
  if(!Number.isFinite(length)||length<.001)return;
  x/=length;y/=length;z/=length;
  const p=points[0],d=x*p.x+y*p.y+z*p.z;
  if(points.some(q=>Math.abs(x*q.x+y*q.y+z*q.z-d)>.01))return;
  const dropX=Math.abs(x)>=Math.max(Math.abs(y),Math.abs(z));
  const u:Axis=dropX?'y':'x',v:Axis=dropX||Math.abs(y)>=Math.abs(z)?'z':'y';
  function contains(a:number,b:number){
    let inside=false;
    for(let i=0,j=n-1;i<n;j=i++){
      const r=points[j],s=points[i];
      if((r[v]>b)!==(s[v]>b)&&a<(s[u]-r[u])*(b-r[v])/(s[v]-r[v])+r[u])inside=!inside;
    }
    return inside;
  }
  return {x,y,z,d,u,v,contains};
}

// At most 100 shutter-time comparisons. Cast through the depth view so a
// nearby floor or wall filling the frame still supplies interior samples.
function references(f:Frame,planes:readonly Plane[],result:Verification){
  const surfaces=[];
  let eligible=0,floors=0,above=0;
  for(let i=0;i<Math.min(planes.length,96);i++){
    if(!['floor','ceiling','table','wall'].includes(planes[i].label))continue;
    eligible++;
    const s=surface(planes[i]);
    if(!s)continue;
    surfaces.push(s);
    if(planes[i].label==='floor'&&Math.abs(s.y)>.9){
      floors++;
      const m=f.pose;
      const y=(s.d-s.x*m[12]-s.z*m[14])/s.y;
      if(y<m[13]&&s.contains(m[12],m[14]))above++;
    }
  }
  const refs:Reference[]=[],m=f.pose,p=f.projection;
  const hit={x:0,y:0,z:0};
  for(let row=0;row<10;row++)for(let col=0;col<10;col++){
    const u=(col+.5)/10,v=(row+.5)/10;
    const a=(2*u-1+p[8])/p[0],b=(1-2*v+p[9])/p[5];
    const dx=m[0]*a+m[4]*b-m[8],dy=m[1]*a+m[5]*b-m[9],dz=m[2]*a+m[6]*b-m[10];
    let nearest=15,plane=-1;
    for(let i=0;i<surfaces.length;i++){
      const s=surfaces[i],den=s.x*dx+s.y*dy+s.z*dz;
      if(Math.abs(den)<.01)continue;
      const t=(s.d-s.x*m[12]-s.y*m[13]-s.z*m[14])/den;
      if(!(t>=.1&&t<nearest))continue;
      hit.x=m[12]+dx*t;hit.y=m[13]+dy*t;hit.z=m[14]+dz*t;
      if(!s.contains(hit[s.u],hit[s.v]))continue;
      nearest=t;plane=i;
    }
    if(plane>=0)refs.push({plane,at:[u,v],point:reconstruct(f,[u,v],nearest*1000)});
  }
  result.scan=planes.length+' supplied, '+eligible+' eligible, '+surfaces.length+' valid polygons, '+refs.length+' in-view rays, eye above '+above+'/'+floors+' floors';
  return refs;
}

// A stationary controller cannot corroborate itself repeatedly. Compare
// separated physical hits to distinct image cells in the *current* frame.
function recentAgreement(f:Frame,hits:readonly Anchor[],result:Verification){
  const cells=new Set<number>();
  let matches=0,minU=1,minV=1,maxU=0,maxV=0;
  for(const h of hits){
    const uv=project(f,h);
    if(!uv)continue;
    const cell=Math.floor(uv[0]*24)+25*Math.floor(uv[1]*24);
    if(cells.has(cell))continue;
    cells.add(cell);
    try{
      const s=probe(f,uv);
      if(s.support<5||distance(s.point,h)>=2)continue;
      matches++;
      minU=Math.min(minU,uv[0]);maxU=Math.max(maxU,uv[0]);
      minV=Math.min(minV,uv[1]);maxV=Math.max(maxV,uv[1]);
    }catch{ /* missing depth counts against agreement */ }
  }
  result.recent=matches+'/'+cells.size+' cells from '+hits.length+' hits';
  return matches>=6&&matches>=.8*cells.size&&Math.hypot(maxU-minU,maxV-minV)>.2;
}

export function verifyDepth(f:Frame,pointer:Anchor|undefined,planes:readonly Plane[],decoded:number,hits:readonly Anchor[]=[]):Verification{
  const result:Verification={reason:'no pointer',matches:0,tested:0,planes:0,decoded,scan:'not needed'};
  if(!decoded){result.reason='empty';return result;}
  const uv=pointer&&project(f,pointer);
  if(pointer&&!uv)result.reason='pointer outside depth view';
  if(pointer&&uv)try{
    const s=probe(f,uv),error=distance(s.point,pointer);
    result.pointerErrorIn=Math.round(error*100)/100;
    const eye=reconstruct(f,[.5,.5],1);
    result.pointerDepth='hit '+Math.round(distance(eye,pointer))+' in, depth '+Math.round(distance(eye,s.point))+
      ' in, elevation '+Math.round(s.point.z)+' in, support '+s.support+'/9';
    result.reason=s.support<5?'unstable pointer':error<2?'pointer':'pointer mismatch';
    if(result.reason==='pointer')return result;
  }catch{result.reason='missing or mixed pointer depth';}
  if(hits.length&&recentAgreement(f,hits,result)){
    result.reason='recent physical hits';
    return result;
  }
  if(!planes.length){result.scan='no physical planes supplied';return result;}
  const counts=new Map<number,number>();
  let left=1,right=0,top=1,bottom=0;
  for(const ref of references(f,planes,result)){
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

// Window depth on this headset arrives upside down, so it is always flipped.
// Count samples at floor height both ways, to notice if a browser update ever
// changes that. This only warns; it never discards or re-flips anything.
function floorSamples(f:Frame,reverse:boolean){
  const {width:w,height:h,mm,pose:m,projection:p}=f;
  let matches=0;
  for(let r=0;r<16;r++)for(let c=0;c<16;c++){
    const x=Math.floor((c+.5)*w/16),y=Math.floor((r+.5)*h/16);
    const depth=mm[(reverse?h-1-y:y)*w+x];
    if(!depth)continue;
    const a=(2*(x+.5)/w-1+p[8])/p[0],b=(1-2*(y+.5)/h+p[9])/p[5];
    const slope=m[1]*a+m[5]*b-m[9];
    if(slope>=-.2||Math.abs(m[13]+slope*depth/1000)>=.0508)continue;
    matches++;
  }
  return matches;
}

export function rowOrder(f:Frame){
  if(f.width<32||f.height<32||f.pose[13]<.5)return {note:'rows flipped',upsideDown:false};
  const kept=floorSamples(f,false),other=floorSamples(f,true);
  const upsideDown=other>=24&&other>=3*kept;
  return {note:'rows flipped, floor samples '+kept+' as used, '+other+' as delivered'+(upsideDown?', looks upside down':''),upsideDown};
}

export function flipRows(f:Frame){
  const flipped=new Uint16Array(f.mm.length);
  for(let y=0;y<f.height;y++)
    flipped.set(f.mm.subarray(y*f.width,(y+1)*f.width),(f.height-1-y)*f.width);
  return flipped;
}

export type ScannedPlanes=readonly Plane[];
