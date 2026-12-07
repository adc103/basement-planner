import { FLOATS_PER_SPLAT } from './cutSplatData.js';
import { EYE_MAX_Y, EYE_MIN_Y, type VisRegion, type VisWindow } from './splatVisibility.js';

/**
 * Leaves out of a cut-out set the splats that never show: hidden behind
 * nearer splats from everywhere you can stand and look through the hole.
 *
 * Splats rarely hide anything alone (few are solid), but stacked layers do,
 * and a GPU can't stop blending a pixel once it is full. So this is worked
 * out once, when the set is built: from a spread of eye positions on the
 * eye side of each cut, the set is drawn (coarsely, through the hole only)
 * with the same RayQuadratic kernel as CutSplatMesh, in the set's own draw
 * order, and each splat's largest share of a pixel's final colour is kept.
 * Splats whose share never reaches one 8-bit step are dropped.
 *
 * On a real scan this leaves about a third of a side's splats with the
 * image unchanged to within 8-bit rounding from views between the samples.
 *
 * Pure: packed data in (cutSplatData's layout and order), packed data out.
 * Eyes are sampled from 0.35 to 4.5 m out and up to 65 degrees off straight-on
 * (an eye that close and steep can't see all of the hole and is skipped).
 */

/** A splat is kept if it ever makes up at least this much of a pixel's colour. */
export const PRUNE_MIN_SHARE = 1 / 255;
/** Quest 3 eye: resolution and field of view (tan of the half-angles), for the kernel's pixel-size terms. */
const EYE_W = 1680, EYE_H = 1760, TAN_X = Math.tan((52 * Math.PI) / 180), TAN_Y = Math.tan((48 * Math.PI) / 180);
const FX = (0.5 * EYE_W) / TAN_X, FY = (0.5 * EYE_H) / TAN_Y;
/** Sampled every this many eye pixels (about 0.9 degrees). */
const STEP = 10;
/** Eyes: around each hole at these distances (m) and angles off straight-on (degrees), at these heights, inside the room. */
// Close to the hole and at steep angles too: that is where a view sees the most through it.
const EYE_DISTS = [0.35, 0.6, 1, 1.8, 3, 4.5];
const EYE_ANGLES = [-65, -45, -25, 0, 25, 45, 65];
const EYE_HEIGHTS = [0.9, 1.4, 1.8];

type V3 = [number, number, number];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** A cut's hole, in the splats' frame: mid-slab plane origin, along-wall, up and across axes, outline (u, v). */
interface Hole {
  o: V3;
  d: V3;
  up: V3;
  n: V3;
  outline: { u: number; v: number }[];
  center: V3;
}

function inOutline(outline: { u: number; v: number }[], u: number, v: number): boolean {
  let c = false;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const a = outline[i]!, b = outline[j]!;
    if (a.v > v !== b.v > v && u < ((b.u - a.u) * (v - a.v)) / (b.v - a.v) + a.u) c = !c;
  }
  return c;
}

