import type { Point } from './room-map.js';

type Normal = [number, number];
export interface SurfaceSample { p: Point; n: Normal; w: number }
export interface CornerFrame {
  id: number;
  // Packed, unmerged samples in the anchored room frame: xyz, nx, nz, weight.
  walls: Float32Array;
  level: Float32Array;
}
export interface MeasuredCorner {
  point: Point;
  /** Independent fits to disjoint sets of views, not an absolute accuracy guarantee. */
  spread: number;
  views: number;
  // Depth intersections have local face normals. RGB and directly aimed
  // endpoints do not need an estimated wall plane; two confirmed points define it.
  normals: [Normal, Normal] | null;
  source?: 'rgb' | 'aim';
  /** Session-relative shutter time of the last corroborated RGB junction. */
  observedAt?: number;
}
export interface CornerFitTrace {
  attempts: {aim:Point; counts:Record<string,number>; planes?:{normal:Normal;offset:number;support:number}[]; rejected:Record<string,number>; winner?:{offsets:number[];residuals:number[];support:number[];split:Point[];outside:number;score:number}}[];
  outcome?:string;
}
type Attempt=CornerFitTrace['attempts'][number];
type Sample = { x: number; y: number; z: number; nx: number; nz: number; w: number; view: number };
type Plane = { nx: number; nz: number; d: number; points: Sample[] };
type RoofSample = {y:number;view:number;x:number;z:number};
const RANGE = 1.10, ROOF_RANGE = 1.6, CELL = .045, BAND = .38, INLIER = .026;
const median = (v: number[]) => (v.sort((a,b)=>a-b), v[Math.floor(v.length/2)]);
const distance = (p: Sample, q: Plane) => p.x*q.nx+p.z*q.nz-q.d;
const matches = (p: Sample, q: Plane) => Math.abs(p.nx*q.nx+p.nz*q.nz)>.83 && Math.abs(distance(p,q))<INLIER;

export function cornerFrame(id:number, vertical:SurfaceSample[], horizontal:Point[], eyeY:number):CornerFrame {
  const walls=new Float32Array(vertical.length*6), level=new Float32Array(horizontal.length*3);
  let w=0,l=0;
  for(const s of vertical) if(s.p[1]>eyeY-.65){
    walls[w++]=s.p[0];walls[w++]=s.p[1];walls[w++]=s.p[2];
    walls[w++]=s.n[0];walls[w++]=s.n[1];walls[w++]=s.w;
  }
  for(const p of horizontal) if(p[1]>eyeY){
    level[l++]=p[0];level[l++]=p[1];level[l++]=p[2];
  }
  return {id,walls:walls.slice(0,w),level:level.slice(0,l)};
}

/** Equal spatial cells per independent view. Do not let a single dense
 * near-camera patch or a noisy curtain dominate the local wall fit. */
function local(frames:readonly CornerFrame[], aim:Point) {
  const walls:Sample[]=[], roof:RoofSample[]=[];
  for(const f of frames){
    const cells=new Map<string,Sample>();
    for(let k=0;k<f.walls.length;k+=6){
      const x=f.walls[k],y=f.walls[k+1],z=f.walls[k+2], h=aim[1]-y;
      if(h<.065||h>BAND||Math.hypot(x-aim[0],z-aim[2])>RANGE)continue;
      const key=Math.floor(x/CELL)+':'+Math.floor(y/CELL)+':'+Math.floor(z/CELL);
      const w=f.walls[k+5],old=cells.get(key);
      if(!old||w>old.w)cells.set(key,{x,y,z,nx:f.walls[k+3],nz:f.walls[k+4],w,view:f.id});
    }
    walls.push(...cells.values());
    const levels=new Set<string>();
    for(let k=0;k<f.level.length;k+=3){
      const x=f.level[k],y=f.level[k+1],z=f.level[k+2];
      if(Math.abs(y-aim[1])>.13||Math.hypot(x-aim[0],z-aim[2])>ROOF_RANGE)continue;
      const key=Math.floor(x/CELL)+':'+Math.floor(z/CELL)+':'+Math.floor(y/.025);
      if(levels.has(key))continue;
      levels.add(key);roof.push({x,y,z,view:f.id});
    }
  }
  return {walls,roof};
}

