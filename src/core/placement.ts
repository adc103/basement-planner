import { fixtureFootprint, fixtureTop, objectPresetDimensions, type ObjectPreset } from './fixtures.js';
import type { Vec2 } from './geom2d.js';
import type { Plan } from './plan.js';
import { snapBoxToWall, type BoxSnapResult, type PlacementGuide } from './surfaceSnap.js';
import { swingAxes } from './takeoff.js';
import { wallFootprints, wallPrisms } from './wallGeometry.js';

type Preset = Extract<ObjectPreset, { shape: 'box' }>;
type Obstacle = { poly: Vec2[]; warning: string };

// Project both convex footprints onto each edge normal. A shared edge is
// intentional for adjacent cabinets and flush walls. Ignore sub-millimetre noise.
function separated(a: Vec2[], b: Vec2[]): boolean {
  for (let i = 0; i < a.length; i++) {
    const start = a[i], end = a[(i + 1) % a.length];
    const x = end.y - start.y, y = start.x - end.x;
    const eps = Math.hypot(x, y) * 0.01;
    if (!eps) continue;
    let lo = Infinity, hi = -Infinity, min = Infinity, max = -Infinity;
    for (let j = 0; j < a.length; j++) {
      const u = a[j].x * x + a[j].y * y;
      lo = Math.min(lo, u);
      hi = Math.max(hi, u);
    }
    for (let j = 0; j < b.length; j++) {
      const u = b[j].x * x + b[j].y * y;
      min = Math.min(min, u);
      max = Math.max(max, u);
    }
    if (hi <= min + eps || max <= lo + eps) return true;
  }
  return false;
}

/** One cache per active floor preset and effective plan. Nothing is inserted
 * in history until the user confirms the displayed pose. */
export class FloorPlacement {
  readonly size;
  readonly pose = { x: 0, y: 0, yaw: 0 };
  private readonly corners = Array.from({ length: 4 }, () => ({ x: 0, y: 0 }));
  private readonly obstacles: Obstacle[] = [];
  private readonly snap: BoxSnapResult = { wallId: '', side: 1, x: 0, y: 0, yaw: 0 };
  readonly guide: PlacementGuide = { yaw: undefined, anchor: 0, x: 0, y: 0, angle: 0, width: 0 };
  heading = '';
  snapped = false;
  warning = '';

  constructor(readonly plan: Plan, readonly preset: Preset) {
    this.size = objectPresetDimensions(plan.settings, preset);
    const footprints = wallFootprints(plan);
    for (const wall of plan.walls) {
      const fp = footprints.get(wall.id);
      if (!fp || wall.demolish) continue;
      for (const prism of wallPrisms(fp, wall, plan.openings)) {
        if (prism.z0 < this.size.height && prism.z1 > 0)
          this.obstacles.push({ poly: prism.poly, warning: 'Overlaps wall' });
      }
      for (const door of plan.openings) {
        if (door.wallId !== wall.id || door.type !== 'door' || door.sill >= this.size.height) continue;
        const { hinge, closed, open } = swingAxes(plan, wall, door);
        // Cache a quarter-circle sweep once. No polygon clipping while aiming.
        const poly = [hinge];
        for (let i = 0; i <= 16; i++) {
          const u = Math.cos(i * Math.PI / 32) * door.width;
          const v = Math.sin(i * Math.PI / 32) * door.width;
          poly.push({ x: hinge.x + u * closed.x + v * open.x, y: hinge.y + u * closed.y + v * open.y });
        }
        this.obstacles.push({ poly, warning: 'Blocks door swing' });
      }
    }
    for (const f of plan.fixtures) {
      if (f.shape === 'point' || f.z >= this.size.height || fixtureTop(plan, f) <= 0) continue;
      const poly = fixtureFootprint(plan, f);
      if (poly.length >= 3) this.obstacles.push({ poly, warning: 'Overlaps object' });
    }
  }

  aim(point: Vec2, turn: -1 | 0 | 1 = 0): void {
    if (turn) {
      const yaw = this.pose.yaw + turn * Math.PI / 12;
      this.guide.yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
      this.heading = (Math.round(this.guide.yaw * 180 / Math.PI) + 360) % 360 + '°';
    }
    const snap = this.preset.group === 'furnishings'
      ? snapBoxToWall(this.plan, point, this.size, this.snapped ? this.snap : null, this.snap, this.guide)
      : null;
    this.snapped = !!snap;
    const p = this.pose;
    p.x = snap?.x ?? point.x;
    p.y = snap?.y ?? point.y;
    p.yaw = snap?.yaw ?? this.guide.yaw ?? 0;
    const c = Math.cos(p.yaw), s = Math.sin(p.yaw);
    for (let i = 0; i < 4; i++) {
      const x = this.size.width * (i === 1 || i === 2 ? .5 : -.5);
      const y = this.size.depth * (i < 2 ? -.5 : .5);
      this.corners[i].x = p.x + c * x - s * y;
      this.corners[i].y = p.y + s * x + c * y;
    }
    this.warning = '';
    for (let i = 0; i < this.obstacles.length; i++) {
      const { poly, warning } = this.obstacles[i];
      if (!separated(this.corners, poly) && !separated(poly, this.corners)) {
        this.warning = warning;
        break;
      }
    }
  }
}
