import type { DecodedSplats } from './hyperscapeSpz.js';
import { visibleSplats, type VisRegion, type VisWindow } from './splatVisibility.js';
import { addSh, shBasis } from './shBake.js';

/**
 * Turns a set of see-through cuts into GPU-ready data for the cut-out
 * renderer (CutSplatMesh):
 *
 * 1. which splats can show through the cuts from the given side (splatVisibility);
 * 2. each one's colour baked for the direction it is seen in through its hole
 *    (the view-dependent bands evaluated once, base colour kept unclamped);
 * 3. sorted back to front by distance from that hole, which is nearly the
 *    right order from anywhere you can look through it, so the renderer
 *    never sorts per frame;
 * 4. packed as four RGBA float texels per splat: centre + opacity, rotation
 *    (xyzw), scale, colour.
 */

/** Floats per splat in the packed data (four RGBA texels). */
export const FLOATS_PER_SPLAT = 16;

/** The packed, sorted, colour-baked data for these cuts. */
export function buildCutData(
  s: DecodedSplats,
  toPlan: number[],
  windows: VisWindow[],
  region: VisRegion,
): Float32Array {
  const keep = visibleSplats(s.centers, toPlan, windows, region, s.opacity);
  const n = keep.length;
  // Each hole's centre, in the splats' own frame (toPlan is rigid: its inverse is the transpose).
  const m = toPlan;
  const holes = windows.map((w) => {
    let u0 = Infinity,
      u1 = -Infinity,
      v0 = Infinity,
      v1 = -Infinity;
    for (const p of w.outline) {
      u0 = Math.min(u0, p.u);
      u1 = Math.max(u1, p.u);
      v0 = Math.min(v0, p.v);
      v1 = Math.max(v1, p.v);
    }
    const u = (u0 + u1) / 2,
      a = (w.b0 + w.b1) / 2;
    const px = w.ox + w.dx * u - w.dz * a - m[12]!;
    const py = (v0 + v1) / 2 - m[13]!;
    const pz = w.oz + w.dz * u + w.dx * a - m[14]!;
    return [
      m[0]! * px + m[1]! * py + m[2]! * pz,
      m[4]! * px + m[5]! * py + m[6]! * pz,
      m[8]! * px + m[9]! * py + m[10]! * pz,
    ] as const;
  });
  // Distance to the nearest hole: the one it is seen through.
  const dist = new Float32Array(n);
  const hole = new Uint8Array(n);
  for (let k = 0; k < n; k++) {
    const i = keep[k]! * 3;
    let best = Infinity;
    for (let h = 0; h < holes.length; h++) {
      const [hx, hy, hz] = holes[h]!;
      const dx = s.centers[i]! - hx,
        dy = s.centers[i + 1]! - hy,
        dz = s.centers[i + 2]! - hz;
      const d = dx * dx + dy * dy + dz * dz;
      if (d < best) {
        best = d;
        hole[k] = h;
      }
    }
    dist[k] = best;
  }
  // Back to front: farthest from its hole first.
  const order = Array.from({ length: n }, (_, k) => k).sort((a, b) => dist[b]! - dist[a]!);
  const out = new Float32Array(n * FLOATS_PER_SPLAT);
  const w = new Float64Array(15);
  const at = [0, 0, 0];
  for (let o = 0; o < n; o++) {
    const k = order[o]!;
    const i = keep[k]!;
    const c = i * 3,
      q = i * 4,
      f = o * FLOATS_PER_SPLAT;
    out[f] = s.centers[c]!;
    out[f + 1] = s.centers[c + 1]!;
    out[f + 2] = s.centers[c + 2]!;
    out[f + 3] = s.opacity[i]!;
    out[f + 4] = s.quats[q]!;
    out[f + 5] = s.quats[q + 1]!;
    out[f + 6] = s.quats[q + 2]!;
    out[f + 7] = s.quats[q + 3]!;
    out[f + 8] = s.scales[c]!;
    out[f + 9] = s.scales[c + 1]!;
    out[f + 10] = s.scales[c + 2]!;
    out[f + 12] = s.rgb[c]!;
    out[f + 13] = s.rgb[c + 1]!;
    out[f + 14] = s.rgb[c + 2]!;
    if (s.sh.length) {
      const [hx, hy, hz] = holes[hole[k]!]!;
      let dx = s.centers[c]! - hx,
        dy = s.centers[c + 1]! - hy,
        dz = s.centers[c + 2]! - hz;
      const len = Math.hypot(dx, dy, dz) || 1;
      dx /= len;
      dy /= len;
      dz /= len;
      shBasis(dx, dy, dz, w);
      at[0] = i * 9;
      at[1] = i * 15;
      at[2] = i * 21;
      addSh(out, f + 12, s.sh, at, w);
    }
    out[f + 12] = Math.max(0, out[f + 12]!);
    out[f + 13] = Math.max(0, out[f + 13]!);
    out[f + 14] = Math.max(0, out[f + 14]!);
  }
  return out;
}

import type { HiddenRegion } from './plan.js';
import { containsHiddenObjectSplat } from './hidden-regions.js';
import { INCH_M } from './units.js';
/** A bounded, fixed-order scan set with the hidden volumes removed. The shader
 * subsequently accepts only rays passing through a portal to a point behind it. */
