import type { DepthView } from '../depth-decode.js';
import type { Point, Wall, RoomSnapshot, SceneSurface } from './room-map.js';

/** Actual indexed geometry, with vertices in the anchored room coordinate system. */
export interface RoomMesh {
  label: string;
  vertices: Float32Array;
  indices: Uint32Array;
  /** Native mesh-space to anchored room-space transform at capture. */
  pose?: number[];
}
export interface MeshWall {
  wall: Wall;
  /** Geometry source; a saved mesh cannot be selected without live support. */
  source: 'live-mesh' | 'scene+live-mesh';
  liveSpan: [number, number];
  samples: number;
}
export interface MeshSnapshot {
  map: RoomSnapshot;
  walls: MeshWall[];
  triangles: number;
  nativeTriangles: number;
}

/** Triangulate the registered, organized live depth image. Do not bridge
 * discontinuities, holes, or between distinct surfaces. */
export function depthMesh(view: DepthView, stride = Math.max(2,Math.floor(Math.max(view.width,view.height)/64))): RoomMesh {
  const {width:w,height:h,depth,pose:m,projection:q}=view;
  const cols=Math.ceil(w/stride), rows=Math.ceil(h/stride);
  const vertices=new Float32Array(cols*rows*3);
  const triangles:number[]=[];
  for(let r=0;r<rows;r++)for(let c=0;c<cols;c++){
    const i=r*cols+c,k=i*3, u=c*stride,v=r*stride,d=depth[v*w+u];
    if(!(d>.20&&d<6)){vertices[k]=NaN;continue;}
    const x=d*((u+.5)*2/w-1+q[8])/q[0], y=d*(1-(v+.5)*2/h+q[9])/q[5];
    vertices[k]=m[12]+m[0]*x+m[4]*y-m[8]*d;
    vertices[k+1]=m[13]+m[1]*x+m[5]*y-m[9]*d;
    vertices[k+2]=m[14]+m[2]*x+m[6]*y-m[10]*d;
  }
  const edge=(a:number,b:number)=>{
    a*=3;b*=3;
    const x=vertices[a]-vertices[b],y=vertices[a+1]-vertices[b+1],z=vertices[a+2]-vertices[b+2];
    return x*x+y*y+z*z<.19*.19;
  };
  const face=(a:number,b:number,c:number)=>{
    if(edge(a,b)&&edge(b,c)&&edge(c,a))triangles.push(a,b,c);
  };
  for(let r=0;r<rows-1;r++)for(let c=0;c<cols-1;c++){
    const a=r*cols+c,b=a+1,d=a+cols,e=d+1;
    face(a,b,e);face(a,e,d);
  }
  return {label:'live-depth',vertices,indices:Uint32Array.from(triangles)};
}

type V2=[number,number];
const DOT=.965, DIST=.055, CELL=.075;
const length=(w:Wall)=>Math.hypot(w.b[0]-w.a[0],w.b[1]-w.a[1]);
const key=(p:Point)=>Math.floor(p[0]/CELL)+','+Math.floor(p[1]/CELL)+','+Math.floor(p[2]/CELL);
const median=(a:number[])=>a.sort((x,y)=>x-y)[a.length>>1];
const tOf=(n:V2,p:Point)=>-n[1]*p[0]+n[0]*p[2];
const offset=(n:V2,p:Point)=>n[0]*p[0]+n[1]*p[2];

