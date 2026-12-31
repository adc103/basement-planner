/** Bounded, anchored measurements. The room stores observations, not an
 * estimated room polygon: only a verified local corner can define a wall. */
import type { DepthView } from '../depth-decode.js';
import { cornerFrame, measureCorner, type CornerFrame, type CornerFitTrace, type MeasuredCorner } from './local-corner.js';

export type Point = [number, number, number];
type Vec2 = [number, number];
type Sample = { p: Point; n: Vec2; w: number };
export type Boundary = 'intersection' | 'open edge' | 'observed' | 'confirmed';
export interface Edge { kind: Boundary; at: number; neighbor?: number }
export interface Height { y: number; measured: boolean }
export interface Wall {
  id: string; plane: number; aliases:number[]; n: Vec2; d: number;
  a: Vec2; b: Vec2; bottom: Height; top: Height;
  /** Heights of the actual measured upper junctions, in a/b order. */
  topEnds?: Vec2;
  ends: [Edge, Edge]; views: number; rms: number; ready: boolean;
  scene: boolean; conflict: boolean;
}
export interface SceneSurface { label: string; points: Point[] }
export interface RoomSnapshot {
  frames: number;
  observed: Vec2[];
  horizontal: { y: number; ceiling: boolean; views: number; points: Point[] }[];
  scene: SceneSurface[]; meshCount: number;
}
type Horizontal = { y: number; ceiling: boolean; points: Point[]; views: Set<number> };
const MAX_VIEWS = 64;
const median = (v: number[]) => { v.sort((a,b)=>a-b); return v[v.length>>1]; };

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

export class RoomMap {
  private horizontal: Horizontal[]=[];
  private poses: ArrayLike<number>[]=[];
  private cornerFrames:CornerFrame[]=[];
  private count=0;
  private scene:SceneSurface[]=[];
  private meshCount=0;
  private latest: RoomSnapshot={frames:0,observed:[],horizontal:[],scene:[],meshCount:0};
  get snapshot(){return this.latest;}
  cornerAt(aim:Point,trace?:CornerFitTrace):MeasuredCorner|null{return measureCorner(this.cornerFrames,aim,trace);}
  setScene(scene: SceneSurface[], meshCount:number){
    this.scene=scene;this.meshCount=meshCount;this.latest={...this.latest,scene,meshCount};
  }

  /** Repeated stationary views do not inflate confidence. Keep only the
   * calibrated poses and packed surface observations, not full depth images. */
  add(image: DepthView, _atMs:number, force=false): RoomSnapshot {
    const m=image.pose;
    if(!force&&this.poses.some(p=>Math.hypot(p[12]-m[12],p[13]-m[13],p[14]-m[14])<.085
        && p[8]*m[8]+p[9]*m[9]+p[10]*m[10]>.988))return this.latest;
    const view=++this.count;
    this.poses.push(m);
    const s=samples(image);
    this.cornerFrames.push(cornerFrame(view,s.vertical,s.level,m[13]));
    if(this.poses.length>MAX_VIEWS){this.poses.shift();this.cornerFrames.shift();}
    this.addHorizontal(s.level,m[13],view);
    // Diagnostic overview: show actual sampled locations, never inferred
    // boundaries. No global plane-fitting or wall hypotheses in this path.
    const observed=new Map<string,Vec2>();
    for(const frame of this.cornerFrames)for(let i=0;i<frame.walls.length;i+=6){
      const x=frame.walls[i],z=frame.walls[i+2],key=Math.floor(x/.10)+':'+Math.floor(z/.10);
      if(!observed.has(key))observed.set(key,[x,z]);
    }
    this.latest={frames:this.count,observed:[...observed.values()],
      horizontal:this.horizontal.map(h=>({y:h.y,ceiling:h.ceiling,views:h.views.size,points:h.points})),
      scene:this.scene,meshCount:this.meshCount};
    return this.latest;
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
}
