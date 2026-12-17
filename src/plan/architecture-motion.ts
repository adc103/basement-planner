import {
  BufferAttribute, BufferGeometry, LineBasicMaterial, LineSegments, Mesh,
  MeshStandardMaterial, type Entity, DoubleSide,
} from '@iwsdk/core';
import { architecturalEdit, type ArchitecturalEdit } from '../core/architecture-motion.js';
import { MotionBudget } from '../core/contact-motion.js';
import type { Plan } from '../core/plan.js';
import { INCH_M } from '../core/units.js';
import { wallEnds } from '../core/ops.js';
import { planSpace, roomState } from '../app/plan-space.js';
import { displayedWallHeight, RENDER_ORDER, resolveDisplayStyle } from './surface-style.js';
import { FloorSweep, revealSweep } from './surface-sweep.js';

type Surface = Mesh<BufferGeometry, MeshStandardMaterial>;
type Floor = Mesh<BufferGeometry, MeshStandardMaterial[]>;
type Layer = {mesh: Mesh; edges: LineSegments};

function span(geometry: BufferGeometry, id: string): [number,number] | undefined {
  return geometry.userData.wallRanges?.get(id);
}

function custom(walls: Entity[], id: string) {
  for (const entity of walls) {
    const m=entity.object3D;
    if (m instanceof Mesh && (m.name==='PaintedWall:'+id || m.name==='CustomWallMaterial:'+id)) return m as Surface;
  }
}

class Lift {
  private readonly attribute: BufferAttribute;
  private readonly original: Float32Array;
  constructor(geometry: BufferGeometry, private start: number, end: number) {
    this.attribute=geometry.getAttribute('position') as BufferAttribute;
    this.original=new Float32Array(this.attribute.array.slice(start,end));
    if (!geometry.boundingSphere) geometry.computeBoundingSphere();
  }
  set(t: number) {
    for (let j=1; j<this.original.length; j+=3) this.attribute.array[this.start+j]=this.original[j]*t;
    this.attribute.needsUpdate=true;
  }
}

// One short effect at a time. Restore any borrowed geometry BEFORE PlanView
// swaps cache entries, including on cancellation without a final tick.
export class ArchitectureMotion {
  private readonly enabled=typeof location==='undefined' || new URLSearchParams(location.search).get('archfx')!=='off';
  private readonly budget=new MotionBudget();
  private previous?: Plan;
  private epoch=-1;
  private display='';
  private real=false;
  private planned=false;
  private floors=false;
  private xr=false;
  private current?: ArchitecturalEdit;
  private elapsed=0;
  private lifts: Lift[]=[];
  private floor?: FloorSweep;
  private trace?: LineSegments<BufferGeometry,LineBasicMaterial>;
  private path?: Float32Array;
  private distances?: Float32Array;
  private fade?: Surface;
  private fadeBase=1;
  private release?: () => void;
  private incoming?: Surface;

  reset() {
    this.previous=undefined;
    this.stop();
  }

  stop() {
    if (!this.current) return;
    for (let i=0; i<this.lifts.length; i++) this.lifts[i].set(1);
    this.lifts.length=0;
    if (this.incoming) this.incoming.material.opacity=1;
    this.incoming=undefined;
    this.release?.();
    this.release=undefined;
    this.fade=undefined;
    this.floor?.dispose();
    this.floor=undefined;
    if (this.trace) {
      this.trace.removeFromParent();
      this.trace.geometry.dispose();
      this.trace.material.dispose();
      this.trace=undefined;
      this.path=this.distances=undefined;
    }
    revealSweep.plan=null;
    revealSweep.progress=1;
    this.current=undefined;
  }