class Patch {
  readonly points=new Map<string,Point>();
  n:V2; d:number; lo=Infinity; hi=-Infinity; bot=Infinity; top=-Infinity;
  cx=0; cz=0; views=0; last=-1;
  constructor(readonly id:number,n:V2,p:Point){this.n=n;this.d=offset(n,p);}
  add(p:Point) {
    if(!Number.isFinite(p[0]))return;
    const k=key(p);if(this.points.has(k)||this.points.size>=4200)return;
    this.points.set(k,p);
    const t=tOf(this.n,p);this.lo=Math.min(this.lo,t);this.hi=Math.max(this.hi,t);
    this.bot=Math.min(this.bot,p[1]);this.top=Math.max(this.top,p[1]);
  }
  fit(){
    const pts=[...this.points.values()];if(pts.length<3)return;
    let x=0,z=0;for(const p of pts){x+=p[0];z+=p[2];}x/=pts.length;z/=pts.length;
    let xx=0,xz=0,zz=0;
    for(const p of pts){const a=p[0]-x,b=p[2]-z;xx+=a*a;xz+=a*b;zz+=b*b;}
    const angle=.5*Math.atan2(2*xz,xx-zz);
    const n:V2=[-Math.sin(angle),Math.cos(angle)];
    if(n[0]*this.n[0]+n[1]*this.n[1]<0){n[0]*=-1;n[1]*=-1;}
    // The face normal is the seed; its horizontal PCA may only refine it,
    // never rotate a nearly point-like vertical support by 90 degrees.
    if(xx+zz>pts.length*.0025&&n[0]*this.n[0]+n[1]*this.n[1]>.95)this.n=n;
    this.cx=x;this.cz=z;this.d=this.n[0]*x+this.n[1]*z;
    this.lo=Infinity;this.hi=-Infinity;this.bot=Infinity;this.top=-Infinity;
    for(const p of pts){const t=tOf(this.n,p);this.lo=Math.min(this.lo,t);this.hi=Math.max(this.hi,t);this.bot=Math.min(this.bot,p[1]);this.top=Math.max(this.top,p[1]);}
  }
  accepts(nx:number,nz:number,p:Point){
    const dot=Math.abs(this.n[0]*nx+this.n[1]*nz);
    const t=tOf(this.n,p),r=Math.abs(offset(this.n,p)-this.d);
    return dot>=DOT&&r<DIST&&t>=this.lo-.45&&t<=this.hi+.45&&p[1]>=this.bot-.45&&p[1]<=this.top+.45?r+.035*(1-dot):Infinity;
  }
  merge(other:Patch){
    if(Math.abs(this.n[0]*other.n[0]+this.n[1]*other.n[1])<.985)return false;
    if(Math.abs(this.n[0]*other.cx+this.n[1]*other.cz-this.d)>.045||
       Math.abs(other.n[0]*this.cx+other.n[1]*this.cz-other.d)>.045)return false;
    const t=-this.n[1]*other.cx+this.n[0]*other.cz, half=(other.hi-other.lo)/2;
    if(t+half<this.lo-.35||t-half>this.hi+.35||other.bot>this.top+.35||other.top<this.bot-.35)return false;
    for(const p of other.points.values())this.add(p);
    this.views=Math.max(this.views,other.views);this.fit();return true;
  }
  get strong(){return this.points.size>=12&&this.hi-this.lo>=.35&&this.top-this.bot>=.55;}
}
type Level={y:number; points:Map<string,Point>; views:number; last:number};

