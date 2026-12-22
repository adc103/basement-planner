import { computeFootprints } from './wallGeometry.js';
import type { Plan } from './plan.js';

/**
 * Snapping a held thing by its face: its back onto a wall face, or its
 * bottom onto the floor. Once on a surface it stays on it while you slide
 * along (held within PULL_AWAY of the face), resisting a little at the
 * wall's ends so it doesn't flick between walls at a corner; pulling further
 * away lets it go. Positions are plan inches; z is height above the floor.
 */

export type Surface = { kind: 'wall'; wallId: string; side: 1 | -1 } | { kind: 'floor' };

export interface Snapped {
  /** Where the thing goes (on the surface). */
  p: { x: number; y: number; z: number };
  /** The surface it is on, or null when free. */
  on: Surface | null;
  /** The surface changed this step: rebase the drag so nothing jumps. */
  changed: boolean;
}

/** Comes onto a face within this, inches. */
export const CAPTURE_IN = 4;
/** Stays on a face until held this far off it, inches: pulling past it lets go. */
export const PULL_AWAY_IN = 8;
/** At a wall's end it stays on until held this far past it, inches (no flicking at corners). */
export const CORNER_RESIST_IN = 3;

interface Face {
  wallId: string;
  side: 1 | -1;
  /** Face line start, unit direction, length (plan inches), and the face's outward normal. */
  a: { x: number; y: number };
  d: { x: number; y: number };
  len: number;
  n: { x: number; y: number };
  height: number;
}

/** Both faces of every wall, as lines (from the walls' drawn footprints, so corners are where they look). */
export function wallFaces(plan: Plan, skipDemolished = false): Face[] {
  const fps = computeFootprints(plan);
  const out: Face[] = [];
  for (const w of plan.walls) {
    if (skipDemolished && w.demolish) continue;
    const fp = fps.get(w.id);
    if (!fp) continue;
    for (const side of [1, -1] as const) {
      const [p, q] = side === 1 ? [fp.leftA, fp.leftB] : [fp.rightA, fp.rightB];
      const len = Math.hypot(q.x - p.x, q.y - p.y);
      if (len < 1) continue;
      const d = { x: (q.x - p.x) / len, y: (q.y - p.y) / len };
      // Left face's outward normal is the wall's left; the right face's, its right.
      const n = side === 1 ? { x: -d.y, y: d.x } : { x: d.y, y: -d.x };
      out.push({ wallId: w.id, side, a: p, d, len, n, height: w.height });
    }
  }
  return out;
}

/** A held point measured against a face: along it, out from it (+ in front), and height. */
function onFace(f: Face, h: { x: number; y: number }) {
  const rx = h.x - f.a.x;
  const ry = h.y - f.a.y;
  return { along: rx * f.d.x + ry * f.d.y, out: rx * f.n.x + ry * f.n.y };
}

function same(a: Surface | null, b: Surface | null): boolean {
  if (!a || !b) return a === b;
  if (a.kind !== b.kind) return false;
  return a.kind === 'floor' || (b.kind === 'wall' && a.wallId === b.wallId && a.side === b.side);
}

/**
 * Where a held thing goes. `held`: where the hand holds it (with the grab
 * offset applied). `current`: the surface it is on now. `faces`: from
 * wallFaces(plan) (compute once per drag). `allowFloor`: things that can sit
 * on the floor as well as walls.
 */
export function surfaceSnap(held: { x: number; y: number; z: number }, current: Surface | null, faces: Face[], allowFloor = true): Snapped {
  // Stay on the current wall face while within reach of it (and not well past its ends).
  if (current?.kind === 'wall') {
    const f = faces.find((x) => x.wallId === current.wallId && x.side === current.side);
    if (f) {
      const m = onFace(f, held);
      if (m.out > -PULL_AWAY_IN && m.out < PULL_AWAY_IN && m.along > -CORNER_RESIST_IN && m.along < f.len + CORNER_RESIST_IN) {
        const along = Math.min(f.len, Math.max(0, m.along));
        const z = Math.min(f.height, Math.max(0, held.z));
        return { p: { x: f.a.x + f.d.x * along, y: f.a.y + f.d.y * along, z }, on: current, changed: false };
      }
    }
  }
  if (current?.kind === 'floor' && allowFloor && held.z < PULL_AWAY_IN && held.z > -PULL_AWAY_IN) {
    // Slid into a wall while on the floor? The wall takes it (it's what you're pushing against).
    const hit = nearestFace(held, faces, CAPTURE_IN);
    if (!hit) return { p: { x: held.x, y: held.y, z: 0 }, on: current, changed: false };
  }
  // Free (or let go): take the nearest face in front within capture, else the floor, else nothing.
  const hit = nearestFace(held, faces, CAPTURE_IN);
  if (hit) {
    const { f, along } = hit;
    const on: Surface = { kind: 'wall', wallId: f.wallId, side: f.side };
    const z = Math.min(f.height, Math.max(0, held.z));
    return { p: { x: f.a.x + f.d.x * along, y: f.a.y + f.d.y * along, z }, on, changed: !same(on, current) };
  }
  if (allowFloor && Math.abs(held.z) <= CAPTURE_IN) {
    const on: Surface = { kind: 'floor' };
    return { p: { x: held.x, y: held.y, z: 0 }, on, changed: !same(on, current) };
  }
  return { p: { ...held }, on: null, changed: current !== null };
}