  begin(plan: Plan, dt: number, hz: number, eligible: boolean, display: string, xr: boolean,
    real: boolean, planned: boolean, floors: boolean) {
    if (!this.enabled) return;
    const old=this.previous;
    const allow=eligible && roomState.ready && (!xr || this.budget.step(dt,hz));
    const stable=this.epoch===roomState.alignmentEpoch && display===this.display && xr===this.xr &&
      real===this.real && planned===this.planned && floors===this.floors;
    if (old!==plan || !allow || !stable) this.stop();
    this.previous=allow ? plan : undefined;
    this.epoch=roomState.alignmentEpoch;
    this.display=display;
    this.xr=xr;
    this.real=real;
    this.planned=planned;
    this.floors=floors;
    if (!old || old===plan || !allow || !stable) return;
    const edit=architecturalEdit(old,plan);
    if (!edit) return;
    if (edit.kind==='floor') {
      if (!floors) return;
      if (old.materials!==plan.materials && Object.keys(old.materials).some(id =>
          old.materials[id]!==plan.materials[id])) return;
    } else if (edit.wall.kind==='existing' ? !real : !planned) {
      // A physical opening is still a valid portal with wall overlays off.
      if (edit.kind!=='trace' || edit.wall.kind!=='existing' || edit.reverse) return;
    }
    if ((edit.kind==='finish' || edit.kind==='remove') && old.materials!==plan.materials) {
      const id=old.walls.find(w=>w.id===edit.wall.id)?.materialId;
      if (id && old.materials[id]!==plan.materials[id]) return;
    }
    this.elapsed=0;
    this.current=edit;
    if (edit.kind==='trace') this.startTrace(plan,edit);
    return edit;
  }

  // Snapshot only the outgoing surface. Never change a shared cached material.
  outgoing(edit: ArchitecturalEdit, layer: Layer, walls: Entity[],
    mount: (mesh: Mesh) => () => void) {
    if (edit.kind!=='remove' && edit.kind!=='finish') return;
    const id=edit.wall.id, painted=custom(walls,id);
    let geometry: BufferGeometry, material: MeshStandardMaterial;
    if (painted) {
      geometry=painted.geometry.clone();
      material=(painted.userData.finishMaterial as MeshStandardMaterial).clone();
    } else {
      const g=layer.mesh.geometry, range=span(g,id);
      if (!range) return;
      const positions=g.getAttribute('position').array.slice(range[0],range[1]);
      geometry=new BufferGeometry().setAttribute('position',new BufferAttribute(positions,3));
      geometry.computeVertexNormals();
      material=new MeshStandardMaterial({color:0xe9e4da,roughness:0.9,side:DoubleSide});
      material.opacity=resolveDisplayStyle(this.display,this.xr).plannedOpacity;
    }
    this.fadeBase=material.opacity;
    material.transparent=true;
    material.depthWrite=false;
    material.polygonOffset=true;
    material.polygonOffsetFactor=-1;
    material.polygonOffsetUnits=-1;
    const mesh=this.fade=new Mesh(geometry,material);
    mesh.renderOrder=RENDER_ORDER.walls+0.1;
    const unmount=mount(mesh);
    this.release=()=>{ unmount(); geometry.dispose(); material.dispose(); };
  }

  bind(edit: ArchitecturalEdit, layer: Layer, walls: Entity[]) {
    if (edit.kind==='rise') {
      for (const obj of [layer.mesh,layer.edges]) {
        const range=span(obj.geometry,edit.wall.id);
        if (range) this.lifts.push(new Lift(obj.geometry,range[0],range[1]));
      }
      const mesh=custom(walls,edit.wall.id);
      if (mesh) this.lifts.push(new Lift(mesh.geometry,0,mesh.geometry.getAttribute('position').count*3));
    } else if (edit.kind==='finish' && !this.fade) this.incoming=custom(walls,edit.wall.id);
  }

  isolate(id: string) {
    return this.current?.kind==='finish' && this.current.wall.id===id && !this.fade;
  }

  changeFloor(floor: Floor, old: BufferGeometry, materials: MeshStandardMaterial[]) {
    const edit=this.current;
    if (edit?.kind==='floor') {
      const source=edit.retreat ? old : floor.geometry;
      const count=source.getAttribute('position')?.count ?? 0;
      if (count && count<=384 && source.groups.length<=8 && old.groups.length<=8 && floor.geometry.groups.length<=8) {
        this.floor=new FloorSweep(floor,old,materials,edit.retreat,edit.x,edit.z);
        return;
      }
    }
    old.dispose();
  }

