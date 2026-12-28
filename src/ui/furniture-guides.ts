import { ROOM_COLOR } from './room-colors.js';
import { EditRuler } from '../core/edit-ruler.js';
import { BufferGeometry, LineBasicMaterial, LineSegments } from '@iwsdk/core';
import type { WallMount } from '../core/wall-mount.js';
import type { FurnitureGuides } from '../core/furniture-guides.js';
import { INCH_M } from '../core/units.js';
import { planSpace } from '../app/plan-space.js';
import { RENDER_ORDER } from '../plan/surface-style.js';
import { reservePositions, setPositions } from './dynamic-geometry.js';

/** Shared floor guides for a preview or an active grab, in plan space. */
export class FurnitureGuideView {
  private readonly lines = new LineSegments(new BufferGeometry(), new LineBasicMaterial({
    color: ROOM_COLOR.aligned, transparent: true, opacity: .94, depthTest: false, depthWrite: false, toneMapped: false,
  }));
  private readonly positions: number[] = [];

  init(): void {
    this.lines.name = 'FurnitureAlignment';
    this.lines.pointerEvents = 'none';
    this.lines.renderOrder = RENDER_ORDER.snapGuides;
    this.lines.visible = false;
    reservePositions(this.lines, 32);
    planSpace.add(this.lines);
  }

  show(guides?: FurnitureGuides, wall?: WallMount): void {
    const points = wall?.guides.segments ?? guides?.segments;
    this.lines.visible = !!wall || !!points?.length;
    if (!this.lines.visible) return;
    this.lines.material.color.setHex(wall?.warning ? ROOM_COLOR.warn : ROOM_COLOR.aligned);
    this.positions.length = 0;
    if (wall) this.append(wall.outline, wall);
    if (points) this.append(points, wall);
    setPositions(this.lines, this.positions);
  }

  private append(points: number[], wall?: WallMount): void {
    for (let i = 0; i < points.length; i += 2) {
      const x = points[i], y = points[i + 1];
      if (wall) this.positions.push((wall.x + wall.dx * x) * INCH_M, y * INCH_M, (wall.y + wall.dy * x) * INCH_M);
      else this.positions.push(x * INCH_M, .025, y * INCH_M);
    }
  }

  dispose(): void {
    this.lines.removeFromParent();
    this.lines.geometry.dispose();
    this.lines.material.dispose();
  }
}

/** Keep live measurements distinct from mint alignment suggestions. */
export class EditRulerView extends EditRuler {
  private readonly lines = new LineSegments(new BufferGeometry(), new LineBasicMaterial({
    color: ROOM_COLOR.held, transparent: true, opacity: .92, depthTest: false, depthWrite: false, toneMapped: false,
  }));

  init(): void {
    this.lines.name = 'EditRuler';
    this.lines.pointerEvents = 'none';
    this.lines.renderOrder = RENDER_ORDER.snapGuides;
    this.lines.visible = false;
    reservePositions(this.lines, EditRuler.capacity);
    planSpace.add(this.lines);
  }

  show(active: boolean): void {
    this.lines.visible = active && this.points.length > 0;
    if (!this.lines.visible) return;
    this.lines.material.color.setHex(this.onHeading ? ROOM_COLOR.aligned : ROOM_COLOR.held);
    setPositions(this.lines, this.points);
  }

  dispose(): void {
    this.lines.removeFromParent();
    this.lines.geometry.dispose();
    this.lines.material.dispose();
  }
}
