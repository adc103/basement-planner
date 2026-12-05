/**
 * Placing a capture in the plan, and fine-fitting it onto known walls.
 * Plan meters: plan inches times INCH_M, same axes as the plan (x, y).
 * A pose maps capture (x, z) to plan meters: rotate by yaw, then shift.
 */
import type { PlanTransform } from './alignment.js';
import { INCH_M } from './units.js';

export interface Pose2 {
  yaw: number;
  x: number;
  y: number;
}

export function applyPose(p: Pose2, x: number, z: number): [number, number] {
  const c = Math.cos(p.yaw);
  const s = Math.sin(p.yaw);
  return [c * x - s * z + p.x, s * x + c * z + p.y];
}

/**
 * Where to put the capture's Object3D in the room: its world Y rotation and
 * position, given the plan-to-room transform and the capture's floor height.
 * (three.js turns +Y counter-clockwise seen from above, the plan the other
 * way, hence the minus.)
 */
export function captureObjectPose(t: PlanTransform, pose: Pose2, floorY: number): { rotY: number; x: number; y: number; z: number } {
  const c = Math.cos(t.theta);
  const s = Math.sin(t.theta);
  return { rotY: -(t.theta + pose.yaw), x: c * pose.x - s * pose.y + t.tx, y: -floorY, z: s * pose.x + c * pose.y + t.tz };
}

export interface FitResult {
  pose: Pose2;
  /** Typical distance between the scan's walls and the targets after the fit, meters. */
  rms: number;
  /** Share of the scan's wall points that found a target (depends on how much was looked at). */
  matched: number;
  /** Share of the targets the fitted scan explains (within 6 cm, facing the same way): agreement. */
  explained: number;
  /** Matched point pairs in the last step. */
  pairs: number;
  /**
   * Share of the room's walls (the targets) that the fitted scan covers,
   * either face. With a scan bigger than the room (a whole basement against
   * one Space Setup room) this is the measure that reads high on a good fit.
   */
  covered?: number;
  /** Other placements that fit about as well (a scan with look-alike rooms). Best first. */
  alternatives?: FitResult[];
  /** How well its corners and doorways agree, when the room's were given. */
  features?: { corners: number | null; doors: number | null; score: number };
  /** Target points used. */
  targets: number;
}

/**
 * Whether to trust a fit: the points seen (or traced) must agree with the
 * scan, not cover all of it, and there must be enough of them.
 */
export function goodFit(r: FitResult, explainable = r.targets): boolean {
  return r.pairs >= 60 && agreement(r, explainable) >= 0.5 && r.rms <= 0.05;
}

/**
 * Share of the targets that could be seen that the scan agrees with. Traced
 * walls give two faces but a scan only ever sees the room side, so callers
 * pass how many targets are explainable (seen points + half the faces).
 */
export function agreement(r: FitResult, explainable = r.targets): number {
  return explainable > 0 ? Math.min(1, (r.explained * r.targets) / explainable) : 0;
}

/**
 * Fine-fit a capture onto target walls (points with normals, plan meters),
 * starting from a rough pose: iterative closest point, point-to-line, with
 * the reach shrinking from 60 cm to 12 cm. Only small corrections: the
 * rough placement has to be within about half a meter and 10 degrees.
 * `source` and `targets` hold x, z (or x, y), nx, nz per point.
 */