class MeshSurfaces {
  patches:Patch[]=[];
  levels:Level[]=[];
  count=0;triangles=0;next=1;
  ingest(mesh:RoomMesh,view:number,native=false){
    const v=mesh.vertices,ix=mesh.indices;
    this.triangles+=Math.floor(ix.length/3);
    const point=(i:number):Point=>[v[i*3],v[i*3+1],v[i*3+2]];
    for(let i=0;i+2<ix.length;i+=3){
      const a=point(ix[i]),b=point(ix[i+1]),c=point(ix[i+2]);
      const ux=b[0]-a[0],uy=b[1]-a[1],uz=b[2]-a[2],vx=c[0]-a[0],vy=c[1]-a[1],vz=c[2]-a[2];
      const nx=uy*vz-uz*vy,ny=uz*vx-ux*vz,nz=ux*vy-uy*vx,n=Math.hypot(nx,ny,nz);
      if(!(n>.00006))continue;
      const p:Point=[(a[0]+b[0]+c[0])/3,(a[1]+b[1]+c[1])/3,(a[2]+b[2]+c[2])/3];
      if(Math.abs(ny)/n>.94){
        let q=this.levels.find(q=>Math.abs(q.y-p[1])<.055);
        if(!q){if(this.levels.length>=24)continue;this.levels.push(q={y:p[1],points:new Map(),views:0,last:-1});}
        if(q.last!==view){q.views++;q.last=view;}
        for(const pt of [a,b,c,p])if(q.points.size<6500&&Math.abs(pt[1]-q.y)<.08)q.points.set(key(pt),pt);
        continue;
      }
      if(Math.abs(ny)/n>.32)continue;
      const mag=Math.hypot(nx,nz), x=nx/mag,z=nz/mag;
      let best:Patch|undefined,score=Infinity;
      for(const q of this.patches){const s=q.accepts(x,z,p);if(s<score){score=s;best=q;}}
      if(!best){
        if(this.patches.length>=160)continue;
        best=new Patch(this.next++,[x,z],p);this.patches.push(best);
      }
      if(best.last!==view){best.views++;best.last=view;}
      for(const pt of [a,b,c,p])if(Math.abs(offset(best.n,pt)-best.d)<DIST*1.4)best.add(pt);
    }
    for(const p of this.patches)if(p.last===view)p.fit();
    // Coalesce nearby portions of the same actual mesh face. A parallel
    // curtain with a distinct offset is not coplanar and stays separate.
    for(let i=0;i<this.patches.length;i++){
      const a=this.patches[i];if(a.points.size<5)continue;
      for(let j=this.patches.length-1;j>i;j--)if(this.patches[j].points.size>=5&&a.merge(this.patches[j]))this.patches.splice(j,1);
    }
    if(!native)this.patches=this.patches.filter(p=>p.points.size>=6||p.last===view).sort((a,b)=>b.points.size-a.points.size).slice(0,100);
    for(const q of this.levels)if(q.last===view&&q.points.size>3)q.y=median([...q.points.values()].map(p=>p[1]));
  }
  clear(){this.patches=[];this.levels=[];this.count=0;this.triangles=0;this.next=1;}
}

function wallPoint(n:V2,d:number,t:number):V2{return [n[0]*d-n[1]*t,n[1]*d+n[0]*t];}
function range(p:Patch,n:V2):[number,number]{
  let lo=Infinity,hi=-Infinity;for(const v of p.points.values()){const t=tOf(n,v);lo=Math.min(lo,t);hi=Math.max(hi,t);}return [lo,hi];
}
function overlap(a:[number,number],b:[number,number]){return Math.max(0,Math.min(a[1],b[1])-Math.max(a[0],b[0]));}
function levelAt(levels:Level[],p:Patch,top:boolean){
  let best:Level|undefined,score=0;
  for(const l of levels){
    if(l.points.size<12||(top?l.y<1.7:Math.abs(l.y)>.18)||Math.abs(l.y-(top?p.top:p.bot))>.32)continue;
    // A horizontal surface must actually touch this wall, not belong to
    // another room/floor or a distant ceiling at the same elevation.
    let votes=0;
    for(const v of l.points.values()){
      const t=tOf(p.n,v);
      if(t>=p.lo-.15&&t<=p.hi+.15&&Math.abs(offset(p.n,v)-p.d)<.45)votes++;
    }
    if(votes>=8&&votes>score){best=l;score=votes;}
  }
  return best;
}

/** Refine each face from the ceiling-adjacent portion of its connected
 * triangle support where available. This rejects foreground clutter and
 * preserves distinct parallel surfaces rather than averaging them. */
