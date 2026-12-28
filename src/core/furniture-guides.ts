import type { Vec2 } from './geom2d.js';
import type { Plan } from './plan.js';
import { formatLength } from './units.js';

type Pose = Vec2 & { yaw: number };
type Size = { width: number; depth: number };
type Peer = Pose & Size & { id: string; category?: string };
type Barrier = { a: Vec2; b: Vec2 };

/** Do not infer a row through a wall, even with the wall overlay off. */
export function blocked(p: Vec2, q: Vec2, walls: readonly Barrier[]): boolean {
  const x = q.x - p.x, y = q.y - p.y;
  for (let i = 0; i < walls.length; i++) {
    const { a, b } = walls[i];
    const dx = b.x - a.x, dy = b.y - a.y;
    const det = x * dy - y * dx;
    if (Math.abs(det) < 1e-8) continue;
    const u = a.x - p.x, v = a.y - p.y;
    const t = (u * dy - v * dx) / det;
    const s = (u * y - v * x) / det;
    if (t > 0 && t < 1 && s >= 0 && s <= 1) return true;
  }
  return false;
}
const REACH = 96; // inches between footprints
const CAPTURE = 1.5, RELEASE = 2.5;
/** Pieces put down about side by side close up: a run of cabinets has no gaps. Seats keep the room you give them. */
const CLOSE = 3, PART = 4.5;
export const isSeat = (category: string | undefined): boolean => category === 'chair';

/** One axis of the held piece. Coordinates are in the piece's local frame,
 * relative to its unsnapped center. Reuse the two guide segments while aiming. */
class Axis {
  kind = '';
  shift = 0;
  gap = 0;
  private target = '';
  private previous = '';
  private score = Infinity;
  private edge = 0;
  private previousEdge = 0;
  private start = 0;
  private end = 0;
  private second = 0;
  private along = 0;

  clear(): void {
    this.previous = this.target;
    // A candidate can win provisionally before we visit the held edge.
    this.previousEdge = this.edge;
    this.target = this.kind = '';
    this.shift = this.gap = 0;
    this.score = Infinity;
  }

  private match(id: string, delta: number, side: number, half: number, across: number): void {
    const held = id === this.previous && side === this.previousEdge;
    const error = Math.abs(delta);
    if (error > (held ? RELEASE : CAPTURE)) return;
    const score = error + Math.abs(across) * .001 - (held ? .4 : 0);
    if (score >= this.score) return;
    this.score = score;
    this.target = id;
    this.edge = side;
    this.kind = side ? 'Edges aligned' : 'Centers aligned';
    this.shift = delta;
    this.along = side * half;
    this.end = across;
  }

  private close(id: string, delta: number, side: number, half: number, across: number): void {
    const key = 'close:' + id;
    const error = Math.abs(delta);
    if (error > (key === this.previous && side === this.previousEdge ? PART : CLOSE)) return;
    // Ahead of any line-up, which would leave the gap.
    const score = error * .1 - 1;
    if (score >= this.score) return;
    this.score = score;
    this.target = key;
    this.edge = side;
    this.kind = 'Side by side';
    this.shift = delta;
    this.along = side * half;
    this.end = across;
  }

  solve(peers: readonly Peer[], p: Pose, dx: number, dy: number, half: number, cross: number, closes = false): void {
    this.clear();
    let left = -Infinity, right = Infinity, leftFar = 0, rightFar = 0;
    let prev = -Infinity, next = Infinity;
    for (let i = 0; i < peers.length; i++) {
      const f = peers[i];
      const x = f.x - p.x, y = f.y - p.y;
      const u = x * dx + y * dy, v = y * dx - x * dy;
      const cosine = Math.abs(dx * Math.cos(f.yaw) + dy * Math.sin(f.yaw));
      // Only parallel or quarter-turned boxes have matching edges.
      if (cosine > .001 && cosine < .9999995) continue;
      const w = (cosine > .5 ? f.width : f.depth) / 2;
      const h = (cosine > .5 ? f.depth : f.width) / 2;
      const separation = Math.abs(v) - cross - h;
      if (separation >= -.01 && separation <= REACH) {
        this.match(f.id, u, 0, half, v);
        this.match(f.id, u + w - half, 1, half, v);
        this.match(f.id, u - w + half, -1, half, v);
      }
      // Require the centerline of the row to pass through both pieces.
      if (Math.abs(v) > Math.min(h, cross)) continue;
      if (closes && !isSeat(f.category)) this.close(f.id, u < 0 ? u + w + half : u - w - half, u < 0 ? -1 : 1, half, v);
      if (u + w <= -half + .01) {
        if (u + w > left) { prev = left; left = u + w; leftFar = u - w; }
        else prev = Math.max(prev, u + w);
      } else if (u - w >= half - .01) {
        if (u - w < right) { next = right; right = u - w; rightFar = u + w; }
        else next = Math.min(next, u - w);
      }
    }
    if (this.kind === 'Side by side') return;
    // Center between neighbours or extend the nearest pair's existing gap.
    let gap: number, shift: number, first: number, second: number;
    if (left >= -half - REACH && right <= half + REACH) {
      shift = (right + left) / 2;
      gap = (right - left) / 2 - half;
      first = left;
      second = shift + half;
    } else if (left >= -half - REACH && Number.isFinite(prev)) {
      gap = leftFar - prev;
      shift = left + gap + half;
      first = prev;
      second = left;
    } else if (right <= half + REACH && Number.isFinite(next)) {
      gap = next - rightFar;
      shift = right - gap - half;
      first = shift + half;
      second = rightFar;
    } else return;
    if (gap < .25 || gap > REACH || Math.abs(shift) > (this.previous === 'gap' ? RELEASE : CAPTURE)) return;
    this.kind = 'Equal gaps';
    this.target = 'gap';
    this.shift = shift;
    this.gap = gap;
    this.start = first;
    this.second = second;
  }