export function fitPose(source: Float32Array, targets: Float32Array, init: Pose2, iterations = 24): FitResult {
  const nt = targets.length / 4;
  const grid = buildGrid(targets, 0.3);
  let pose = { ...init };
  let rms = Infinity;
  let matched = 0;
  let pairs = 0;
  const ns = source.length / 4;
  const stride = Math.max(1, Math.floor(ns / 3000));
  for (let it = 0; it < iterations; it++) {
    const reach = 0.6 + (0.12 - 0.6) * Math.min(1, it / (iterations * 0.7));
    const c = Math.cos(pose.yaw);
    const s = Math.sin(pose.yaw);
    // Gather matches: transformed source point, its target point and normal.
    const P: number[] = [];
    const Q: number[] = [];
    let px = 0;
    let py = 0;
    for (let i = 0; i < ns; i += stride) {
      const o = i * 4;
      const x = c * source[o] - s * source[o + 1] + pose.x;
      const y = s * source[o] + c * source[o + 1] + pose.y;
      const nx = c * source[o + 2] - s * source[o + 3];
      const ny = s * source[o + 2] + c * source[o + 3];
      const q = nearest(grid, targets, x, y, nx, ny, reach);
      if (q < 0) continue;
      P.push(x, y);
      Q.push(q);
      px += x;
      py += y;
    }
    const m = P.length / 2;
    matched = m / Math.ceil(ns / stride);
    pairs = m;
    if (m < 12) break;
    px /= m;
    py /= m;
    // Normal equations for (dYaw about the pivot, dx, dy), Huber-weighted.
    const A = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    const b = [0, 0, 0];
    let sq = 0;
    for (let k = 0; k < m; k++) {
      const x = P[k * 2];
      const y = P[k * 2 + 1];
      const o = Q[k] * 4;
      const nx = targets[o + 2];
      const ny = targets[o + 3];
      const r = (x - targets[o]) * nx + (y - targets[o + 1]) * ny;
      sq += r * r;
      const w = Math.abs(r) < 0.05 ? 1 : 0.05 / Math.abs(r);
      const J = [nx * -(y - py) + ny * (x - px), nx, ny];
      for (let i = 0; i < 3; i++) {
        b[i] -= w * J[i] * r;
        for (let j = 0; j < 3; j++) A[i * 3 + j] += w * J[i] * J[j];
      }
    }
    rms = Math.sqrt(sq / m);
    const d = solve3(A, b);
    if (!d) break;
    const [da, dx, dy] = d;
    // Rotate the pose by da about the pivot, then shift.
    const cd = Math.cos(da);
    const sd = Math.sin(da);
    const ox = pose.x - px;
    const oy = pose.y - py;
    pose = { yaw: pose.yaw + da, x: px + cd * ox - sd * oy + dx, y: py + sd * ox + cd * oy + dy };
    if (Math.abs(da) < 1e-5 && Math.hypot(dx, dy) < 1e-4 && it > iterations * 0.7) break;
  }
  return { pose, rms, matched, pairs, explained: explainedShare(source, targets, pose), targets: nt };
}

/** Share of targets with a scan point within 6 cm facing the same way, at `pose`. */
function explainedShare(source: Float32Array, targets: Float32Array, pose: Pose2): number {
  const nt = targets.length / 4;
  if (!nt) return 0;
  const c = Math.cos(pose.yaw);
  const s = Math.sin(pose.yaw);
  const moved = new Float32Array(source.length);
  for (let o = 0; o < source.length; o += 4) {
    moved[o] = c * source[o] - s * source[o + 1] + pose.x;
    moved[o + 1] = s * source[o] + c * source[o + 1] + pose.y;
    moved[o + 2] = c * source[o + 2] - s * source[o + 3];
    moved[o + 3] = s * source[o + 2] + c * source[o + 3];
  }
  const grid = buildGrid(moved, 0.3);
  let hit = 0;
  for (let i = 0; i < nt; i++) {
    const o = i * 4;
    if (nearest(grid, moved, targets[o], targets[o + 1], targets[o + 2], targets[o + 3], 0.06) >= 0) hit++;
  }
  return hit / nt;
}

interface Grid {
  cell: number;
  map: Map<number, number[]>;
}

function key(ix: number, iy: number): number {
  return ix * 73856093 + iy * 19349663;
}

function buildGrid(t: Float32Array, cell: number): Grid {
  const map = new Map<number, number[]>();
  for (let i = 0; i < t.length / 4; i++) {
    const k = key(Math.floor(t[i * 4] / cell), Math.floor(t[i * 4 + 1] / cell));
    (map.get(k) ?? map.set(k, []).get(k)!).push(i);
  }
  return { cell, map };
}