  private startTrace(plan: Plan, edit: Extract<ArchitecturalEdit,{kind:'trace'}>) {
    const {wall,outline}=edit;
    const real=wall.kind==='existing';
    if (real && !edit.reverse) {
      revealSweep.plan=plan;
      revealSweep.id=edit.id;
      revealSweep.progress=0;
    }
    if ((real && !this.real) || outline.length>128) return;
    const {a,b}=wallEnds(plan,wall);
    const len=Math.hypot(b.x-a.x,b.y-a.y);
    if (!len) return;
    const dx=(b.x-a.x)/len, dz=(b.y-a.y)/len;
    const h=displayedWallHeight(resolveDisplayStyle(this.display,this.xr),wall.height,real);
    const path=this.path=new Float32Array(outline.length*12);
    const dist=this.distances=new Float32Array(outline.length+1);
    for (let i=0; i<outline.length; i++) {
      for (let j=0; j<2; j++) {
        const p=outline[(i+j)%outline.length], u=Math.max(0,Math.min(len,p.u));
        for (let side=0; side<2; side++) {
          const k=i*12+side*6+j*3, n=(side ? 1 : -1)*(wall.thickness/2+0.16);
          path[k]=(a.x+dx*u-dz*n)*INCH_M;
          path[k+1]=Math.max(0,Math.min(h,p.v))*INCH_M;
          path[k+2]=(a.y+dz*u+dx*n)*INCH_M;
        }
      }
      const k=i*12;
      dist[i+1]=dist[i]+Math.hypot(path[k]-path[k+3],path[k+1]-path[k+4],path[k+2]-path[k+5]);
    }
    const geo=new BufferGeometry().setAttribute('position',new BufferAttribute(path.slice(),3));
    const mat=new LineBasicMaterial({color: real ? 0x79f5ef : 0xffe1a4,transparent:true,depthWrite:false});
    const line=this.trace=new LineSegments(geo,mat);
    line.frustumCulled=false;
    line.renderOrder=RENDER_ORDER.wallGuide;
    planSpace.add(line);
  }

  tick(dt: number) {
    const edit=this.current;
    if (!edit) return;
    this.elapsed+=dt;
    const t=this.elapsed/(edit.kind==='floor' ? 0.38 : edit.kind==='trace' ? 0.36 : 0.24);
    if (t>=1) { this.stop(); return; }
    const ease=t*t*(3-2*t);
    for (let i=0;i<this.lifts.length;i++) this.lifts[i].set(1-(1-t)**3);
    if (this.fade) {
      this.fade.material.opacity=this.fadeBase*(1-ease);
      if (edit.kind==='remove') this.fade.scale.y=1-ease;
    }
    if (this.incoming) this.incoming.material.opacity=ease;
    this.floor?.tick(ease);
    if (edit.kind!=='trace') return;
    const fill=Math.max(0,(t-0.42)/0.58);
    revealSweep.progress=fill*fill*(3-2*fill);
    const line=this.trace, path=this.path, dist=this.distances;
    if (!line || !path || !dist) return;
    const attr=line.geometry.getAttribute('position');
    const length=dist[dist.length-1]*(edit.reverse ? 1-ease : Math.min(1,t/0.48));
    // Let the two highlighted edges settle onto their jamb faces after
    // the trace. Only move along the normal, never widen the opening.
    const settle=edit.reverse ? 0 : 0.16*(1-fill)**3;
    let i=0;
    for (; i<dist.length-1 && dist[i]<length; i++) {
      const f=Math.min(1,(length-dist[i])/(dist[i+1]-dist[i] || 1));
      for (let j=i*12; j<i*12+12; j+=6) {
        const across=j===i*12 ? 6 : -6;
        for (let k=j; k<j+3; k++) {
          const offset=settle*(path[k]-path[k+across]);
          attr.array[k]=path[k]+offset;
          attr.array[k+3]=path[k]+(path[k+3]-path[k])*f+offset;
        }
      }
    }
    attr.needsUpdate=true;
    line.geometry.setDrawRange(0,i*4);
    line.material.opacity=1-fill;
  }
}