/** Robust weighted 2D total least squares. Gravity fixes vertical, but no
 * Manhattan/orthogonal assumption is imposed on either wall's direction. */
function fit(points:Sample[], seed:Plane):Plane|null {
  if(points.length<8)return null;
  let q=seed;
  for(let i=0;i<3;i++){
    let x=0,z=0,sw=0,xx=0,zz=0,xz=0;
    const weight=(p:Sample)=>Math.max(.15,p.w)*Math.min(1,.012/Math.max(.001,Math.abs(distance(p,q))));
    for(const p of points){const w=weight(p);sw+=w;x+=p.x*w;z+=p.z*w;}
    x/=sw;z/=sw;
    for(const p of points){const w=weight(p),a=p.x-x,b=p.z-z;xx+=w*a*a;zz+=w*b*b;xz+=w*a*b;}
    const angle=Math.atan2(2*xz,xx-zz)/2;
    let nx=-Math.sin(angle),nz=Math.cos(angle);
    if(nx*q.nx+nz*q.nz<0){nx=-nx;nz=-nz;}
    if(nx*seed.nx+nz*seed.nz<.94)return null;
    q={nx,nz,d:nx*x+nz*z,points};
  }
  return q;
}
function intersect(a:Plane,b:Plane):[number,number]|null{
  const det=a.nx*b.nz-a.nz*b.nx;
  return Math.abs(det)<.5?null:[(a.d*b.nz-b.d*a.nz)/det,(a.nx*b.d-b.nx*a.d)/det];
}

/** Extract a few local plane hypotheses from actual upper-wall samples. Use
 * spatial coverage (not pixel count) and weight exposed upper material. */
function planes(points:Sample[], y:number):Plane[]{
  const found:Plane[]=[];
  let randomState=126713;
  const random=(n:number)=>((randomState=(Math.imul(randomState,1664525)+1013904223)>>>0)%n);
  // Limit hypothesis scoring to one sample per spatial cell, while preserving
  // the full per-view samples for the final fit and validation.
  const unique=new Map<string,Sample>();
  for(const p of points){
    const key=Math.floor(p.x/CELL)+':'+Math.floor(p.y/CELL)+':'+Math.floor(p.z/CELL);
    if(!unique.has(key))unique.set(key,p);
  }
  let remaining=Array.from(unique.values());
  for(let round=0;round<6&&remaining.length>=20;round++){
    let best:Plane|null=null, score=0;
    for(let i=0;i<160;i++){
      const a=remaining[random(remaining.length)], b=remaining[random(remaining.length)];
      let nx=a.nx,nz=a.nz;
      if(i%4!==0){
        const dx=b.x-a.x,dz=b.z-a.z,l=Math.hypot(dx,dz);
        if(l<.22)continue;
        nx=-dz/l;nz=dx/l;
        if(Math.abs(nx*a.nx+nz*a.nz)<.83||Math.abs(nx*b.nx+nz*b.nz)<.83)continue;
      }
      const trial:Plane={nx,nz,d:nx*a.x+nz*a.z,points:[]};
      let hits=0;
      for(const p of remaining)if(matches(p,trial))hits+=y-p.y<.20?4:1;
      if(hits>score){score=hits;best=trial;}
    }
    if(!best||score<28)break;
    const seed=fit(remaining.filter(p=>matches(p,best!)),best);
    if(!seed)break;
    const inliers=points.filter(p=>matches(p,seed));
    const candidate=fit(inliers,seed);
    if(candidate)found.push(candidate);
    remaining=remaining.filter(p=>!matches(p,seed));
  }
  return found;
}

/** Require observed wall material near the junction and along both arms,
 * especially in the exposed band above furniture/curtains. Fit away from
 * the crease itself, whose depth is often blended between surfaces. */