function structuralPatches(mesh:MeshSurfaces):Patch[]{
  const strong=mesh.patches.filter(p=>p.strong&&p.points.size>=24);
  const out:Patch[]=[];
  for(const seed of strong){
    const roof=levelAt(mesh.levels,seed,true);
    if(!roof&&seed.top-seed.bot<1.15)continue;
    const near=strong.filter(p=>Math.abs(p.n[0]*seed.n[0]+p.n[1]*seed.n[1])>.955&&
      Math.abs(seed.n[0]*p.cx+seed.n[1]*p.cz-seed.d)<.16);
    const p=new Patch(seed.id,[...seed.n],[seed.cx,seed.top,seed.cz]);p.d=seed.d;p.views=seed.views;
    for(const q of near)for(const v of q.points.values()){
      if(roof&&(v[1]>roof.y-.035||v[1]<roof.y-.48))continue;
      const t=tOf(seed.n,v);
      if(t<seed.lo-.45||t>seed.hi+.45||Math.abs(offset(seed.n,v)-seed.d)>.045)continue;
      p.add(v);
    }
    if(p.points.size<12||p.hi-p.lo<.35)continue;
    p.fit();
    const lo=p.lo,hi=p.hi;
    // Recover observed full-height support without moving the refined plane.
    for(const q of near)for(const v of q.points.values()){
      const t=tOf(p.n,v);
      if(t<lo-.38||t>hi+.38||Math.abs(offset(p.n,v)-p.d)>.048)continue;
      p.add(v);
    }
    if(p.strong)out.push(p);
  }
  // Consolidate multiple overlapping seeds of a single physical face,
  // but keep distinct offset planes (e.g. curtain vs wall) selectable.
  const unique:Patch[]=[];
  for(const p of out.sort((a,b)=>b.points.size-a.points.size)){
    if(unique.some(q=>{
      if(Math.abs(q.n[0]*p.n[0]+q.n[1]*p.n[1])<=.995)return false;
      // Different fitted hypotheses can be derived from the same triangles.
      // Keep the better-supported one, not two competing outlines. Compare
      // actual sample positions, not mere occupancy of the same voxel.
      let shared=0;
      for(const [k,v] of p.points){
        const u=q.points.get(k);
        if(u&&(u===v||Math.hypot(u[0]-v[0],u[1]-v[1],u[2]-v[2])<.012)&&++shared>=.7*p.points.size)return true;
      }
      return Math.abs(q.n[0]*p.cx+q.n[1]*p.cz-q.d)<.035&&
        Math.abs(p.n[0]*q.cx+p.n[1]*q.cz-p.d)<.035&&overlap([q.lo,q.hi],range(p,q.n))>.55*Math.min(q.hi-q.lo,p.hi-p.lo);
    }))continue;
    unique.push(p);
  }
  return unique;
}
/** The scene mesh may extend a measured face, but never replace its live
 * plane. Only use a connected, geometrically matching region of the saved
 * mesh. This deliberately rejects a stale or shifted Space Setup. */
function supportedNative(p:Patch,native:Patch[]){
  let chosen:Patch|undefined,best=0;
  for(const q of native){
    if(q.points.size<4||q.hi-q.lo<.35||q.top-q.bot<.55||
      Math.abs(p.n[0]*q.n[0]+p.n[1]*q.n[1])<.99)continue;
    const qSpan=range(q,p.n),pSpan:[number,number]=[p.lo,p.hi],common=overlap(qSpan,pSpan);
    if(common<Math.min(.65,(p.hi-p.lo)*.7)||Math.max(0,Math.min(p.top,q.top)-Math.max(p.bot,q.bot))<.45)continue;
    // Verify the native face across the overlapping observed interval, not
    // just a single sample where two offset or tilted planes can cross.
    const q0=wallPoint(q.n,q.d,q.lo),q1=wallPoint(q.n,q.d,q.hi);
    const t0=-p.n[1]*q0[0]+p.n[0]*q0[1],t1=-p.n[1]*q1[0]+p.n[0]*q1[1];
    const distAt=(t:number)=>{
      const f=(t-t0)/(t1-t0);
      return Math.abs(p.n[0]*(q0[0]+f*(q1[0]-q0[0]))+p.n[1]*(q0[1]+f*(q1[1]-q0[1]))-p.d);
    };
    if(distAt(Math.max(qSpan[0],p.lo))>.045||distAt(Math.min(qSpan[1],p.hi))>.045)continue;
    if(common>best){chosen=q;best=common;}
  }
  return chosen;
}
function intersect(a:Wall,b:Wall):V2|null{
  const det=a.n[0]*b.n[1]-a.n[1]*b.n[0];
  return Math.abs(det)<.26?null:[(a.d*b.n[1]-a.n[1]*b.d)/det,(a.n[0]*b.d-a.d*b.n[0])/det];
}

/** Connect only adjacent observed face extents. The same line intersection
 * works for concave, convex, and oblique corners; no closed room required. */
