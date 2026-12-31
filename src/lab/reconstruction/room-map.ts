/** A room model, independent of rendering, input and saved plans. All coordinates
 * are measured meters in the anchored, gravity-aligned room frame. */
import type { DepthView } from '../depth-decode.js';
import { cornerFrame, measureCorner, type CornerFrame, type MeasuredCorner } from './local-corner.js';

export type Point = [number, number, number];
type Vec2 = [number, number];
type Sample = { p: Point; n: Vec2; w: number };
type View = { image: DepthView; at: number };
export type Boundary = 'intersection' | 'open edge' | 'observed' | 'confirmed';
export interface Edge { kind: Boundary; at: number; neighbor?: number }
export interface Height { y: number; measured: boolean }
export interface Wall {
  id: string; plane: number; aliases:number[]; n: Vec2; d: number;
  a: Vec2; b: Vec2; bottom: Height; top: Height;
  ends: [Edge, Edge]; views: number; rms: number; ready: boolean;
  /** A matching saved scene plane is context, not live confirmation. */
  scene: boolean; conflict: boolean;
}
export interface SceneSurface { label: string; points: Point[] }
export interface RoomSnapshot {
  frames: number; walls: Wall[]; horizontal: { y: number; ceiling: boolean; views: number; points: Point[] }[];
  scene: SceneSurface[]; meshCount: number;
}
type Patch = { n: Vec2; d: number; points: Sample[]; view: number };
type Plane = { id: number; aliases:number[]; n: Vec2; d: number; patches: Patch[]; points: Sample[]; rms: number };
type Horizontal = { y: number; ceiling: boolean; points: Point[]; views: Set<number> };
type Run = { plane: Plane; lo: number; hi: number; low: number; high: number };
const DOT = (a: Vec2, b: Vec2) => a[0]*b[0]+a[1]*b[1];
const tangent = (n: Vec2): Vec2 => [-n[1],n[0]];
const S = (p: Point, n: Vec2) => p[0]*n[0]+p[2]*n[1];
const dist = (a: Vec2,b: Vec2) => Math.hypot(a[0]-b[0],a[1]-b[1]);
const at = (n: Vec2, d: number, t: number): Vec2 => [n[0]*d-n[1]*t,n[1]*d+n[0]*t];
const MAX_VIEWS = 64, MAX_PLANES = 96, MAX_PATCHES = 14;
const CELL = .10, JOIN = .16;
const median = (v: number[]) => { v.sort((a,b)=>a-b); return v[v.length>>1]; };
const minmax = (s: Sample[], n: Vec2): Vec2 => {
  let lo=Infinity,hi=-Infinity;
  for(const {p} of s) { const t=S(p,n); lo=Math.min(lo,t); hi=Math.max(hi,t); }
  return [lo,hi];
};

/** Work with the organized cloud: reject depth discontinuities before measuring
 * normals. No height slice; ceiling, floor and all visible vertical patches get votes. */
