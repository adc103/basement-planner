import { blocked, FurnitureGuides, isSeat } from './furniture-guides.js';
import { fixtureFootprint, fixtureTop, objectPresetDimensions, type ObjectPreset } from './fixtures.js';
import type { Vec2 } from './geom2d.js';
import type { Fixture, Plan } from './plan.js';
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

type Pose = Vec2 & { yaw: number };

/** What a chair pulls up to. */
const TABLES = new Set(['table', 'island', 'desk', 'workbench', 'pool-table']);
/** How far a chair's middle can be from the edge of a table and still be meant for it, inches. */
const PULL_UP_IN = 26;

/** A seat put down by a table faces it, with its front at the edge. */
export function seatAtTable(plan: Pick<Plan, 'fixtures'>, point: Vec2, depth: number): Pose | null {
  let best: Pose | null = null, near = PULL_UP_IN;
  for (const t of plan.fixtures) {
    if (t.shape !== 'box' || t.z !== 0 || !TABLES.has(t.assetId ?? t.category)) continue;
    const c = Math.cos(t.yaw), s = Math.sin(t.yaw), dx = point.x - t.x, dy = point.y - t.y;
    const u = dx * c + dy * s, v = dy * c - dx * s;
    const past = [Math.abs(u) - t.width / 2, Math.abs(v) - t.depth / 2];
    const side = past[0]! > past[1]! ? 0 : 1;
    // Beside it, not off a corner; a little under the top still means that side.
    if (Math.abs(past[side]!) >= near || past[1 - side]! > 0) continue;
    near = Math.abs(past[side]!);
    const nu = side ? 0 : Math.sign(u) || 1, nv = side ? Math.sign(v) || 1 : 0;
    const au = side ? u : nu * (t.width / 2 + depth / 2), av = side ? nv * (t.depth / 2 + depth / 2) : v;
    const nx = nu * c - nv * s, ny = nu * s + nv * c;
    best = { x: t.x + au * c - av * s, y: t.y + au * s + av * c, yaw: Math.atan2(nx, -ny) };
  }
  return best;
}
type Size = { width: number; depth: number; height: number };

/** Shared by placement and dragging so an alignment cannot introduce an
 * overlap or block a door. Build geometry once at the start of the gesture. */
export class FloorFit {
  private readonly corners = Array.from({ length: 4 }, () => ({ x: 0, y: 0 }));
  private readonly obstacles: Obstacle[] = [];
  readonly guides: FurnitureGuides;

  constructor(plan: Plan, readonly size: Size, ignoreId = '', hideRemoved = false, category = plan.fixtures.find((f) => f.id === ignoreId)?.category) {
    this.guides = new FurnitureGuides(plan, ignoreId, hideRemoved, undefined, !isSeat(category));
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
      if (f.id === ignoreId || f.shape === 'point' || f.z >= this.size.height || fixtureTop(plan, f) <= 0) continue;
      const poly = fixtureFootprint(plan, f);
      if (poly.length >= 3) this.obstacles.push({ poly, warning: 'Overlaps object' });
    }
  }

  align(p: Pose, wallAngle?: number, preview = true): string {
    const x = p.x, y = p.y;
    this.guides.align(p, this.size, wallAngle);
    if (!preview && !this.guides.label) return '';
    const warning = this.check(p);
    if (!warning) return '';
    this.guides.reset();
    if (x === p.x && y === p.y) return warning;
    p.x = x;
    p.y = y;
    return preview ? this.check(p) : warning;
  }

  check(p: Pose): string {
    const c = Math.cos(p.yaw), s = Math.sin(p.yaw);
    for (let i = 0; i < 4; i++) {
      const x = this.size.width * (i === 1 || i === 2 ? .5 : -.5);
      const y = this.size.depth * (i < 2 ? -.5 : .5);
      this.corners[i].x = p.x + c * x - s * y;
      this.corners[i].y = p.y + s * x + c * y;
    }
    for (let i = 0; i < this.obstacles.length; i++) {
      const { poly, warning } = this.obstacles[i];
      if (!separated(this.corners, poly) && !separated(poly, this.corners)) {
        return warning;
      }
    }
    return '';
  }
}