function nearestFace(h: { x: number; y: number; z: number }, faces: Face[], within: number): { f: Face; along: number } | null {
  let best: { f: Face; along: number; out: number } | null = null;
  for (const f of faces) {
    const m = onFace(f, h);
    // In front of the face (or just behind it), along its length, below its top.
    if (m.out < -within / 2 || m.out > within || m.along < 0 || m.along > f.len || h.z > f.height + within) continue;
    if (!best || Math.abs(m.out) < Math.abs(best.out)) best = { f, along: m.along, out: m.out };
  }
  return best ? { f: best.f, along: best.along } : null;
}

export const BOX_CAPTURE_IN = 8;
export const BOX_PULL_AWAY_IN = 10;
export type BoxWallSnap = { wallId: string; side: 1 | -1 };
export interface BoxSnapResult extends BoxWallSnap { x: number; y: number; yaw: number }

type Footprint = { x: number; y: number; z: number; width: number; depth: number; yaw: number };

// The half-extent along a wall normal. At 45° both dimensions contribute.
function extent(nx: number, ny: number, c: number, s: number, width: number, depth: number): number {
  return (Math.abs(nx * c + ny * s) * width + Math.abs(ny * c - nx * s) * depth) / 2;
}

/** Capture actual contact once at the start of a turn, slide or inspector edit.
 * A second perpendicular face keeps a box tucked into a square corner. */
export class BoxWallContact {
  private first?: Face;
  private second?: Face;
  private readonly pose: BoxSnapResult = { x: 0, y: 0, yaw: 0, wallId: '', side: 1 };

  constructor(faces: readonly Face[], box: Footprint) {
    this.capture(faces, box);
  }

  capture(faces: readonly Face[], box: Footprint): void {
    this.first = this.second = undefined;
    const c = Math.cos(box.yaw), s = Math.sin(box.yaw);
    for (const face of faces) {
      if (box.z >= face.height) continue;
      const { n, d, a } = face;
      const x = box.x - a.x, y = box.y - a.y;
      const gap = x * n.x + y * n.y - extent(n.x, n.y, c, s, box.width, box.depth);
      if (Math.abs(gap) > 0.05) continue;
      // The supporting corner (or midpoint of a parallel edge) must sit on
      // the finite segment. A wall extension is not a contact.
      const u = n.x * c + n.y * s, v = n.y * c - n.x * s;
      const w = Math.abs(u) < 1e-8 ? 0 : Math.sign(u) * box.width / 2;
      const h = Math.abs(v) < 1e-8 ? 0 : Math.sign(v) * box.depth / 2;
      const along = (x - c * w + s * h) * d.x + (y - s * w - c * h) * d.y;
      if (along < -0.05 || along > face.len + 0.05) continue;
      if (!this.first) this.first = face;
      else if (Math.abs(this.first.n.x * n.x + this.first.n.y * n.y) < 1e-6) {
        this.second = face;
        break;
      }
    }
  }

  /** Reuse the output. Measure pull-away from the grab pose so turning a
   * long sofa alone cannot break contact. Released faces stay released. */
  fit(raw: { x: number; y: number }, start: { x: number; y: number }, width: number, depth: number, yaw: number): BoxSnapResult | null {
    const p = this.pose;
    p.x = raw.x; p.y = raw.y; p.yaw = yaw;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    let held = false;
    for (let i = 0; i < 2; i++) {
      const face = i ? this.second : this.first;
      if (!face) continue;
      const { n, d, a } = face;
      const travel = (raw.x - start.x) * n.x + (raw.y - start.y) * n.y;
      const along = (raw.x - a.x) * d.x + (raw.y - a.y) * d.y;
      if (Math.abs(travel) > BOX_PULL_AWAY_IN || along < 0 || along > face.len) {
        if (i) this.second = undefined;
        else this.first = undefined;
        continue;
      }
      const shift = extent(n.x, n.y, c, s, width, depth) - (p.x - a.x) * n.x - (p.y - a.y) * n.y;
      p.x += shift * n.x; p.y += shift * n.y;
      p.wallId = face.wallId; p.side = face.side;
      held = true;
    }
    return held ? p : null;
  }
}

/** Placement owns this buffer. The guide spans the footprint projected onto the wall. */
export interface PlacementGuide {
  yaw: number | undefined;
  anchor: number;
  x: number;
  y: number;
  angle: number;
  width: number;
}

/** Face-to-back-face distance, in plan inches. A retained face wins until
 * the unsnapped center is pulled past the wider release threshold. */
