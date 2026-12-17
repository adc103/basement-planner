import { BufferAttribute, BufferGeometry, Mesh, MeshStandardMaterial } from '@iwsdk/core';
import type { Plan } from '../core/plan.js';
import { TriangleSweep } from '../core/architecture-motion.js';
import { INCH_M } from '../core/units.js';
import { RENDER_ORDER } from './surface-style.js';

export const revealSweep = { plan: null as Plan | null, id: '', progress: 1 };

export class CapSweep {
  private readonly clipper = new TriangleSweep();
  private readonly positions = new Float32Array(256 * 6 * 3);
  readonly geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(this.positions, 3));

  slice(caps: BufferGeometry, height: number) {
    const src = caps.getAttribute('position');
    if (src.count > 256 * 3) return caps;
    let count = 0;
    for (let i = 0; i < src.count; i += 3)
      count = this.clipper.clip(src.array, null, i, 0, 0, height, this.positions, null, count);
    this.geometry.setDrawRange(0, count);
    this.geometry.getAttribute('position').needsUpdate = true;
    return this.geometry;
  }
}

type Floor = Mesh<BufferGeometry, MeshStandardMaterial[]>;

// Only live for the duration of a finish change. The outgoing mesh owns
// its old geometry, while the material caches retain ownership of the maps.
export class FloorSweep {
  private readonly clipper = new TriangleSweep();
  private readonly overlay: Floor;
  private readonly geometry = new BufferGeometry();
  private readonly positions: Float32Array;
  private readonly colors: Float32Array;
  private readonly uv: Float32Array;
  private readonly source: BufferGeometry;
  private readonly x: number;
  private readonly z: number;
  private radius = 0;

  constructor(private floor: Floor, private old: BufferGeometry, previous: MeshStandardMaterial[],
    private retreat: boolean, x?: number, z?: number) {
    const source = this.source = retreat ? old : floor.geometry;
    const p = source.getAttribute('position');
    const capacity = p.count * 9;
    this.positions = new Float32Array(capacity*3);
    this.colors = new Float32Array(capacity*3);
    this.uv = new Float32Array(capacity*2);
    const normals = new Float32Array(capacity*3);
    for (let i=1; i<normals.length; i+=3) normals[i]=1;
    this.geometry.setAttribute('position', new BufferAttribute(this.positions,3));
    this.geometry.setAttribute('color', new BufferAttribute(this.colors,3));
    this.geometry.setAttribute('uv', new BufferAttribute(this.uv,2));
    this.geometry.setAttribute('normal', new BufferAttribute(normals,3));
    for (const group of source.groups) this.geometry.addGroup(0,0,group.materialIndex);
    source.computeBoundingBox();
    const box = source.boundingBox!;
    this.x = x === undefined ? (box.min.x+box.max.x)/2 : x*INCH_M;
    this.z = z === undefined ? (box.min.z+box.max.z)/2 : z*INCH_M;
    for (let i=0; i<p.count; i++)
      this.radius=Math.max(this.radius, Math.hypot(p.getX(i)-this.x,p.getZ(i)-this.z));
    this.overlay = new Mesh(retreat ? this.geometry : old, previous);
    this.overlay.frustumCulled = false;
    this.overlay.renderOrder = RENDER_ORDER.floor + (retreat ? 0.1 : -0.1);
    this.overlay.position.y = retreat ? 0.001 : -0.001;
    floor.parent?.add(this.overlay);
    if (!retreat) floor.geometry = this.geometry;
    this.geometry.boundingBox = box.clone();
    source.computeBoundingSphere();
    this.geometry.boundingSphere = source.boundingSphere!.clone();
  }

  tick(t: number) {
    const p=this.source.getAttribute('position'), uv=this.source.getAttribute('uv');
    const colors=this.source.getAttribute('color');
    const limit=this.radius*(this.retreat ? 1-t : t);
    let count=0;
    for (let j=0; j<this.source.groups.length; j++) {
      const from=this.source.groups[j], to=this.geometry.groups[j];
      to.start=count;
      for (let i=from.start; i<from.start+from.count; i+=3) {
        const start=count;
        count=this.clipper.clip(p.array,uv.array,i,this.x,this.z,limit,this.positions,this.uv,count);
        for (let k=start; k<count; k++) {
          this.colors[k*3]=colors.getX(i);
          this.colors[k*3+1]=colors.getY(i);
          this.colors[k*3+2]=colors.getZ(i);
        }
      }
      to.count=count-to.start;
    }
    this.geometry.setDrawRange(0,count);
    this.geometry.getAttribute('position').needsUpdate=true;
    this.geometry.getAttribute('color').needsUpdate=true;
    this.geometry.getAttribute('uv').needsUpdate=true;
  }

  dispose() {
    if (!this.retreat) this.floor.geometry=this.source;
    this.overlay.removeFromParent();
    this.old.dispose();
    this.geometry.dispose();
  }
}