/** One cache per active floor preset and effective plan. Nothing is inserted
 * in history until the user confirms the displayed pose. */
export class FloorPlacement {
  readonly size;
  /** Backs up to walls and lines up with its neighbors. A post stands where the load is. */
  private readonly snaps: boolean;
  readonly pose = { x: 0, y: 0, yaw: 0 };
  readonly fit: FloorFit;
  private readonly snap: BoxSnapResult = { wallId: '', side: 1, x: 0, y: 0, yaw: 0 };
  readonly guide: PlacementGuide = { yaw: undefined, anchor: 0, x: 0, y: 0, angle: 0, width: 0 };
  heading = '';
  snapped = false;
  warning = '';

  constructor(readonly plan: Plan, readonly preset: Preset, hideRemoved = false) {
    this.size = objectPresetDimensions(plan.settings, preset);
    this.snaps = preset.id !== 'post';
    this.fit = new FloorFit(plan, this.size, '', hideRemoved, preset.category);
  }

  aim(point: Vec2, turn: -1 | 0 | 1 = 0): void {
    if (turn) {
      const yaw = this.pose.yaw + turn * Math.PI / 12;
      this.guide.yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
      this.heading = (Math.round(this.guide.yaw * 180 / Math.PI) + 360) % 360 + '°';
    }
    const seat = isSeat(this.preset.category) && this.guide.yaw === undefined ? seatAtTable(this.plan, point, this.size.depth) : null;
    const snap = this.snaps && !seat
      ? snapBoxToWall(this.plan, point, this.size, this.snapped ? this.snap : null, this.snap, this.guide)
      : null;
    this.snapped = !!snap;
    const p = this.pose;
    p.x = seat?.x ?? snap?.x ?? point.x;
    p.y = seat?.y ?? snap?.y ?? point.y;
    p.yaw = seat?.yaw ?? snap?.yaw ?? this.guide.yaw ?? 0;
    const x = p.x, y = p.y;
    if (seat) this.fit.guides.reset();
    this.warning = this.snaps && !seat
      ? this.fit.align(p, snap ? this.guide.angle : undefined)
      : this.fit.check(p);
    if (snap) {
      this.guide.x += p.x - x;
      this.guide.y += p.y - y;
    }
  }
}

/** Where a copy of a floor item goes: the nearest free spot beside it, along its own width and on its side of the walls. */
export function spotBeside(plan: Plan, f: Fixture, gap: number): Vec2 | null {
  if (f.shape !== 'box') return null;
  const fit = new FloorFit(plan, { width: f.width, depth: f.depth, height: fixtureTop(plan, f) });
  const walls = plan.walls.flatMap((w) => {
    const a = plan.nodes.find((n) => n.id === w.a), b = plan.nodes.find((n) => n.id === w.b);
    return a && b && !w.demolish ? [{ a, b }] : [];
  });
  const c = Math.cos(f.yaw), s = Math.sin(f.yaw);
  // A second nightstand is for the other side of the bed.
  if (f.category === 'nightstand')
    for (const bed of plan.fixtures) {
      if (bed.shape !== 'box' || bed.category !== 'bed') continue;
      const u = (bed.x - f.x) * c + (bed.y - f.y) * s;
      if (Math.abs(u) > (bed.width + f.width) / 2 + 12 || Math.abs((bed.y - f.y) * c - (bed.x - f.x) * s) > bed.depth / 2) continue;
      const at = { x: f.x + 2 * u * c, y: f.y + 2 * u * s, yaw: f.yaw };
      if (!fit.check(at) && !blocked(f, at, walls)) return { x: at.x, y: at.y };
    }
  for (let away = f.width + gap; away <= f.width + gap + 120; away += 1)
    for (const side of [1, -1]) {
      const at = { x: f.x + side * away * c, y: f.y + side * away * s, yaw: f.yaw };
      if (!fit.check(at) && !blocked(f, at, walls)) return { x: at.x, y: at.y };
    }
  return null;
}