function join(walls:MeshWall[]){
  const pairs:{i:number;j:number;a:0|1;b:0|1;p:V2;cost:number}[]=[];
  for(let i=0;i<walls.length;i++)for(let j=i+1;j<walls.length;j++){
    const a=walls[i],b=walls[j],w=a.wall,v=b.wall;
    if(a.samples<45||b.samples<45||!w.top.measured||!v.top.measured||Math.min(w.top.y,v.top.y)-Math.max(w.bottom.y,v.bottom.y)<.35)continue;
    const p=intersect(w,v);if(!p)continue;
    const t=(n:V2)=>-n[1]*p[0]+n[0]*p[1];
    for(const e of [0,1] as const)for(const f of [0,1] as const){
      const x=e===0?w.a:w.b,y=f===0?v.a:v.b;
      const da=Math.hypot(x[0]-p[0],x[1]-p[1]),db=Math.hypot(y[0]-p[0],y[1]-p[1]);
      // Saved mesh may propose an extent, but an observed junction requires
      // live triangle support on both faces in its vicinity.
      if(da>.22||db>.22||Math.abs(t(w.n)-a.liveSpan[e])>.22||Math.abs(t(v.n)-b.liveSpan[f])>.22)continue;
      pairs.push({i,j,a:e,b:f,p,cost:da+db+.08/(1+a.samples/100)+.08/(1+b.samples/100)});
    }
  }
  const occupied=new Set<number>();
  for(const pair of pairs.sort((a,b)=>a.cost-b.cost)){
    const {i,j,a,b,p}=pair,ka=i*2+a,kb=j*2+b;
    if(occupied.has(ka)||occupied.has(kb))continue;
    const w=walls[i].wall,v=walls[j].wall;
    if(a===0)w.a=p;else w.b=p;if(b===0)v.a=p;else v.b=p;
    w.ends[a]={kind:'intersection',at:-w.n[1]*p[0]+w.n[0]*p[1],neighbor:v.plane};
    v.ends[b]={kind:'intersection',at:-v.n[1]*p[0]+v.n[0]*p[1],neighbor:w.plane};
    occupied.add(ka);occupied.add(kb);
  }
}

const structural=(label:string)=>/^(?:|unknown|wall|wallface|globalmesh|room|roommesh|floor|ceiling|livedepth)$/i.test(label.replace(/[ _-]/g,''));

/** One mesh surface model. Native topology is a saved observation; the
 * live mesh is the registration check and authority on the surface location. */
export class MeshWallModel {
  private live=new MeshSurfaces();
  private saved=new MeshSurfaces();
  private poses:ArrayLike<number>[]=[];
  private scene:SceneSurface[]=[];
  private meshCount=0;
  private nativeTriangles=0;
  private frameCount=0;
  reset(){this.live.clear();this.saved.clear();this.poses=[];this.scene=[];this.meshCount=0;this.nativeTriangles=0;this.frameCount=0;}
  setScene(meshes:RoomMesh[],planes:SceneSurface[]){
    this.scene=planes;this.meshCount=meshes.length;this.nativeTriangles=meshes.reduce((n,m)=>n+m.indices.length/3,0);this.saved.clear();
    for(const [i,m] of meshes.entries())if(structural(m.label))this.saved.ingest(m,i,true);
  }
  add(view:DepthView){
    const pose=view.pose;
    if(this.poses.some(p=>Math.hypot(p[12]-pose[12],p[13]-pose[13],p[14]-pose[14])<.065&&p[8]*pose[8]+p[9]*pose[9]+p[10]*pose[10]>.981))return false;
    this.poses.push(Array.from(pose));if(this.poses.length>96)this.poses.shift();
    this.live.ingest(depthMesh(view),++this.frameCount);return true;
  }
  snapshot():MeshSnapshot{
    const candidates:MeshWall[]=[], observed=new Map<string,V2>();
    const map:RoomSnapshot={frames:this.frameCount,observed:[],horizontal:[],scene:this.scene,meshCount:this.meshCount};
    for(const p of this.live.patches)for(const q of p.points.values()){
      const k=Math.floor(q[0]/.1)+','+Math.floor(q[2]/.1);if(!observed.has(k))observed.set(k,[q[0],q[2]]);
    }
    map.observed=[...observed.values()];
    map.horizontal=this.live.levels.map(l=>({y:l.y,ceiling:l.y>1.8,views:l.views,points:[...l.points.values()].filter((_,i)=>i%4===0)}));
    for(const p of structuralPatches(this.live)){
      if(!p.strong||p.views<1)continue;
      const liveSpan:[number,number]=[p.lo,p.hi],native=supportedNative(p,this.saved.patches);
      const ns=native?range(native,p.n):liveSpan;
      // Native range is a preview hint only after registration against
      // current live triangles. An unsupported end remains dashed.
      const lo=Math.min(p.lo,ns[0]),hi=Math.max(p.hi,ns[1]);
      const ceiling=levelAt(this.live.levels,p,true),floor=levelAt(this.live.levels,p,false);
      const top=ceiling?.y??p.top,bottom=floor?.y??0;
      if(top-bottom<.55)continue;
      const w:Wall={id:'mesh:'+p.id,plane:p.id,aliases:[],n:[...p.n],d:p.d,a:wallPoint(p.n,p.d,lo),b:wallPoint(p.n,p.d,hi),
        bottom:{y:bottom,measured:!!floor},top:{y:top,measured:!!ceiling},
        ends:[{kind:'observed',at:lo},{kind:'observed',at:hi}],views:p.views,rms:0,ready:false,scene:!!native,conflict:false};
      const points=[...p.points.values()];
      w.rms=Math.sqrt(points.reduce((s,v)=>s+(offset(p.n,v)-p.d)**2,0)/points.length);
      candidates.push({wall:w,source:native?'scene+live-mesh':'live-mesh',liveSpan,samples:p.points.size});
    }
    join(candidates);
    for(const {wall} of candidates)wall.ready=wall.ends.every(e=>e.kind==='intersection')&&wall.top.measured&&wall.bottom.measured;
    return {map,walls:candidates,triangles:this.live.triangles,nativeTriangles:this.nativeTriangles};
  }
}