function arm(p:Plane, other:Plane, x:number,z:number,y:number):Plane|null{
  let upper=0,near=0,lo=Infinity,hi=-Infinity;
  const cells=new Set<string>();
  for(const s of p.points){
    const t=-(s.x-x)*p.nz+(s.z-z)*p.nx;
    if(y-s.y<.24){
      cells.add(Math.floor(t/CELL)+':'+Math.floor(s.y/CELL));
      if(Math.abs(t)<.27)near++;
      upper++;
    }
    lo=Math.min(lo,t);hi=Math.max(hi,t);
  }
  // Reject an intersecting tabletop/cabinet face that never reaches the
  // architectural band, and a plane that continues through the junction.
  if(upper<10||near<4||cells.size<8||Math.max(hi,-lo)<.28||Math.min(hi,-lo)>.20)return null;
  const clean=p.points.filter(s=>Math.abs(distance(s,other))>.09&&y-s.y>.085);
  return fit(clean,p);
}

/** Fit the third (level ceiling) plane to the actual local observations.
 * Gravity supplies its normal; the measured median supplies its offset.
 * Neither the pointer nor the broad room height supplies the result. */
function roofHeight(points:RoofSample[]):number|null {
  if(points.length<10)return null;
  const y=median(points.map(p=>p.y));
  return median(points.map(p=>Math.abs(p.y-y)))<=.018?y:null;
}

function validate(a:Plane,b:Plane,roof:RoofSample[],evidence?:{value?:NonNullable<Attempt['winner']>}):MeasuredCorner|null{
  // The first two planes are constrained vertical by gravity, not to 90°
  // relative to one another. Evaluate the fitted third plane at their join.
  const junction=(pa:Plane|null,pb:Plane|null,levels:RoofSample[]):Point|null=>{
    if(!pa||!pb)return null;
    const v=intersect(pa,pb);
    if(!v)return null;
    const y=roofHeight(levels);
    return y===null?null:[v[0],y,v[1]];
  };
  const point=junction(a,b,roof);
  if(!point)return null;
  // Repeat fits on different observed keyframes of each surface.
  // This measures repeatability, not absolute sensor accuracy.
  const split=<T extends {view:number}>(points:T[]):[T[],T[]]=>{
    const ids=[...new Set(points.map(p=>p.view))].sort((a,b)=>a-b);
    const even=new Set(ids.filter((_,i)=>i%2===0));
    return [points.filter(p=>even.has(p.view)),points.filter(p=>!even.has(p.view))];
  };
  const as=split(a.points),bs=split(b.points),rs=split(roof);
  const first=junction(fit(as[0],a),fit(bs[0],b),rs[0]);
  const second=junction(fit(as[1],a),fit(bs[1],b),rs[1]);
  if(!first||!second)return null;
  const spread=Math.hypot(first[0]-second[0],first[1]-second[1],first[2]-second[2]);
  if(spread>.035)return null;
  const residuals=[a,b].map(p=>median(p.points.map(s=>Math.abs(distance(s,p)))));
  if(residuals.some(r=>r>.018))return null;
  if(evidence)evidence.value={offsets:[a.d,b.d,point[1]],residuals:[...residuals,median(roof.map(p=>Math.abs(p.y-point[1])))],support:[a.points.length,b.points.length,roof.length],split:[first,second],outside:0,score:0};
  return {point,spread,views:Math.min(new Set(a.points.map(p=>p.view)).size,new Set(b.points.map(p=>p.view)).size,new Set(roof.map(p=>p.view)).size),normals:[[a.nx,a.nz],[b.nx,b.nz]]};
}

/** The aim only limits where to search. No global wall candidates, saved
 * corners, inferred bounds or pointer coordinates enter the result. */