/** Nearest target facing the same way (normals within ~45 degrees), within reach; -1 if none. */
function nearest(g: Grid, t: Float32Array, x: number, y: number, nx: number, ny: number, reach: number): number {
  const r = Math.ceil(reach / g.cell);
  const cx = Math.floor(x / g.cell);
  const cy = Math.floor(y / g.cell);
  let best = -1;
  let bestD = reach * reach;
  for (let ix = cx - r; ix <= cx + r; ix++)
    for (let iy = cy - r; iy <= cy + r; iy++) {
      const list = g.map.get(key(ix, iy));
      if (!list) continue;
      for (const i of list) {
        const o = i * 4;
        if (t[o + 2] * nx + t[o + 3] * ny < 0.7) continue;
        const d = (t[o] - x) ** 2 + (t[o + 1] - y) ** 2;
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
    }
  return best;
}

function solve3(A: number[], b: number[]): [number, number, number] | null {
  const det = (m: number[]) =>
    m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
  const D = det(A);
  if (Math.abs(D) < 1e-12) return null;
  const col = (i: number) => A.map((v, k) => (k % 3 === i ? b[Math.floor(k / 3)] : v));
  return [det(col(0)) / D, det(col(1)) / D, det(col(2)) / D];
}

/**
 * Target points along wall faces (plan inches in, plan meters out): both faces
 * of each wall, every `step` meters, normals pointing away from the wall.
 */
export function wallFaceTargets(walls: { a: { x: number; y: number }; b: { x: number; y: number }; thickness: number }[], step = 0.05): Float32Array {
  const out: number[] = [];
  for (const w of walls) {
    const ax = w.a.x * INCH_M;
    const ay = w.a.y * INCH_M;
    const bx = w.b.x * INCH_M;
    const by = w.b.y * INCH_M;
    const len = Math.hypot(bx - ax, by - ay);
    if (len < 0.05) continue;
    const ux = (bx - ax) / len;
    const uy = (by - ay) / len;
    const half = (w.thickness * INCH_M) / 2;
    for (const side of [1, -1]) {
      const nx = -uy * side;
      const ny = ux * side;
      for (let d = step / 2; d < len; d += step) out.push(ax + ux * d + nx * half, ay + uy * d + ny * half, nx, ny);
    }
  }
  return new Float32Array(out);
}

/**
 * Line up a capture with the room from anywhere: no rough placement needed.
 * Both are the same room, so the scan's wall directions match the room's up
 * to a quarter turn; for each of the four turns, every shift is scored on a
 * distance map of the room's walls, and the best few are fine-fitted (ICP).
 * Picks the fit that explains the most of the scan's walls, closely; when
 * several fit about as well (a symmetric room), the one nearest `near` (where
 * the scan sits now), so a rough drag or a Turn 90 settles it.
 *
 * `source`: the scan's wall slice (x, z, nx, nz, capture frame).
 * `targets`: the room's walls (x, y, nx, ny, plan meters), e.g. Space Setup.
 * Normals of either may point either way; the search only uses positions.
 */
/**
 * What makes one placement of a room tell from another when its walls alone
 * fit several ways (a rectangle turned half round): its corners and its
 * doorways (plan meters). A doorway shows in a scan as a gap in the wall.
 */
export interface RoomFeatures {
  corners: { x: number; y: number }[];
  doors: { a: { x: number; y: number }; b: { x: number; y: number } }[];
}

/** Room corners from wall segments: ends of two walls meeting (within 30 cm) at a real angle. */
export function roomCorners(walls: { a: { x: number; y: number }; b: { x: number; y: number } }[]): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  for (let i = 0; i < walls.length; i++)
    for (let j = i + 1; j < walls.length; j++) {
      const A = walls[i]!, B = walls[j]!;
      const da = { x: A.b.x - A.a.x, y: A.b.y - A.a.y };
      const db = { x: B.b.x - B.a.x, y: B.b.y - B.a.y };
      const cross = Math.abs(da.x * db.y - da.y * db.x) / (Math.hypot(da.x, da.y) * Math.hypot(db.x, db.y) || 1);
      if (cross < 0.5) continue;
      for (const p of [A.a, A.b]) for (const q of [B.a, B.b]) if (Math.hypot(p.x - q.x, p.y - q.y) < 0.3) out.push({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 });
    }
  return out;
}

/**
 * How well a placement of the scan shows the room's corners and doorways,
 * 0..1 each (null when the room has none): a corner counts when the scan has
 * wall within 25 cm of it; a doorway when the scan has a gap there (under a
 * quarter of its middle has scan wall within 8 cm).
 */