export const HIDDEN_RADIUS_IN = 200;
export const HIDDEN_SPLAT_CAP = 150_000;
export const HIDDEN_SH_DEGREE = 0;
export function buildHiddenData(s: DecodedSplats, m: number[], regions: readonly HiddenRegion[]): Float32Array {
  const kept: number[] = [],
    dist: number[] = [],
    importance: number[] = [];
  for (let i = 0; i < s.count; i++) {
    if (s.opacity[i] < 0.035) continue;
    const k = i * 3,
      x = s.centers[k],
      y = s.centers[k + 1],
      z = s.centers[k + 2];
    const px = (m[0] * x + m[4] * y + m[8] * z + m[12]) / INCH_M,
      py = (m[2] * x + m[6] * y + m[10] * z + m[14]) / INCH_M,
      pz = (m[1] * x + m[5] * y + m[9] * z + m[13]) / INCH_M;
    if (regions.some((r) => containsHiddenObjectSplat(r, px, py, pz))) continue;
    let d = Infinity;
    for (const r of regions) d = Math.min(d, (px - r.x) ** 2 + (py - r.y) ** 2 + (pz - r.z - r.height / 2) ** 2);
    if (d > HIDDEN_RADIUS_IN ** 2) continue;
    // Approximate projected coverage (largest ellipse area) times opacity.
    // Prefer visible, nearby splats rather than uniformly skipping source indices.
    const a = s.scales[k],
      b = s.scales[k + 1],
      c = s.scales[k + 2];
    if (Math.max(a, b, c) > 0.6) continue;
    kept.push(i);
    dist.push(d);
    importance.push((s.opacity[i] * Math.min(0.04, Math.max(a * b, a * c, b * c))) / Math.max(d, 1));
  }
  const order = kept.map((_, i) => i);
  if (order.length > HIDDEN_SPLAT_CAP) {
    order.sort((a, b) => importance[b] - importance[a] || a - b);
    order.length = HIDDEN_SPLAT_CAP;
  }
  order.sort((a, b) => dist[b] - dist[a]);
  const out = new Float32Array(order.length * FLOATS_PER_SPLAT);
  for (let k = 0; k < order.length; k++) {
    const i = kept[order[k]],
      c = i * 3,
      q = i * 4,
      o = k * 16;
    out[o] = s.centers[c];
    out[o + 1] = s.centers[c + 1];
    out[o + 2] = s.centers[c + 2];
    out[o + 3] = s.opacity[i];
    out.set(s.quats.subarray(q, q + 4), o + 4);
    out.set(s.scales.subarray(c, c + 3), o + 8);
    out.set(s.rgb.subarray(c, c + 3), o + 12);
  }
  return out;
}

/** Uints a splat in the packed layout (two RGBA32UI texels, 32 bytes). */
export const PACKED_UINTS_PER_SPLAT = 8;

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
/** A number's half-float bits (round to nearest; overflow to infinity, tiny values to zero or subnormals). */
export function toHalf(x: number): number {
  f32[0] = x;
  const b = u32[0]!;
  const sign = (b >>> 16) & 0x8000;
  const exp = (b >>> 23) & 0xff;
  let mant = b & 0x7fffff;
  if (exp === 0xff) return sign | 0x7c00 | (mant ? 0x200 : 0);
  let e = exp - 127 + 15;
  if (e >= 0x1f) return sign | 0x7c00;
  if (e <= 0) {
    if (e < -10) return sign;
    mant = (mant | 0x800000) >>> (1 - e);
    return sign | ((mant + 0x1000) >>> 13);
  }
  const half = sign | (e << 10) | (mant >>> 13);
  // Round to nearest (a carry into the exponent is still the right value).
  return mant & 0x1000 ? half + 1 : half;
}

/**
 * The cut-out data (FLOATS_PER_SPLAT floats a splat) as two RGBA32UI texels
 * a splat, 32 bytes instead of 64: the centre's float bits, then halves for
 * opacity, scales, colour and the rotation's x, y, z (w >= 0 is rebuilt).
 */
export function packSplats(data: Float32Array, out = new Uint32Array((data.length / FLOATS_PER_SPLAT) * PACKED_UINTS_PER_SPLAT)): Uint32Array {
  const n = data.length / FLOATS_PER_SPLAT;
  const src = new Uint32Array(data.buffer, data.byteOffset, data.length);
  const pair = (a: number, b: number) => (toHalf(a) | (toHalf(b) << 16)) >>> 0;
  for (let i = 0; i < n; i++) {
    const f = i * FLOATS_PER_SPLAT, o = i * PACKED_UINTS_PER_SPLAT;
    out[o] = src[f]!;
    out[o + 1] = src[f + 1]!;
    out[o + 2] = src[f + 2]!;
    // A unit quaternion and its negative are the same turn: keep w >= 0 so it can be rebuilt.
    const flip = data[f + 7]! < 0 ? -1 : 1;
    out[o + 3] = pair(data[f + 3]!, data[f + 8]!);
    out[o + 4] = pair(data[f + 9]!, data[f + 10]!);
    out[o + 5] = pair(data[f + 12]!, data[f + 13]!);
    out[o + 6] = pair(data[f + 14]!, flip * data[f + 4]!);
    out[o + 7] = pair(flip * data[f + 5]!, flip * data[f + 6]!);
  }
  return out;
}
