import { BoxGeometry, EdgesGeometry, LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial } from '@iwsdk/core';
import type { PlanTransform } from '../core/alignment.js';
import type { FloorPlacement } from '../core/placement.js';
import { formatLength, INCH_M } from '../core/units.js';
import { RENDER_ORDER } from '../plan/surface-style.js';
import type { DimensionHUD } from './dimension-hud.js';
import { SELECTION_COLOR } from './selection-visuals.js';

/** A reusable, non-interactive envelope, including the object's height. */
export class FloorPreview {
  readonly mesh = new Mesh(new BoxGeometry(1, 1, 1),
    new MeshBasicMaterial({ transparent: true, opacity: .16, depthWrite: false }));
  private readonly outline = new LineSegments(new EdgesGeometry(this.mesh.geometry),
    new LineBasicMaterial({ transparent: true, opacity: .95, depthWrite: false }));
  private readonly label = this.mesh.position.clone();
  private dimensions = '';
  private last?: FloorPlacement;

  constructor() {
    this.mesh.name = 'FloorPlacementPreview';
    this.mesh.visible = false;
    this.mesh.renderOrder = RENDER_ORDER.doorPreview;
    this.outline.renderOrder = RENDER_ORDER.selection;
    this.mesh.add(this.outline);
  }

  show(p: FloorPlacement, t: PlanTransform, hud: DimensionHUD): void {
    const { pose, size } = p;
    if (p !== this.last) {
      this.last = p;
      this.dimensions = [size.width, size.depth, size.height].map(n => formatLength(n)).join(' x ');
      this.mesh.scale.set(size.width * INCH_M, size.height * INCH_M, size.depth * INCH_M);
    }
    const c = Math.cos(t.theta), s = Math.sin(t.theta);
    this.mesh.position.set((c * pose.x - s * pose.y) * INCH_M + t.tx, size.height * INCH_M / 2,
      (s * pose.x + c * pose.y) * INCH_M + t.tz);
    this.mesh.rotation.y = -t.theta - pose.yaw;
    const color = p.warning ? 0xff994e : p.snapped ? SELECTION_COLOR.snapped : SELECTION_COLOR.selected;
    this.mesh.material.color.setHex(color);
    this.outline.material.color.setHex(color);
    this.mesh.visible = true;
    this.label.copy(this.mesh.position);
    this.label.y = (size.height + 6) * INCH_M;
    hud.show(0, p.warning || (p.snapped ? 'Flush against wall' : this.dimensions), this.label);
    hud.clearFrom(1);
  }

  hide(hud: DimensionHUD): void {
    if (this.mesh.visible) hud.clearFrom(0);
    this.mesh.visible = false;
    this.last = undefined;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.outline.geometry.dispose();
    this.outline.material.dispose();
  }
}