function solveLocal(frames:readonly CornerFrame[], aim:Point,trace?:CornerFitTrace):MeasuredCorner|null {
  const attempt:Attempt|undefined=trace?{aim,counts:{frames:frames.length},rejected:{}}:undefined;
  if(attempt)trace!.attempts.push(attempt);
  const reject=(reason:string)=>{if(attempt)attempt.rejected[reason]=(attempt.rejected[reason]??0)+1;};
  if(frames.length<2){reject('views');return null;}
  const {walls,roof}=local(frames,aim);
  if(attempt)Object.assign(attempt.counts,{walls:walls.length,roof:roof.length});
  if(walls.length<40||roof.length<30){reject('samples');return null;}
  // Select a locally supported horizontal layer before fitting vertical faces.
  const h=median(roof.map(p=>p.y));
  const ceiling=roof.filter(p=>Math.abs(p.y-h)<.025);
  if(attempt)attempt.counts.ceiling=ceiling.length;
  if(ceiling.length<30){reject('ceiling');return null;}
  const y=median(ceiling.map(p=>p.y));
  const ps=planes(walls,y);
  if(attempt)attempt.planes=ps.map(p=>({normal:[p.nx,p.nz],offset:p.d,support:p.points.length}));
  let best:MeasuredCorner|null=null,score=Infinity;
  for(let i=0;i<ps.length;i++)for(let j=i+1;j<ps.length;j++){
    const a=ps[i],b=ps[j],rough=intersect(a,b);
    if(!rough||Math.hypot(rough[0]-aim[0],rough[1]-aim[2])>.40){reject('junction');continue;}
    const aa=arm(a,b,rough[0],rough[1],y),bb=arm(b,a,rough[0],rough[1],y);
    if(!aa||!bb){reject('arms');continue;}
    const v=intersect(aa,bb);
    if(!v||Math.hypot(v[0]-rough[0],v[1]-rough[1])>.08){reject('refit');continue;}
    const localRoof=ceiling.filter(p=>Math.abs(p.x*aa.nx+p.z*aa.nz-aa.d)>.085&&
      Math.abs(p.x*bb.nx+p.z*bb.nz-bb.d)>.085&&Math.hypot(p.x-v[0],p.z-v[1])<ROOF_RANGE);
    if(localRoof.length<20){reject('local-roof');continue;}
    const evidence=attempt?{} as {value?:NonNullable<Attempt['winner']>}:undefined;
    const result=validate(aa,bb,localRoof,evidence);
    if(!result||Math.abs(result.point[1]-aim[1])>.10){reject('validation');continue;}
    // A real ceiling-to-wall junction cannot have observed ceiling
    // extending *through* the wall. This separates curtains/foreground
    // planes from the structural face, even if both fit extremely well.
    const beyond=(p:Plane)=>{
      const sign=p.points.reduce((n,s)=>n+p.nx*s.nx+p.nz*s.nz,0)>0?1:-1;
      const cells=new Set<string>();
      for(const r of ceiling)if(Math.hypot(r.x-v[0],r.z-v[1])<.8&&
        (r.x*p.nx+r.z*p.nz-p.d)*sign<-.055)cells.add(Math.floor(r.x/.045)+':'+Math.floor(r.z/.045));
      return cells.size;
    };
    const outside=beyond(aa)+beyond(bb);
    if(outside>12){reject('ceiling-through-wall');continue;}
    const support=Math.min(aa.points.length,bb.points.length);
    const s=outside*.012+result.spread*1.5+.10/Math.sqrt(support/40) +
      .02*Math.hypot(result.point[0]-aim[0],result.point[2]-aim[2]);
    if(s<score){score=s;best=result;if(attempt&&evidence?.value)attempt.winner={...evidence.value,outside,score:s};}
  }
  return best;
}

/** Re-centre the fit on the measured junction once, so moving the pointer
 * within a corner's selection region doesn't change the measurement window. */
export function measureCorner(frames:readonly CornerFrame[], aim:Point,trace?:CornerFitTrace):MeasuredCorner|null {
  const seed:Point=[Math.round(aim[0]/.25)*.25,Math.round(aim[1]/.025)*.025,Math.round(aim[2]/.25)*.25];
  const first=solveLocal(frames,seed,trace);
  if(!first){if(trace)trace.outcome='no-local-fit';return null;}
  const center:Point=[Math.round(first.point[0]/.25)*.25,seed[1],Math.round(first.point[2]/.25)*.25];
  const measured=center[0]===seed[0]&&center[2]===seed[2]?first:solveLocal(frames,center,trace);
  if(!measured||Math.hypot(measured.point[0]-first.point[0],measured.point[2]-first.point[2])>.15||
    Math.hypot(measured.point[0]-aim[0],measured.point[2]-aim[2])>.40){if(trace)trace.outcome='unstable-refit';return null;}
  if(trace)trace.outcome='measured';
  return measured;
}