export function featureAgreement(source: Float32Array, pose: Pose2, f: RoomFeatures): { corners: number | null; doors: number | null; score: number } {
  const c = Math.cos(pose.yaw);
  const s = Math.sin(pose.yaw);
  const pts: number[] = [];
  for (let o = 0; o < source.length; o += 4) pts.push(c * source[o]! - s * source[o + 1]! + pose.x, s * source[o]! + c * source[o + 1]! + pose.y, 0, 0);
  const field = distanceField(new Float32Array(pts), 0.05, 0.4);
  let seen = 0;
  for (const k of f.corners) if (field.at(k.x, k.y) < 0.25) seen++;
  let gaps = 0;
  for (const d of f.doors) {
    let solid = 0;
    const n = 9;
    for (let i = 1; i <= n; i++) {
      const t = 0.2 + (0.6 * (i - 1)) / (n - 1); // the middle 60% of the doorway
      if (field.at(d.a.x + (d.b.x - d.a.x) * t, d.a.y + (d.b.y - d.a.y) * t) < 0.08) solid++;
    }
    if (solid / n < 0.25) gaps++;
  }
  const corners = f.corners.length ? seen / f.corners.length : null;
  const doors = f.doors.length ? gaps / f.doors.length : null;
  const parts = [corners, doors, doors].filter((v): v is number => v !== null); // doorways count double: they are what tells a room's ends apart
  return { corners, doors, score: parts.length ? parts.reduce((a, b) => a + b, 0) / parts.length : 0 };
}