function samples(v: DepthView) {
  const {width:w,height:h,pose:m,projection:q,depth}=v;
  const stride=Math.max(2,Math.floor(Math.max(w,h)/90));
  const cols=Math.floor((w-1)/stride)+1, rows=Math.floor((h-1)/stride)+1;
  const xyz=new Float32Array(cols*rows*3);
  for(let r=0;r<rows;r++) for(let c=0;c<cols;c++) {
    const z=depth[r*stride*w+c*stride], k=(r*cols+c)*3;
    if(!(z>.25 && z<4.5)) { xyz[k]=NaN; continue; }
    const x=z*((c*stride+.5)*2/w-1+q[8])/q[0], y=z*(1-(r*stride+.5)*2/h+q[9])/q[5];
    xyz[k]=m[12]+m[0]*x+m[4]*y-m[8]*z;
    xyz[k+1]=m[13]+m[1]*x+m[5]*y-m[9]*z;
    xyz[k+2]=m[14]+m[2]*x+m[6]*y-m[10]*z;
  }
  const vertical: Sample[]=[], level: Point[]=[];
  for(let r=1;r<rows-1;r++) for(let c=1;c<cols-1;c++) {
    const k=(r*cols+c)*3, k0=k-3,k1=k+3,k2=k-cols*3,k3=k+cols*3;
    const x=xyz[k],y=xyz[k+1],z=xyz[k+2];
    if(!Number.isFinite(x))continue;
    const ax=xyz[k1]-xyz[k0],ay=xyz[k1+1]-xyz[k0+1],az=xyz[k1+2]-xyz[k0+2];
    const bx=xyz[k3]-xyz[k2],by=xyz[k3+1]-xyz[k2+1],bz=xyz[k3+2]-xyz[k2+2];
    const a=Math.hypot(ax,ay,az), b=Math.hypot(bx,by,bz);
    if(!(a>.008&&b>.008&&a<.30&&b<.30))continue;
    // Do not use a differential across a foreground/background boundary.
    let continuous=true;
    for(const j of [k0,k1,k2,k3]) if(Math.hypot(xyz[j]-x,xyz[j+1]-y,xyz[j+2]-z)>.19)continuous=false;
    if(!continuous)continue;
    const nx=ay*bz-az*by,ny=az*bx-ax*bz,nz=ax*by-ay*bx,l=Math.hypot(nx,ny,nz);
    if(!(l>a*b*.4))continue;
    if(Math.abs(ny)/l>.9) { level.push([x,y,z]);continue; }
    const hNorm=Math.hypot(nx,nz);
    if(Math.abs(ny)/l>.45||hNorm<1e-6)continue;
    const dx=m[12]-x,dz=m[14]-z,dy=m[13]-y;
    const facing=nx*dx+nz*dz, sign=facing>=0?1:-1;
    const incidence=Math.abs(facing)/hNorm/Math.hypot(dx,dy,dz);
    if(incidence<.18)continue;
    vertical.push({p:[x,y,z],n:[sign*nx/hNorm,sign*nz/hNorm],w:Math.max(.08,incidence*incidence)});
  }
  return {vertical,level};
}

/** Equal spatial cells, not pixel density or number of almost identical frames,
 * determine the fit. Weighted 2D total least squares preserves arbitrary angles. */
function reduce(points: Sample[], n: Vec2): Sample[] {
  const u=tangent(n), cells=new Map<string,{x:number;y:number;z:number;w:number;count:number}>();
  for(const p of points) {
    const k=Math.floor(S(p.p,u)/CELL)+':'+Math.floor(p.p[1]/CELL);
    const s=cells.get(k)??{x:0,y:0,z:0,w:0,count:0};
    s.x+=p.p[0]*p.w;s.y+=p.p[1]*p.w;s.z+=p.p[2]*p.w;s.w+=p.w;s.count++;
    cells.set(k,s);
  }
  return Array.from(cells.values(),s=>({p:[s.x/s.w,s.y/s.w,s.z/s.w],n,w:s.w/s.count}));
}
function fit(points: Sample[], previous: Vec2) {
  let sw=0,x=0,z=0;
  for(const s of points){sw+=s.w;x+=s.p[0]*s.w;z+=s.p[2]*s.w;}
  x/=sw;z/=sw;
  let xx=0,xz=0,zz=0;
  for(const s of points){const a=s.p[0]-x,b=s.p[2]-z;xx+=s.w*a*a;xz+=s.w*a*b;zz+=s.w*b*b;}
  const angle=Math.atan2(2*xz,xx-zz)/2;
  let n:Vec2=[-Math.sin(angle),Math.cos(angle)];
  if(DOT(n,previous)<0)n=[-n[0],-n[1]];
  const d=x*n[0]+z*n[1];
  let err=0;for(const s of points)err+=(S(s.p,n)-d)**2*s.w;
  return {n,d,rms:Math.sqrt(err/sw)};
}

