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
export function buildCutData(s: DecodedSplats, toPlan: number[], windows: VisWindow[], region: VisRegion): Float32Array {
  const keep = visibleSplats(s.centers, toPlan, windows, region, s.opacity);
  const n = keep.length;
  // Each hole's centre, in the splats' own frame (toPlan is rigid: its inverse is the transpose).
  const m = toPlan;
  const holes = windows.map((w) => {
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const p of w.outline) {
      u0 = Math.min(u0, p.u);
      u1 = Math.max(u1, p.u);
      v0 = Math.min(v0, p.v);
      v1 = Math.max(v1, p.v);
    }
    const u = (u0 + u1) / 2, a = (w.b0 + w.b1) / 2;
    const px = w.ox + w.dx * u - w.dz * a - m[12]!;
    const py = (v0 + v1) / 2 - m[13]!;
    const pz = w.oz + w.dz * u + w.dx * a - m[14]!;
    return [m[0]! * px + m[1]! * py + m[2]! * pz, m[4]! * px + m[5]! * py + m[6]! * pz, m[8]! * px + m[9]! * py + m[10]! * pz] as const;
  });
  // Distance to the nearest hole: the one it is seen through.
  const dist = new Float32Array(n);
  const hole = new Uint8Array(n);
  for (let k = 0; k < n; k++) {
    const i = keep[k]! * 3;
    let best = Infinity;
    for (let h = 0; h < holes.length; h++) {
      const [hx, hy, hz] = holes[h]!;
      const dx = s.centers[i]! - hx, dy = s.centers[i + 1]! - hy, dz = s.centers[i + 2]! - hz;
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
    const c = i * 3, q = i * 4, f = o * FLOATS_PER_SPLAT;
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
      let dx = s.centers[c]! - hx, dy = s.centers[c + 1]! - hy, dz = s.centers[c + 2]! - hz;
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