  draw(out: number[], p: Pose, dx: number, dy: number, across: number): void {
    if (!this.kind) return;
    if (this.gap) {
      for (let i = 0; i < 2; i++) {
        const a = (i ? this.second : this.start) - this.shift;
        const x = p.x + dx * a, y = p.y + dy * a;
        const ex = x + dx * this.gap, ey = y + dy * this.gap;
        out.push(x, y, ex, ey, x - dy * 2, y + dx * 2, x + dy * 2, y - dx * 2,
          ex - dy * 2, ey + dx * 2, ex + dy * 2, ey - dx * 2);
      }
    } else {
      const x = p.x + dx * this.along, y = p.y + dy * this.along;
      out.push(x, y, x - dy * (this.end - across), y + dx * (this.end - across));
    }
  }
}

/** Short-lived, one per placement or grab. Never edits the plan. */
export class FurnitureGuides {
  private readonly peers: Peer[] = [];
  private readonly nearby: Peer[] = [];
  private readonly walls: Barrier[] = [];
  private readonly u = new Axis();
  private readonly v = new Axis();
  readonly segments: number[] = [];
  label = '';
  private lastGap = -1;
  private gapLabel = '';

  constructor(plan: Plan, ignoreId = '', hideRemoved = false, face?: { wallId: string; side: number }, private readonly closes = true) {
    if (face) {
      for (const f of plan.fixtures) {
        if (f.shape !== 'rect' || f.id === ignoreId || f.attachment.wallId !== face.wallId ||
            f.attachment.side !== face.side) continue;
        if (hideRemoved && f.kind === 'real' && plan.hiddenRegions.some(r => r.fixtureId === f.id)) continue;
        this.peers.push({ id: f.id, x: f.attachment.offset, y: f.z + f.height / 2, width: f.width, depth: f.height, yaw: 0 });
      }
      return;
    }
    for (const wall of plan.walls) {
      if (wall.demolish) continue;
      const a = plan.nodes.find(n => n.id === wall.a), b = plan.nodes.find(n => n.id === wall.b);
      if (a && b) this.walls.push({ a, b });
    }
    for (const f of plan.fixtures) {
      if (f.shape !== 'box' || f.id === ignoreId || f.category === 'soffit' || f.z !== 0) continue;
      if (hideRemoved && f.kind === 'real' && plan.hiddenRegions.some(r => r.fixtureId === f.id)) continue;
      this.peers.push(f);
    }
  }

  reset(): void {
    this.u.clear();
    this.v.clear();
    this.label = '';
    this.segments.length = 0;
  }

  align(p: Pose, size: Size, wallAngle?: number): void {
    const c = Math.cos(p.yaw), s = Math.sin(p.yaw);
    const nearby = this.nearby;
    nearby.length = 0;
    for (let i = 0; i < this.peers.length; i++) {
      const f = this.peers[i];
      if (!blocked(p, f, this.walls)) nearby.push(f);
    }
    // A wall owns its normal. Only allow motion parallel to the wall.
    if (wallAngle === undefined || Math.abs(Math.sin(wallAngle - p.yaw)) < 1e-6)
      this.u.solve(nearby, p, c, s, size.width / 2, size.depth / 2, this.closes);
    else this.u.clear();
    if (wallAngle === undefined || Math.abs(Math.cos(wallAngle - p.yaw)) < 1e-6)
      this.v.solve(nearby, p, -s, c, size.depth / 2, size.width / 2);
    else this.v.clear();
    p.x += c * this.u.shift - s * this.v.shift;
    p.y += s * this.u.shift + c * this.v.shift;
    this.segments.length = 0;
    this.u.draw(this.segments, p, c, s, this.v.shift);
    this.v.draw(this.segments, p, -s, c, -this.u.shift);
    const gap = this.u.gap || this.v.gap;
    if (gap && this.lastGap !== Math.round(gap * 16)) {
      this.lastGap = Math.round(gap * 16);
      this.gapLabel = 'Equal gaps · ' + formatLength(gap);
    }
    this.label = gap ? this.gapLabel : this.u.kind || this.v.kind;
  }
}