/** Find several surfaces in each view, including unselected side walls. */
function patches(input: Sample[], view: number): Patch[] {
  let points=input;const result:Patch[]=[];
  let seed=48129+view;
  const random=(n:number)=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n;};
  for(let round=0;round<6&&points.length>=30;round++){
    let score=0, best:Vec2=[0,1], d=0;
    for(let k=0;k<110;k++){
      const a=points[random(points.length)], b=points[random(points.length)];
      let n=a.n;
      if(k%3!==0){
        const dx=b.p[0]-a.p[0],dz=b.p[2]-a.p[2],l=Math.hypot(dx,dz);
        if(l<.35)continue;
        n=[-dz/l,dx/l];if(DOT(n,a.n)<0)n=[-n[0],-n[1]];
        if(DOT(n,a.n)<.75||DOT(n,b.n)<.75)continue;
      }
      const off=S(a.p,n);
      let count=0;
      for(const p of points)if(Math.abs(S(p.p,n)-off)<.045&&DOT(n,p.n)>.72)count+=p.w;
      if(count>score){score=count;best=n;d=off;}
    }
    if(score<12)break;
    const inliers=points.filter(p=>Math.abs(S(p.p,best)-d)<.045&&DOT(best,p.n)>.72);
    points=points.filter(p=>!(Math.abs(S(p.p,best)-d)<.06&&DOT(best,p.n)>.72));
    if(inliers.length<24)continue;
    const f=fit(reduce(inliers,best),best);
    const clean=inliers.filter(p=>Math.abs(S(p.p,f.n)-f.d)<.05);
    const cells=reduce(clean,f.n);
    const [l,h]=minmax(cells,tangent(f.n)), ys=cells.map(s=>s.p[1]);
    if(cells.length<10||h-l<.4||Math.max(...ys)-Math.min(...ys)<.16||f.rms>.045)continue;
    result.push({n:f.n,d:f.d,points:cells,view});
  }
  return result;
}