/** Aim at a live, exposed surface. A saved plane behind the measured hit,
 * or a mesh face away from the ray, may not steal the selection. */
export function pickMeshWall(walls:MeshWall[],origin:Point,ray:Point,liveHit:number|null){
  if(liveHit===null)return null;
  const x=origin[0]+ray[0]*liveHit,y=origin[1]+ray[1]*liveHit,z=origin[2]+ray[2]*liveHit;
  let best:MeshWall|null=null,score=Infinity;
  for(const m of walls){
    const w=m.wall,n=w.n,t=-n[1]*x+n[0]*z;
    const displacement=Math.abs(n[0]*x+n[1]*z-w.d);
    if(Math.abs(n[0]*ray[0]+n[1]*ray[2])<.16||displacement>.075||
       t<m.liveSpan[0]-.12||t>m.liveSpan[1]+.12||y<w.bottom.y-.05||y>w.top.y+.06)continue;
    const cost=displacement+.025/(1+length(w))+(w.top.measured?0:.025);
    if(cost<score){score=cost;best=m;}
  }
  return best;
}
export function sameMeshWall(a:Wall,b:Wall){
  if(Math.abs(a.n[0]*b.n[0]+a.n[1]*b.n[1])<.99)return false;
  const d=(p:V2)=>Math.abs(a.n[0]*p[0]+a.n[1]*p[1]-a.d);
  const t=(p:V2)=>-a.n[1]*p[0]+a.n[0]*p[1];
  const as=[t(a.a),t(a.b)].sort((x,y)=>x-y) as [number,number],bs=[t(b.a),t(b.b)].sort((x,y)=>x-y) as [number,number];
  return d(b.a)<.08&&d(b.b)<.08&&overlap(as,bs)>.75*Math.min(length(a),length(b));
}

/** Duplicate detection intentionally tolerates overlapping extents. A click
 * instead confirms the outline the user actually saw, including both ends. */
export function sameMeshPreview(a:Wall,b:Wall){
  const close=(p:V2,q:V2)=>Math.hypot(p[0]-q[0],p[1]-q[1])<=.035;
  return ((close(a.a,b.a)&&close(a.b,b.b))||(close(a.a,b.b)&&close(a.b,b.a)))&&
    Math.abs(a.top.y-b.top.y)<=.035&&Math.abs(a.bottom.y-b.bottom.y)<=.035;
}
