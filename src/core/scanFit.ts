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