/** Eye positions (plan space) on the eye side of a cut: around the hole, near to far, inside its room. */
export function pruneEyes(w: VisWindow, region: VisRegion): V3[] {
  const r = w.eyeRegion ?? region;
  const sign = w.eyeSide ?? 1;
  // Out of the wall, towards the eyes.
  const nx = -w.dz * sign, nz = w.dx * sign;
  let u0 = Infinity, u1 = -Infinity;
  for (const p of w.outline) {
    u0 = Math.min(u0, p.u);
    u1 = Math.max(u1, p.u);
  }
  const face = sign > 0 ? w.b1 : w.b0, uc = (u0 + u1) / 2;
  const cx = w.ox + w.dx * uc - w.dz * face, cz = w.oz + w.dz * uc + w.dx * face;
  const y0 = Math.max(EYE_MIN_Y, r.minY), y1 = Math.min(EYE_MAX_Y, r.maxY);
  const heights = [...new Set(EYE_HEIGHTS.map((y) => Math.min(y1, Math.max(y0, y))))];
  const eyes: V3[] = [];
  const seen = new Set<string>();
  for (const d of EYE_DISTS) {
    for (const deg of EYE_ANGLES) {
      const a = (deg * Math.PI) / 180;
      // Pulled into the room where the ring leaves it (a narrow room still gets eyes along it).
      const x = Math.min(r.maxX - 0.05, Math.max(r.minX + 0.05, cx + (nx * Math.cos(a) + w.dx * Math.sin(a)) * d));
      const z = Math.min(r.maxZ - 0.05, Math.max(r.minZ + 0.05, cz + (nz * Math.cos(a) + w.dz * Math.sin(a)) * d));
      // Still out in front of the wall, on the eye side.
      if ((x - cx) * nx + (z - cz) * nz < 0.15) continue;
      const k = `${x.toFixed(1)},${z.toFixed(1)}`;
      if (seen.has(k)) continue;
      seen.add(k);
      for (const y of heights) eyes.push([x, y, z]);
    }
  }
  return eyes;
}

/** The set without splats that never make up PRUNE_MIN_SHARE of a pixel, from any sampled eye. Order kept. */
export function pruneCutData(data: Float32Array, toPlan: ArrayLike<number>, windows: VisWindow[], region: VisRegion): { data: Float32Array; eyes: number } {
  const { keep, eyes } = pruneMask(data, toPlan, windows, region);
  return { data: keep ? applyPruneMask(data, keep) : data, eyes };
}

/** Which splats of the set to keep, one bit each (packed, low bit first); null when no eye could look through a hole (keep all). */
export function pruneMask(data: Float32Array, toPlan: ArrayLike<number>, windows: VisWindow[], region: VisRegion): { keep: Uint8Array | null; eyes: number } {
  const n = data.length / FLOATS_PER_SPLAT;
  const m = toPlan;
  // Plan space to the splats' frame (toPlan is rigid: its rotation's inverse is the transpose).
  const toSplat = (p: V3): V3 => {
    const q: V3 = [p[0] - m[12]!, p[1] - m[13]!, p[2] - m[14]!];
    return [m[0]! * q[0] + m[1]! * q[1] + m[2]! * q[2], m[4]! * q[0] + m[5]! * q[1] + m[6]! * q[2], m[8]! * q[0] + m[9]! * q[1] + m[10]! * q[2]];
  };
  const dirToSplat = (p: V3): V3 => [m[0]! * p[0] + m[1]! * p[1] + m[2]! * p[2], m[4]! * p[0] + m[5]! * p[1] + m[6]! * p[2], m[8]! * p[0] + m[9]! * p[1] + m[10]! * p[2]];
  const worldUp = dirToSplat([0, 1, 0]);
  const share = new Float32Array(n);
  let eyeCount = 0;
  const looked = new Set<VisWindow>();
  for (const w of windows) {
    const a = (w.b0 + w.b1) / 2;
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const p of w.outline) {
      u0 = Math.min(u0, p.u);
      u1 = Math.max(u1, p.u);
      v0 = Math.min(v0, p.v);
      v1 = Math.max(v1, p.v);
    }
    const planAt = (u: number, v: number): V3 => [w.ox + w.dx * u - w.dz * a, v, w.oz + w.dz * u + w.dx * a];
    const hole: Hole = {
      o: toSplat(planAt(0, 0)),
      d: dirToSplat([w.dx, 0, w.dz]),
      up: worldUp,
      n: dirToSplat([-w.dz, 0, w.dx]),
      outline: w.outline,
      center: toSplat(planAt((u0 + u1) / 2, (v0 + v1) / 2)),
    };
    for (const planEye of pruneEyes(w, region)) {
      if (drawFrom(data, n, toSplat(planEye), hole, worldUp, share)) {
        eyeCount++;
        looked.add(w);
      }
    }
  }
  // Seen from nowhere (no eye could look through some hole): keep everything rather than guess.
  if (eyeCount === 0 || windows.some((w) => !looked.has(w))) return { keep: null, eyes: eyeCount };
  const keep = new Uint8Array(Math.ceil(n / 8));
  for (let i = 0; i < n; i++) if (share[i]! >= PRUNE_MIN_SHARE) keep[i >> 3]! |= 1 << (i & 7);
  return { keep, eyes: eyeCount };
}