export function globalAlign(
  source: Float32Array,
  targets: Float32Array,
  opts: { sourceYaw: number; near?: Pose2; cell?: number; step?: number; features?: RoomFeatures } = { sourceYaw: 0 },
): FitResult | null {
  const nt = targets.length / 4;
  const ns = source.length / 4;
  if (nt < 20 || ns < 20) return null;
  const cell = opts.cell ?? 0.1;
  const step = opts.step ?? 0.2;
  const targetYaw = dominantAxis(targets);
  const field = distanceField(targets, cell, 1.5);
  // About 600 scan points are plenty to score a placement.
  const stride = Math.max(1, Math.floor(ns / 600));
  const sx: number[] = [];
  const sz: number[] = [];
  for (let i = 0; i < ns; i += stride) {
    sx.push(source[i * 4]!);
    sz.push(source[i * 4 + 1]!);
  }
  // About 600 room points, for scoring the other way round.
  const tStride = Math.max(1, Math.floor(nt / 600));
  const tx_: number[] = [];
  const ty_: number[] = [];
  for (let i = 0; i < nt; i += tStride) {
    tx_.push(targets[i * 4]!);
    ty_.push(targets[i * 4 + 1]!);
  }
  const candidates: { score: number; pose: Pose2 }[] = [];
  for (let k = 0; k < 4; k++) {
    const yaw = targetYaw - opts.sourceYaw + (k * Math.PI) / 2;
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    // Turned scan's bounds; try every shift that overlaps the room.
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    const rx: number[] = [];
    const ry: number[] = [];
    for (let i = 0; i < sx.length; i++) {
      const x = c * sx[i]! - s * sz[i]!;
      const y = s * sx[i]! + c * sz[i]!;
      rx.push(x);
      ry.push(y);
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
    // And the other way round: the room's walls on the turned scan's distance
    // map. When the scan is bigger than the room (a whole basement against one
    // Space Setup room), the scan's walls mostly miss the room wherever it
    // goes; the room's walls landing on the scan's is what picks the spot.
    const pts: number[] = [];
    for (let i = 0; i < rx.length; i++) pts.push(rx[i]!, ry[i]!, 0, 0);
    const scanField = distanceField(new Float32Array(pts), cell, 0.5);
    for (let tx = field.x0 - x1; tx <= field.x1 - x0; tx += step)
      for (let ty = field.y0 - y1; ty <= field.y1 - y0; ty += step) {
        let a = 0;
        for (let i = 0; i < rx.length; i++) a += Math.min(field.at(rx[i]! + tx, ry[i]! + ty), 0.5);
        let b = 0;
        for (let i = 0; i < tx_.length; i++) b += Math.min(scanField.at(tx_[i]! - tx, ty_[i]! - ty), 0.5);
        candidates.push({ score: Math.min(a / rx.length, b / tx_.length), pose: { yaw, x: tx, y: ty } });
      }
  }
  candidates.sort((a, b) => a.score - b.score);
  // Fine-fit the best few distinct placements.
  const tried: Pose2[] = [];
  const fits: FitResult[] = [];
  for (const cand of candidates) {
    if (tried.length >= 8) break;
    if (tried.some((p) => Math.abs(angleDiff(p.yaw, cand.pose.yaw)) < 0.3 && Math.hypot(p.x - cand.pose.x, p.y - cand.pose.y) < 0.6)) continue;
    tried.push(cand.pose);
    fits.push(fitPose(source, targets, cand.pose));
  }
  if (!fits.length) return null;
  for (const r of fits) r.covered = coveredShare(source, targets, r.pose);
  const top = Math.max(...fits.map(fitScore));
  // Distinct placements that fit about as well: in a symmetric room, or a scan
  // with look-alike rooms, these are real choices.
  const good: FitResult[] = [];
  for (const r of [...fits].sort((a, b) => fitScore(b) - fitScore(a))) {
    if (fitScore(r) < top * 0.92) break;
    if (good.some((g) => Math.abs(angleDiff(g.pose.yaw, r.pose.yaw)) < 0.17 && Math.hypot(g.pose.x - r.pose.x, g.pose.y - r.pose.y) < 0.4)) continue;
    good.push(r);
  }
  // Among those, the room's corners and doorways decide where they can (a
  // clearly better match comes first); where they can't, where the scan sits now.
  const features = opts.features;
  const feat = new Map<FitResult, number>();
  if (features) for (const r of good) feat.set(r, (r.features = featureAgreement(source, r.pose, features)).score);
  const near = opts.near;
  const away = (p: Pose2) => (near ? Math.abs(angleDiff(p.yaw, near.yaw)) * 3 + Math.hypot(p.x - near.x, p.y - near.y) : 0);
  good.sort((a, b) => {
    const fa = feat.get(a) ?? 0, fb = feat.get(b) ?? 0;
    if (Math.abs(fa - fb) > FEATURE_MARGIN) return fb - fa;
    return near ? away(a.pose) - away(b.pose) : fitScore(b) - fitScore(a);
  });
  const best = good[0]!;
  best.alternatives = good.slice(1);
  return best;
}

/** Corner and doorway agreement must differ by this much to outrank where the scan sits now. */
export const FEATURE_MARGIN = 0.2;

/**
 * How good a fit is for choosing between candidates: the larger of the
 * scan's walls explained and the room's walls covered, closely. Either way
 * round works, so a scan bigger or smaller than the room both score high.
 */
function fitScore(r: FitResult): number {
  return Math.max(r.matched, r.covered ?? 0) * (r.rms < 0.05 ? 1 : 0.05 / r.rms);
}

/** Share of target points within 6 cm of a fitted scan point on a wall running the same way (either face). */
function coveredShare(source: Float32Array, targets: Float32Array, pose: Pose2): number {
  const nt = targets.length / 4;
  if (!nt) return 0;
  const c = Math.cos(pose.yaw);
  const s = Math.sin(pose.yaw);
  const moved = new Float32Array(source.length * 2);
  // Both faces of each scan point, so a wall seen from one side covers either target face.
  for (let o = 0, q = 0; o < source.length; o += 4, q += 8) {
    const x = c * source[o]! - s * source[o + 1]! + pose.x;
    const y = s * source[o]! + c * source[o + 1]! + pose.y;
    const nx = c * source[o + 2]! - s * source[o + 3]!;
    const ny = s * source[o + 2]! + c * source[o + 3]!;
    moved.set([x, y, nx, ny, x, y, -nx, -ny], q);
  }
  const grid = buildGrid(moved, 0.3);
  let hit = 0;
  for (let i = 0; i < nt; i++) {
    const o = i * 4;
    if (nearest(grid, moved, targets[o]!, targets[o + 1]!, targets[o + 2]!, targets[o + 3]!, 0.06) >= 0) hit++;
  }
  return hit / nt;
}

/**
 * Accept a room alignment. Strong: most of the scan's walls lie on the room's
 * walls, closely (a scan sees interior walls Space Setup doesn't have, so not
 * all of them), or the scan covers most of the room's walls (a scan bigger
 * than the room). Weaker evidence is accepted only near where you put the scan
 * yourself (within a meter and 20 degrees): a bigger or different room can
 * line a third of its walls up with almost any room.
 */
export const ROOM_FIT_STRONG = 0.6;
export const ROOM_FIT_WEAK = 0.35;

/** A fit that covers this much of the room's walls is strong whatever share of the scan it uses. */
export const ROOM_COVER_STRONG = 0.75;

export function goodRoomFit(r: FitResult, near?: Pose2): boolean {
  if (r.pairs < 60 || r.rms > 0.05) return false;
  if (r.matched >= ROOM_FIT_STRONG || (r.covered ?? 0) >= ROOM_COVER_STRONG) return true;
  if (!near || r.matched < ROOM_FIT_WEAK) return false;
  return Math.abs(angleDiff(r.pose.yaw, near.yaw)) < (20 * Math.PI) / 180 && Math.hypot(r.pose.x - near.x, r.pose.y - near.y) < 1;
}

function angleDiff(a: number, b: number): number {
  return Math.atan2(Math.sin(a - b), Math.cos(a - b));
}

/** The main wall direction of a set of points with normals, modulo a quarter turn (radians). */
export function dominantAxis(points: Float32Array): number {
  // Average the normals' angle times four (so 90 degree turns agree).
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < points.length; i += 4) {
    const a = Math.atan2(points[i + 3]!, points[i + 2]!) * 4;
    cx += Math.cos(a);
    cy += Math.sin(a);
  }
  // Normals point across walls; the wall runs a quarter turn from them (same thing mod 90).
  return Math.atan2(cy, cx) / 4;
}