export function snapBoxToWall(plan: Plan, center: { x: number; y: number }, box: { width: number; depth: number },
  current: BoxWallSnap | null = null, out?: BoxSnapResult, guide?: PlacementGuide): BoxSnapResult | null {
  const previousWall = current?.wallId, previousSide = current?.side;
  const yaw = guide?.yaw;
  const c = Math.cos(yaw ?? 0), s = Math.sin(yaw ?? 0);
  const anchor = guide?.anchor;
  let best: BoxSnapResult | null = null;
  let bestGap = Infinity;
  for (let i = 0; i < plan.walls.length; i++) {
    const wall = plan.walls[i];
    if (wall.demolish) continue;
    let a, b;
    for (let j = 0; j < plan.nodes.length; j++) {
      const node = plan.nodes[j];
      if (node.id === wall.a) a = node;
      if (node.id === wall.b) b = node;
      if (a && b) break;
    }
    if (!a || !b) continue;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length < 0.5) continue;
    const dx = (b.x - a.x) / length, dy = (b.y - a.y) / length;
    const rx = center.x - a.x, ry = center.y - a.y;
    const across = -dy * rx + dx * ry;
    const along = dx * rx + dy * ry;
    const half = yaw === undefined ? box.width / 2 : extent(dx, dy, c, s, box.width, box.depth);
    if (length + 1e-6 < half * 2) continue;
    const offset = wall.thickness / 2 + (yaw === undefined ? box.depth / 2 : extent(-dy, dx, c, s, box.width, box.depth));
    const side = across < 0 ? -1 : 1;
    const retained = previousWall === wall.id && previousSide === side;
    // Turning alone must not detach a long sofa. Measure release from its original snap.
    const capture = retained && anchor !== undefined ? anchor : offset;
    const distance = Math.abs(across);
    const gap = Math.max(0, Math.min(capture, offset) - distance, distance - Math.max(capture, offset));
    const limit = retained ? BOX_PULL_AWAY_IN : BOX_CAPTURE_IN;
    if (gap > limit || along < half - limit || along > length - half + limit) continue;
    if (!retained && gap >= bestGap) continue;
    const u = Math.max(half, Math.min(length - half, along));
    best = out ?? { wallId: '', side, x: 0, y: 0, yaw: 0 };
    best.wallId = wall.id;
    best.side = side;
    best.x = a.x + dx * u - dy * side * offset;
    best.y = a.y + dy * u + dx * side * offset;
    const angle = Math.atan2(dy, dx);
    best.yaw = yaw ?? (angle + (side === -1 ? Math.PI : 0));
    if (guide) {
      guide.anchor = capture;
      guide.angle = angle;
      guide.width = half * 2;
      guide.x = a.x + dx * u - dy * side * wall.thickness / 2;
      guide.y = a.y + dy * u + dx * side * wall.thickness / 2;
    }
    if (retained) return best;
    bestGap = gap;
  }
  return best;
}

/** Hold exact 15° headings through small aim changes. Ease out with zero
 * slope at the hold boundary and unit slope between adjacent headings. */
export function detentYaw(yaw: number): number {
  const step = Math.PI / 12;
  const nearest = Math.round(yaw / step) * step;
  const offset = yaw - nearest;
  const hold = step / 10;
  if (Math.abs(offset) <= hold) return nearest;
  const half = step / 2;
  const t = (Math.abs(offset) - hold) / (half - hold);
  const distance = t * t * (half * (3 - 2 * t) + (half - hold) * (t - 1));
  return nearest + Math.sign(offset) * distance;
}

/** Horizontal distance in inches from the oriented box to the nearest finite
 * wall face. Work in box space. A separated pair is closest at an endpoint
 * of the segment or a corner of the box. */
export function nearestWallGap(faces: readonly Face[], box: {
  x: number; y: number; z: number; yaw: number; width: number; depth: number;
}): number {
  const c = Math.cos(box.yaw), s = Math.sin(box.yaw);
  const w = box.width / 2, h = box.depth / 2;
  let best = Infinity;
  for (let i = 0; i < faces.length; i++) {
    const face = faces[i]!;
    if (face.height <= box.z) continue;
    const rx = face.a.x - box.x, ry = face.a.y - box.y;
    const ax = rx * c + ry * s, ay = ry * c - rx * s;
    const dx = face.d.x * c + face.d.y * s, dy = face.d.y * c - face.d.x * s;
    const bx = ax + dx * face.len, by = ay + dy * face.len;
    // Separating axes are the two box axes and the face normal.
    if (Math.min(ax, bx) <= w && Math.max(ax, bx) >= -w &&
        Math.min(ay, by) <= h && Math.max(ay, by) >= -h &&
        Math.abs(ax * dy - ay * dx) <= w * Math.abs(dy) + h * Math.abs(dx)) return 0;
    best = Math.min(best,
      Math.hypot(Math.max(0, Math.abs(ax) - w), Math.max(0, Math.abs(ay) - h)),
      Math.hypot(Math.max(0, Math.abs(bx) - w), Math.max(0, Math.abs(by) - h)));
    for (let corner = 0; corner < 4; corner++) {
      const x = (corner & 1 ? w : -w) - ax, y = (corner & 2 ? h : -h) - ay;
      const t = x * dx + y * dy;
      if (t >= 0 && t <= face.len) best = Math.min(best, Math.abs(x * dy - y * dx));
    }
  }
  return best;
}
