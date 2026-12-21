import { BufferGeometry, LineBasicMaterial, LineSegments } from '@iwsdk/core';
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
    reservePositions(this.lines, 24);
    planSpace.add(this.lines);
  }

  show(guides?: FurnitureGuides): void {
    const points = guides?.segments;
    this.lines.visible = !!points?.length;
    if (!points?.length) return;
    const out = this.positions;
    out.length = 0;
    for (let i = 0; i < points.length; i += 2) out.push(points[i] * INCH_M, .025, points[i + 1] * INCH_M);
    setPositions(this.lines, out);
  }

  dispose(): void {
    this.lines.removeFromParent();
    this.lines.geometry.dispose();
    this.lines.material.dispose();
  }
}
