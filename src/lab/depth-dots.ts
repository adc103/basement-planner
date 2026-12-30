import {
  BufferAttribute, BufferGeometry, Color, DynamicDrawUsage, Points, PointsMaterial, type Scene,
} from '@iwsdk/core';
import { ROOM_COLOR } from '../ui/room-colors.js';
import type { DepthView } from './depth-decode.js';
import type { LockedLine } from './line-room.js';
import { difference, Inspection, unproject, wallGap } from './depth-inspection.js';

const blue = new Color(ROOM_COLOR.pick), green = new Color(ROOM_COLOR.aligned);
const amber = new Color(ROOM_COLOR.warn), red = new Color(ROOM_COLOR.remove);

class Dots {
  readonly mesh: Points;
  readonly xyz: Float32Array;
  private readonly position: BufferAttribute;
  private readonly colors?: BufferAttribute;
  constructor(scene: Scene, size: number, frozen: boolean) {
    const geometry = new BufferGeometry();
    geometry.setDrawRange(0,0);
    this.xyz = new Float32Array(size*size*3);
    this.position = new BufferAttribute(this.xyz,3).setUsage(DynamicDrawUsage);
    geometry.setAttribute('position',this.position);
    if (!frozen) {
      this.colors = new BufferAttribute(new Uint8Array(this.xyz.length),3,true).setUsage(DynamicDrawUsage);
      geometry.setAttribute('color',this.colors);
    }
    const material = new PointsMaterial({
      color: frozen ? ROOM_COLOR.held : 0xffffff, vertexColors: !frozen,
      size: frozen ? 3.5 : 2.5, sizeAttenuation: false, transparent: true, opacity: frozen ? .74 : .92,
      depthWrite: false, depthTest: false, toneMapped: false,
    });
    this.mesh = new Points(geometry,material);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.renderOrder = frozen ? 5 : 6;
    scene.add(this.mesh);
  }

  write(v: DepthView, ref: DepthView | null, wall: LockedLine | null) {
    const count = unproject(v,this.xyz);
    this.mesh.geometry.setDrawRange(0,count);
    this.position.needsUpdate = true;
    if (!this.colors) return;
    const xyz = this.xyz;
    for (let i=0; i<count; i++) {
      const k=i*3;
      const gap = ref ? difference(ref,xyz[k],xyz[k+1],xyz[k+2]) :
        wall ? wallGap(wall,xyz[k],xyz[k+2]) : NaN;
      const c = gap <= .02 ? green : gap <= .05 ? amber : gap > .05 ? red : blue;
      this.colors.setXYZ(i,c.r,c.g,c.b);
    }
    this.colors.needsUpdate = true;
  }

  dispose() {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    (this.mesh.material as PointsMaterial).dispose();
  }
}

/** The clouds are room children, never children of the head or controller. */
export class DepthDots {
  readonly live: Dots;
  readonly saved: Dots;
  private previous: DepthView | null = null;
  constructor(scene: Scene, size: number) {
    this.live = new Dots(scene,size,false);
    this.saved = new Dots(scene,size,true);
  }
  refresh(state: Inspection, view: DepthView | null, wall: LockedLine | null) {
    const ref = state.reference;
    if (ref && ref !== this.previous) this.saved.write(ref,null,null);
    this.previous = ref;
    if (view && state.display !== 'walls' && state.mode !== 'frozen')
      this.live.write(view,ref,state.display === 'both' ? wall : null);
  }
  show(state: Inspection, tracked: boolean, fresh: boolean) {
    const on = tracked && state.display !== 'walls';
    this.live.mesh.visible = on && fresh && state.mode !== 'frozen';
    this.saved.mesh.visible = on && !!state.reference;
  }
  dispose() { this.live.dispose(); this.saved.dispose(); }
}
