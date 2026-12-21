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
    color: 0x75f4cc, transparent: true, opacity: .94, depthTest: false, depthWrite: false, toneMapped: false,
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
    this.lines.material.color.setHex(wall?.warning ? 0xff994e : 0x75f4cc);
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