/** The set's splats whose bit is set in keep (see pruneMask), in order. */
export function applyPruneMask(data: Float32Array, keep: Uint8Array): Float32Array {
  const n = data.length / FLOATS_PER_SPLAT;
  let kept = 0;
  for (let i = 0; i < n; i++) if (keep[i >> 3]! & (1 << (i & 7))) kept++;
  const out = new Float32Array(kept * FLOATS_PER_SPLAT);
  for (let i = 0, o = 0; i < n; i++) {
    if (!(keep[i >> 3]! & (1 << (i & 7)))) continue;
    out.set(data.subarray(i * FLOATS_PER_SPLAT, (i + 1) * FLOATS_PER_SPLAT), o);
    o += FLOATS_PER_SPLAT;
  }
  return out;
}

/** Draws the set from one eye through one hole, front to back, raising each splat's largest share. False if the hole can't be seen from there. */
function drawFrom(data: Float32Array, n: number, eye: V3, hole: Hole, worldUp: V3, share: Float32Array): boolean {
  const fwd = norm(sub(hole.center, eye));
  const right = norm(cross(fwd, worldUp));
  const up = cross(right, fwd);
  // View space as three.js: x right, y up, looking down -z.
  const view = (p: V3): V3 => {
    const d = sub(p, eye);
    return [dot(d, right), dot(d, up), -dot(d, fwd)];
  };
  const viewDir = (d: V3): V3 => [dot(d, right), dot(d, up), -dot(d, fwd)];
  const px = (v: V3): [number, number] => [(v[0] / -v[2]) * FX + EYE_W / 2, (v[1] / -v[2]) * FY + EYE_H / 2];
  // The hole on screen: its outline at mid-slab.
  const outlinePx: [number, number][] = [];
  for (const p of hole.outline) {
    const v = view([hole.o[0] + hole.d[0] * p.u + hole.up[0] * p.v, hole.o[1] + hole.d[1] * p.u + hole.up[1] * p.v, hole.o[2] + hole.d[2] * p.u + hole.up[2] * p.v]);
    if (v[2] > -0.05) return false;
    outlinePx.push(px(v));
  }
  const gw = Math.ceil(EYE_W / STEP), gh = Math.ceil(EYE_H / STEP);
  const mask = new Uint8Array(gw * gh);
  let any = false;
  const minX = Math.max(0, Math.floor(Math.min(...outlinePx.map((p) => p[0])) / STEP)), maxX = Math.min(gw - 1, Math.floor(Math.max(...outlinePx.map((p) => p[0])) / STEP));
  const minY = Math.max(0, Math.floor(Math.min(...outlinePx.map((p) => p[1])) / STEP)), maxY = Math.min(gh - 1, Math.floor(Math.max(...outlinePx.map((p) => p[1])) / STEP));
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const sx = (x + 0.5) * STEP, sy = (y + 0.5) * STEP;
      let c = false;
      for (let i = 0, j = outlinePx.length - 1; i < outlinePx.length; j = i++) {
        const a = outlinePx[i]!, b = outlinePx[j]!;
        if (a[1] > sy !== b[1] > sy && sx < ((b[0] - a[0]) * (sy - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
      }
      if (c) {
        mask[y * gw + x] = 1;
        any = true;
      }
    }
  }
  if (!any) return false;
  const T = new Float32Array(gw * gh).fill(1);
  const toE = dot(sub(hole.o, eye), hole.n);
  // Front to back: the set is stored back to front.
  for (let k = n - 1; k >= 0; k--) {
    const f = k * FLOATS_PER_SPLAT;
    const c: V3 = [data[f]!, data[f + 1]!, data[f + 2]!];
    // The see-through clip: the line from the eye to the centre passes through the hole.
    const ce = sub(c, eye);
    const den = dot(ce, hole.n);
    if (Math.abs(den) < 1e-9) continue;
    const t = toE / den;
    if (!(t > 0 && t < 1)) continue;
    const hit: V3 = [eye[0] + ce[0] * t - hole.o[0], eye[1] + ce[1] * t - hole.o[1], eye[2] + ce[2] * t - hole.o[2]];
    if (!inOutline(hole.outline, dot(hit, hole.d), dot(hit, hole.up))) continue;
    const vc = view(c);
    const cw = -vc[2];
    if (cw <= 0 || Math.abs(vc[0] / TAN_X) > 1.4 * cw || Math.abs(vc[1] / TAN_Y) > 1.4 * cw) continue;
    // CutSplatMesh's kernel: R = view rotation x splat rotation.
    const qx = data[f + 4]!, qy = data[f + 5]!, qz = data[f + 6]!, qw = data[f + 7]!;
    const R: V3[] = [
      viewDir([1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy + qw * qz), 2 * (qx * qz - qw * qy)]),
      viewDir([2 * (qx * qy - qw * qz), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz + qw * qx)]),
      viewDir([2 * (qx * qz + qw * qy), 2 * (qy * qz - qw * qx), 1 - 2 * (qx * qx + qy * qy)]),
    ];
    const p: V3 = [dot(vc, R[0]!), dot(vc, R[1]!), dot(vc, R[2]!)];
    const sc: V3 = [data[f + 8]!, data[f + 9]!, data[f + 10]!];
    const add = (0.1 * dot(p, p)) / (FX * FY);
    const fs: V3 = [Math.sqrt(sc[0] * sc[0] + add), Math.sqrt(sc[1] * sc[1] + add), Math.sqrt(sc[2] * sc[2] + add)];
    const wh: V3 = [p[0] / fs[0], p[1] / fs[1], p[2] / fs[2]];
    const cl = Math.max(Math.hypot(wh[0], wh[1], wh[2]), 1e-6);
    let op = (data[f + 3]! * Math.hypot(p[0] * sc[1] * sc[2], p[1] * sc[2] * sc[0], p[2] * sc[0] * sc[1])) / (fs[0] * fs[1] * fs[2] * cl);
    if (!(cl > 1e-5 && op >= 0.0625)) continue;
    const nn: V3 = [wh[0] / cl, wh[1] / cl, wh[2] / cl];
    const sz = nn[2] > 0 ? 1 : -1;
    const v: V3 = [nn[0], nn[1], nn[2] + sz];
    const vv = dot(v, v);
    const lu: V3 = [fs[0] * ((2 * v[0] * v[0]) / vv - 1) * sz, fs[1] * ((2 * v[1] * v[0]) / vv) * sz, fs[2] * ((2 * v[2] * v[0]) / vv) * sz];
    const lw: V3 = [fs[0] * ((2 * v[0] * v[1]) / vv), fs[1] * ((2 * v[1] * v[1]) / vv - 1), fs[2] * ((2 * v[2] * v[1]) / vv)];
    const rot = (q: V3): V3 => [R[0]![0] * q[0] + R[1]![0] * q[1] + R[2]![0] * q[2], R[0]![1] * q[0] + R[1]![1] * q[1] + R[2]![1] * q[2], R[0]![2] * q[0] + R[1]![2] * q[1] + R[2]![2] * q[2]];
    const u = rot(lu), ww = rot(lw);
    const a2 = dot(u, u), b2 = dot(u, ww), d2 = dot(ww, ww);
    const ang = Math.abs(a2 - d2) + Math.abs(b2) > 1e-16 ? 0.5 * Math.atan2(2 * b2, a2 - d2) : 0;
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const kk = 9 - 9 / (255 * op);
    if (!(kk > 0 && cl * cl > kk)) continue;
    if (op < 0.2) op *= 1 - Math.min(1, Math.max(0, (cw - 5) / 4));
    if (op < 0.0625) continue;
    const e = Math.sqrt((kk * cl * cl) / (cl * cl - kk));
    const A: V3 = [(u[0] * ca + ww[0] * sa) * e, (u[1] * ca + ww[1] * sa) * e, (u[2] * ca + ww[2] * sa) * e];
    const B: V3 = [(-u[0] * sa + ww[0] * ca) * e, (-u[1] * sa + ww[1] * ca) * e, (-u[2] * sa + ww[2] * ca) * e];
    // Its quad on the coarse grid; each sample's alpha from the kernel.
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, behind = false;
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
      const q: V3 = [vc[0] + A[0] * sx + B[0] * sy, vc[1] + A[1] * sx + B[1] * sy, vc[2] + A[2] * sx + B[2] * sy];
      if (q[2] >= -0.01) behind = true;
      const s = px(q);
      x0 = Math.min(x0, s[0]);
      x1 = Math.max(x1, s[0]);
      y0 = Math.min(y0, s[1]);
      y1 = Math.max(y1, s[1]);
    }
    if (behind) continue;
    const gx0 = Math.max(minX, Math.floor(x0 / STEP)), gx1 = Math.min(maxX, Math.floor(x1 / STEP));
    const gy0 = Math.max(minY, Math.floor(y0 / STEP)), gy1 = Math.min(maxY, Math.floor(y1 / STEP));
    const nrm = cross(A, B), nd = dot(nrm, vc);
    const AA = dot(A, A), BB = dot(B, B), AB = dot(A, B), det = AA * BB - AB * AB;
    if (!(Math.abs(det) > 1e-18)) continue;
    let hitAny = false;
    let best = share[k]!;
    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const idx = gy * gw + gx;
        if (!mask[idx]) continue;
        const ray: V3 = [((gx + 0.5) * STEP - EYE_W / 2) / FX, ((gy + 0.5) * STEP - EYE_H / 2) / FY, -1];
        const rd = dot(nrm, ray);
        if (Math.abs(rd) < 1e-12) continue;
        const tt = nd / rd;
        if (!(tt > 0)) continue;
        const dx = ray[0] * tt - vc[0], dy = ray[1] * tt - vc[1], dz = ray[2] * tt - vc[2];
        const da = dx * A[0] + dy * A[1] + dz * A[2], db = dx * B[0] + dy * B[1] + dz * B[2];
        const x = (BB * da - AB * db) / det, y = (AA * db - AB * da) / det;
        if (x < -1 || x > 1 || y < -1 || y > 1) continue;
        const radial = (x * x + y * y) * e * e;
        const dd = radial / (1 + radial / (cl * cl));
        const al = op * (1 - dd / 9);
        if (al < 1 / 255) continue;
        hitAny = true;
        const wgt = T[idx]! * al;
        if (wgt > best) best = wgt;
        T[idx]! *= 1 - Math.min(al, 0.99);
      }
    }
    // Smaller than a sample: judged at its centre's sample.
    if (!hitAny) {
      const s = px(vc);
      const gx = Math.floor(s[0] / STEP), gy = Math.floor(s[1] / STEP);
      if (gx >= minX && gx <= maxX && gy >= minY && gy <= maxY && mask[gy * gw + gx]) {
        const idx = gy * gw + gx;
        best = Math.max(best, T[idx]! * op);
        T[idx]! *= 1 - Math.min(op, 0.99);
      }
    }
    share[k] = best;
  }
  return true;
}