/** Distance from any spot to the nearest target point, on a grid (two-pass chamfer). */
function distanceField(targets: Float32Array, cell: number, margin: number) {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < targets.length; i += 4) {
    x0 = Math.min(x0, targets[i]!);
    x1 = Math.max(x1, targets[i]!);
    y0 = Math.min(y0, targets[i + 1]!);
    y1 = Math.max(y1, targets[i + 1]!);
  }
  x0 -= margin;
  y0 -= margin;
  x1 += margin;
  y1 += margin;
  const w = Math.ceil((x1 - x0) / cell) + 1;
  const h = Math.ceil((y1 - y0) / cell) + 1;
  const d = new Float32Array(w * h).fill(1e9);
  for (let i = 0; i < targets.length; i += 4) {
    const gx = Math.round((targets[i]! - x0) / cell);
    const gy = Math.round((targets[i + 1]! - y0) / cell);
    d[gy * w + gx] = 0;
  }
  const D = cell;
  const DD = cell * Math.SQRT2;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let v = d[y * w + x]!;
      if (x > 0) v = Math.min(v, d[y * w + x - 1]! + D);
      if (y > 0) {
        v = Math.min(v, d[(y - 1) * w + x]! + D);
        if (x > 0) v = Math.min(v, d[(y - 1) * w + x - 1]! + DD);
        if (x < w - 1) v = Math.min(v, d[(y - 1) * w + x + 1]! + DD);
      }
      d[y * w + x] = v;
    }
  for (let y = h - 1; y >= 0; y--)
    for (let x = w - 1; x >= 0; x--) {
      let v = d[y * w + x]!;
      if (x < w - 1) v = Math.min(v, d[y * w + x + 1]! + D);
      if (y < h - 1) {
        v = Math.min(v, d[(y + 1) * w + x]! + D);
        if (x < w - 1) v = Math.min(v, d[(y + 1) * w + x + 1]! + DD);
        if (x > 0) v = Math.min(v, d[(y + 1) * w + x - 1]! + DD);
      }
      d[y * w + x] = v;
    }
  return {
    x0,
    x1,
    y0,
    y1,
    at(x: number, y: number): number {
      const gx = Math.round((x - x0) / cell);
      const gy = Math.round((y - y0) / cell);
      if (gx < 0 || gy < 0 || gx >= w || gy >= h) return 1;
      return d[gy * w + gx]!;
    },
  };
}