export class RoomMap {
  private planes: Plane[]=[];
  private horizontal: Horizontal[]=[];
  private frames: View[]=[];
  private cornerFrames:CornerFrame[]=[];
  private nextId=1;
  private count=0;
  private scene:SceneSurface[]=[];
  private meshCount=0;
  private latest: RoomSnapshot={frames:0,walls:[],horizontal:[],scene:[],meshCount:0};
  get snapshot(){return this.latest;}
  cornerAt(aim:Point):MeasuredCorner|null{return measureCorner(this.cornerFrames,aim);}
  setScene(scene: SceneSurface[], meshCount:number){this.scene=scene;this.meshCount=meshCount;this.latest={...this.latest,scene,meshCount};}
  /** Keyframes must add coverage/parallax. Repeated stationary views do not
   * inflate confidence. A rotated view may add surfaces, but is correlated. */
  add(image: DepthView, atMs:number, force=false): RoomSnapshot {
    const m=image.pose;
    if(!force&&this.frames.some(({image:q})=>{
      const p=q.pose;
      return Math.hypot(p[12]-m[12],p[13]-m[13],p[14]-m[14])<.085
        && p[8]*m[8]+p[9]*m[9]+p[10]*m[10]>.988;
    }))return this.latest;
    const view=++this.count;
    this.frames.push({image,at:atMs});
    if(this.frames.length>MAX_VIEWS)this.frames.shift();
    const s=samples(image);
    this.cornerFrames.push(cornerFrame(view,s.vertical,s.level,m[13]));
    if(this.cornerFrames.length>MAX_VIEWS)this.cornerFrames.shift();
    for(const p of patches(s.vertical,view))this.merge(p);
    this.addHorizontal(s.level,m[13],view);
    this.latest=this.solve();
    return this.latest;
  }
  private merge(p:Patch) {
    const u=tangent(p.n), [a,b]=minmax(p.points,u);
    let best:Plane|undefined, error=Infinity;
    for(const q of this.planes){
      if(DOT(q.n,p.n)<.978)continue;
      const [lo,hi]=minmax(q.points,u);
      if(Math.max(lo,a)-Math.min(hi,b)>.35)continue;
      const gap=median(p.points.map(s=>Math.abs(S(s.p,q.n)-q.d)));
      if(gap<.07&&gap<error){best=q;error=gap;}
    }
    if(!best){
      if(this.planes.length>=MAX_PLANES)return;
      this.planes.push({id:this.nextId++,aliases:[],n:p.n,d:p.d,patches:[p],points:p.points,rms:fit(p.points,p.n).rms});
      return;
    }
    best.patches.push(p);
    if(best.patches.length>MAX_PATCHES)best.patches.shift();
    // Keep earlier spatial coverage even after a new viewpoint challenges a face.
    const all=best.patches.flatMap(q=>q.points);
    const measured=all.filter(s=>Math.abs(S(s.p,best!.n)-best!.d)<.085);
    if(measured.length<10)return;
    const cells=reduce(measured,best.n),f=fit(cells,best.n);
    if(DOT(f.n,best.n)<.985||f.rms>.055)return;
    const coverage=best.points.filter(s=>Math.abs(S(s.p,f.n)-f.d)<.045);
    best.points=reduce([...coverage,...measured],f.n);
    best.n=f.n;best.d=f.d;best.rms=f.rms;
    // A later view can connect two pieces of the same physical face. Merge
    // only overlapping, mutually coplanar support and preserve both IDs so
    // selecting the earlier piece doesn't silently switch surfaces.
    for(const q of [...this.planes]){
      if(q===best||DOT(q.n,best.n)<.994)continue;
      const u=tangent(best.n),[l,h]=minmax(best.points,u),[ql,qh]=minmax(q.points,u);
      if(Math.min(h,qh)-Math.max(l,ql)<.18)continue;
      if(median(q.points.map(s=>Math.abs(S(s.p,best!.n)-best!.d)))>.042 ||
        median(best.points.map(s=>Math.abs(S(s.p,q.n)-q.d)))>.042)continue;
      const cells=reduce([...best.points,...q.points],best.n),merged=fit(cells,best.n);
      if(merged.rms>.041)continue;
      best.points=cells;best.n=merged.n;best.d=merged.d;best.rms=merged.rms;
      best.aliases.push(q.id,...q.aliases);
      best.patches=[...best.patches,...q.patches].sort((a,b)=>a.view-b.view).slice(-MAX_PATCHES);
      this.planes=this.planes.filter(v=>v!==q);
    }
  }
  private addHorizontal(points:Point[],eye:number,view:number){
    const levels=new Map<number,Point[]>();
    for(const p of points){if(Math.abs(p[1]-eye)<.18)continue;const k=Math.round(p[1]/.035);const s=levels.get(k)??[];s.push(p);levels.set(k,s);}
    for(const [,pts] of [...levels].sort((a,b)=>b[1].length-a[1].length).slice(0,8)){
      if(pts.length<40)continue;
      const y=median(pts.map(p=>p[1])), ceiling=y>eye;
      let q=this.horizontal.find(q=>q.ceiling===ceiling&&Math.abs(q.y-y)<.065);
      if(!q){if(this.horizontal.length>=18)continue;this.horizontal.push(q={y,ceiling,points:[],views:new Set()});}
      const cells=new Map<string,Point>();
      for(const p of [...q.points,...pts]){
        if(Math.abs(p[1]-q.y)>.065)continue;
        const key=Math.floor(p[0]/.12)+':'+Math.floor(p[2]/.12);
        const old=cells.get(key);
        // Average the overlapping patches, not every pixel in a nearby ceiling.
        cells.set(key,old?[(old[0]+p[0])/2,(old[1]+p[1])/2,(old[2]+p[2])/2]:p);
      }
      q.points=Array.from(cells.values());
      q.y=median(q.points.map(p=>p[1]));q.views.add(view);
    }
  }
  private runs():Run[] {
    const result:Run[]=[];
    for(const plane of this.planes){
      const u=tangent(plane.n), sorted=plane.points.map(s=>({t:S(s.p,u),y:s.p[1]})).sort((a,b)=>a.t-b.t);
      let lo=0;
      for(let i=1;i<=sorted.length;i++){
        if(i<sorted.length&&sorted[i].t-sorted[i-1].t<.28)continue;
        const group=sorted.slice(lo,i);lo=i;
        if(group.length<6||group.at(-1)!.t-group[0].t<.40)continue;
        const heights=group.map(g=>g.y).sort((a,b)=>a-b);
        const low=heights[Math.floor(heights.length*.02)],high=heights[Math.floor(heights.length*.98)];
        if(high-low<.16)continue;
        result.push({plane,lo:group[0].t,hi:group.at(-1)!.t,low,high});
      }
    }
    return result;
  }
  /** Reproject into original, calibrated views. A nearer observation is an
   * occlusion, not evidence that the wall terminates. Only farther returns
   * give positive evidence of free space. */
  private free(p:Point): number {
    let count=0;
    for(const {image:v} of this.frames){
      const m=v.pose,q=v.projection,x=p[0]-m[12],y=p[1]-m[13],z=p[2]-m[14];
      const a=m[0]*x+m[1]*y+m[2]*z,b=m[4]*x+m[5]*y+m[6]*z,d=-(m[8]*x+m[9]*y+m[10]*z);
      if(d<.3||d>4.5)continue;
      const c=Math.floor((1-q[8]+q[0]*a/d)*v.width/2), r=Math.floor((1+q[9]-q[5]*b/d)*v.height/2);
      if(c<2||r<2||c>=v.width-2||r>=v.height-2)continue;
      const tol=.075+d*.012;
      let far=0;
      for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++)if(v.depth[(r+dy)*v.width+c+dx]>d+tol)far++;
      if(far>=7)count++;
    }
    return count;
  }
  private height(r:Run, ceiling:boolean):Height {
    const {n,d}=r.plane,u=tangent(n);
    const candidates=this.horizontal.filter(h=>h.ceiling===ceiling&&h.points.length>=12);
    let match:Horizontal|undefined, score=0;
    const edge=ceiling?r.high:r.low;
    for(const h of candidates){
      // Only a horizontal surface reaching this particular face counts.
      if(Math.abs(h.y-edge)>(ceiling?.32:.48)||!ceiling&&h.y>.25&&h.points.length<56)continue;
      const supported=new Set<number>();
      for(const p of h.points){
        const t=S(p,u),gap=S(p,n)-d;
        if(t>=r.lo-.10&&t<=r.hi+.10&&gap>-.055&&gap<.24)supported.add(Math.floor(t/.15));
      }
      const coverage=supported.size;
      if(coverage>=3&&coverage>score){match=h;score=coverage;}
    }
    return match?{y:match.y,measured:true}:{y:ceiling?r.high:Math.min(r.low,0),measured:false};
  }
  private solve():RoomSnapshot {
    const runs=this.runs(),walls:Wall[]=[];
    const heights=runs.map(r=>({bottom:this.height(r,false),top:this.height(r,true)}));
    const sceneMatch=runs.map(r=>this.scene.some(s=>s.label.includes('wall')&&s.points.length>=3&&
      s.points.every(v=>Math.abs(S(v,r.plane.n)-r.plane.d)<.10)&&
      Math.max(...s.points.map(v=>S(v,tangent(r.plane.n))))>=r.lo+.12&&
      Math.min(...s.points.map(v=>S(v,tangent(r.plane.n))))<=r.hi-.12));
    const contradicted=runs.map((r,i)=>{
      let holes=0,upper=0;
      const {n,d}=r.plane,top=heights[i].top;
      // Test across the wall span, not simply the strongest point. One door
      // shouldn't invalidate the wall; repeated rays through the upper band
      // are a much stronger contradiction of a full-height surface.
      for(let k=1;k<=5;k++){
        const pos=at(n,d,r.lo+(r.hi-r.lo)*k/6);
        if(this.free([pos[0],(r.low+r.high)/2,pos[1]])>=2)holes++;
        if(top.measured&&this.free([pos[0],top.y-.16,pos[1]])>=2)upper++;
      }
      return holes>=4||upper>=3;
    });
    // Verify contact at the upper architectural band when the ceiling is
    // visible. Furniture intersecting the wall lower down cannot certify it.
    const support=(r:Run,t:number,y:number)=>r.plane.points.filter(s=>
      Math.abs(S(s.p,tangent(r.plane.n))-t)<.27&&Math.abs(s.p[1]-y)<.24).length>=2;
    for(const [index,r] of runs.entries()){
      const {plane:p}=r;
      const base:[number,number]=[r.lo,r.hi];
      const {bottom,top}=heights[index];
      const middle=(r.low+r.high)/2;
      const ends=base.map((end,i)=>{
        let value=end,best=Infinity,kind:Boundary='observed',neighbor:number|undefined;
        for(const [j,k] of runs.entries()){
          const q=k.plane, det=p.n[0]*q.n[1]-p.n[1]*q.n[0];
          if(q===p||contradicted[j]||Math.abs(det)<.23||Math.min(k.high,r.high)-Math.max(k.low,r.low)<.06)continue;
          const x=(p.d*q.n[1]-q.d*p.n[1])/det,z=(p.n[0]*q.d-q.n[0]*p.d)/det;
          const t=-p.n[1]*x+p.n[0]*z, v=-q.n[1]*x+q.n[0]*z;
          const error=Math.abs(t-end),other=Math.max(k.lo-v,v-k.hi,0);
          // The saved scene can corroborate a geometrically valid return.
          // Never use it to move either measured plane or bridge a gap.
          const cost=error+other+(sceneMatch[j]?0:.025);
          if(error>JOIN||other>JOIN||cost>=best||Math.abs(t-base[1-i])<.35)continue;
          const h=top.measured ? top.y-.18 : Math.min(r.high,k.high)-.10;
          if(!support(r,t,h)||!support(k,v,h))continue;
          const mid=at(p.n,p.d,(t+end)/2);
          if(error>.08&&this.free([mid[0],middle,mid[1]])>=2)continue;
          value=t;best=cost;kind='intersection';neighbor=q.id;
        }
        if(kind==='observed'){
          const p2=at(p.n,p.d,end+(i?1:-1)*.13);
          const high=top.measured?top.y-.18:r.low+.75*(r.high-r.low);
          if(support(r,end,high)&&this.free([p2[0],middle,p2[1]])>=2 &&
             this.free([p2[0],high,p2[1]])>=2)kind='open edge';
        }
        return {kind,at:value,neighbor};
      }) as [Edge,Edge];
      const a=at(p.n,p.d,ends[0].at),b=at(p.n,p.d,ends[1].at);
      const conflict=contradicted[index],scene=sceneMatch[index];
      const views=new Set(p.patches.map(q=>q.view)).size;
      walls.push({id:p.id+':'+Math.round(r.lo/.25),plane:p.id,aliases:p.aliases,n:p.n,d:p.d,a,b,bottom,top,ends,views,rms:p.rms,scene,conflict,
        ready:views>=2&&p.rms<.04&&!conflict&&(top.measured||bottom.measured&&r.high-r.low>1.4)&&ends.every(e=>e.kind!=='observed')&&dist(a,b)>.45});
    }
    return {frames:this.count,walls,horizontal:this.horizontal.map(h=>({y:h.y,ceiling:h.ceiling,views:h.views.size,points:h.points})),scene:this.scene,meshCount:this.meshCount};
  }
}

/** The current ray hit selects a measured planar surface. Never raycast a
 * guessed wall instead of the visible depth. */
export function pickWall(walls:Wall[],point:Point): Wall|null{
  let best:Wall|null=null, error=Infinity;
  for(const w of walls){
    if(w.conflict)continue;
    const t=-point[0]*w.n[1]+point[2]*w.n[0],d=Math.abs(S(point,w.n)-w.d);
    if(d>=.065||t<w.ends[0].at-.10||t>w.ends[1].at+.10||
      point[1]<w.bottom.y-.13||point[1]>w.top.y+.13)continue;
    // All candidates still have to contain the actual depth hit.
    // Small depth-noise differences shouldn't beat a better-observed face.
    const score=d+w.rms*.35+.018/(1+w.views)+(w.top.measured?0:.02);
    if(score<error){best=w;error=score;}
  }
  return best;
}

/** Preserve the originally selected face. A better hypothesis is not allowed
 * to silently switch the selection to another surface. */
export function selectedWall(walls:Wall[], plane:number,seed:Point):Wall|null{
  return pickWall(walls.filter(w=>w.plane===plane||w.aliases.includes(plane)),seed);
}
