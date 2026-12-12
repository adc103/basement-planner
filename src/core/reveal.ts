import { wallEnds } from './ops.js';
import { CUTOUT_DEFAULT_COLOR, type Plan, type Wall } from './plan.js';

/**
 * Places where the plan takes away real structure, so the photo scan should
 * show what is behind: a real wall marked to be removed, a new door or
 * opening cut into a real wall, and a cut-out of any shape drawn on one.
 *
 * Each is an outline on the wall's face, pushed through the wall's thickness:
 * u inches along the wall from its node a, v inches up from the floor.
 */
export interface RevealShape {
  /** What made it, for labels and tests. */
  why: 'removed' | 'opening' | 'cutout';
  /** The plan item it comes from: the removed wall, the door or opening, or the cut-out. */
  id: string;
  wallId: string;
  /** Wall's node a on the floor plan, inches, and the wall's direction, radians. */
  ax: number;
  ay: number;
  angle: number;
  /** Through the wall, inches (traced thickness plus slack on both sides). */
  depth: number;
  /** The wall's thickness was entered by hand (the scan's best face stays, the other follows it). */
  manual: boolean;
  color?: string;
  outline: { u: number; v: number }[];
}

/**
 * Real walls are traced on the face you can see, and their true thickness is
 * a guess, so a reveal reaches this far past the traced thickness on each side.
 * It hides the wall's own surface in the scan without eating the room beyond.
 */
export const REVEAL_SLACK_IN = 2;

export function isRealWall(w: Wall): boolean {
  return w.kind === 'existing';
}

const rect = (u0: number, u1: number, v0: number, v1: number) => [
  { u: u0, v: v0 },
  { u: u1, v: v0 },
  { u: u1, v: v1 },
  { u: u0, v: v1 },
];

export function revealShapes(plan: Plan): RevealShape[] {
  const out: RevealShape[] = [];
  for (const w of plan.walls) {
    if (!isRealWall(w)) continue;
    let ends: { a: { x: number; y: number }; b: { x: number; y: number } };
    try {
      ends = wallEnds(plan, w);
    } catch {
      continue;
    }
    const len = Math.hypot(ends.b.x - ends.a.x, ends.b.y - ends.a.y);
    if (len < 1) continue;
    const base = { wallId: w.id, ax: ends.a.x, ay: ends.a.y, angle: Math.atan2(ends.b.y - ends.a.y, ends.b.x - ends.a.x), depth: w.thickness + 2 * REVEAL_SLACK_IN, manual: w.thicknessFrom === 'manual' };
    if (w.demolish) {
      // The whole wall goes; its doors and cut-outs go with it.
      out.push({ ...base, id: w.id, why: 'removed', outline: rect(0, len, 0, w.height) });
      continue;
    }
    for (const o of plan.openings) {
      if (o.wallId !== w.id || o.kind !== 'new') continue;
      const from = Math.max(0, o.offset - o.width / 2);
      const to = Math.min(len, o.offset + o.width / 2);
      const top = Math.min(o.sill + o.height, w.height);
      if (to - from < 1 || top - o.sill < 1) continue;
      out.push({ ...base, id: o.id, why: 'opening', outline: rect(from, to, o.sill, top) });
    }
    for (const c of plan.cutouts) {
      if (c.wallId !== w.id) continue;
      out.push({ ...base, id: c.id, why: 'cutout', color: c.color ?? CUTOUT_DEFAULT_COLOR, outline: c.points.map((p) => ({ u: p.u, v: p.v })) });
    }
  }
  return out;
}

/** Bounding box of an outline. */
export function outlineBounds(outline: { u: number; v: number }[]): { u0: number; u1: number; v0: number; v1: number } {
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const p of outline) {
    u0 = Math.min(u0, p.u);
    u1 = Math.max(u1, p.u);
    v0 = Math.min(v0, p.v);
    v1 = Math.max(v1, p.v);
  }
  return { u0, u1, v0, v1 };
}

/** The outline counter-clockwise (u right, v up), so a prism built from it faces outward. */
export function ccw(outline: { u: number; v: number }[]): { u: number; v: number }[] {
  let a = 0;
  for (let i = 0; i < outline.length; i++) {
    const p = outline[i]!;
    const q = outline[(i + 1) % outline.length]!;
    a += p.u * q.v - q.u * p.v;
  }
  return a < 0 ? [...outline].reverse() : outline;
}

/**
 * The slab of wall a cut takes away, as offsets across the wall (meters,
 * along the wall's left normal: + is the side the plan's left normal points
 * to), and whether the scan has anything beyond it on each side.
 */
export interface WallBand {
  /** Back and front of the slab: everything between is the wall (and what hangs on it). */
  b0: number;
  b1: number;
  /** True when the scan's own surfaces set the slab (false: the modelled thickness). */
  measured: boolean;
  /** The scan has surfaces beyond the slab on the - side / the + side, in front of the cut. */
  behindNeg: boolean;
  behindPos: boolean;
}

/** How far from a traced wall face the scan's surfaces still count as that wall (frames, trim), meters. */
export const BAND_REACH_M = 0.2;
/** Splats sit on and a little off the surfaces they show: the slab reaches this far past a measured face, meters. */
export const BAND_MARGIN_M = 0.04;

/**
 * Work out the slab a cut removes from the scan's own wall surfaces near the
 * cut (triangles, world meters, xyz per corner), so a wall thicker than
 * modelled, a picture frame or a slightly misplaced scan is still taken away.
 * Only surfaces facing roughly along the wall's normal count, wherever they
 * overlap the cut (big triangles included). Falls back to the modelled
 * thickness where the scan has nothing there. `extra` widens both sides (an
 * adjustable allowance, meters).
 *
 * The wall frame: `o` is the wall's node a on the floor, `d` its unit
 * direction (both world x, z), `n` its left normal; the outline is in inches
 * on the wall face (u along d, v up).
 */
export function wallBand(
  tris: Float32Array | null,
  o: { x: number; z: number },
  d: { x: number; z: number },
  outline: { u: number; v: number }[],
  modeledHalfM: number,
  extraM = 0,
): WallBand {
  const IN = 0.0254;
  const n = { x: -d.z, z: d.x };
  const b = outlineBounds(outline);
  const u0 = b.u0 * IN - 0.05, u1 = b.u1 * IN + 0.05, v0 = b.v0 * IN - 0.05, v1 = b.v1 * IN + 0.05;
  const reach = modeledHalfM + BAND_REACH_M;
  let lo = Infinity, hi = -Infinity, count = 0;
  let behindNeg = false, behindPos = false;
  if (tris) {
    for (let i = 0; i + 8 < tris.length; i += 9) {
      let tu0 = Infinity, tu1 = -Infinity, tv0 = Infinity, tv1 = -Infinity, across = 0;
      for (let k = 0; k < 9; k += 3) {
        const rx = tris[i + k]! - o.x;
        const rz = tris[i + k + 2]! - o.z;
        const u = rx * d.x + rz * d.z;
        const y = tris[i + k + 1]!;
        tu0 = Math.min(tu0, u), tu1 = Math.max(tu1, u), tv0 = Math.min(tv0, y), tv1 = Math.max(tv1, y);
        across += (rx * n.x + rz * n.z) / 3;
      }
      // Facing along the normal (parallel to the wall)?
      const ex = tris[i + 3]! - tris[i]!, ey = tris[i + 4]! - tris[i + 1]!, ez = tris[i + 5]! - tris[i + 2]!;
      const fx = tris[i + 6]! - tris[i]!, fy = tris[i + 7]! - tris[i + 1]!, fz = tris[i + 8]! - tris[i + 2]!;
      const nx = ey * fz - ez * fy, ny = ez * fx - ex * fz, nz = ex * fy - ey * fx;
      const len = Math.hypot(nx, ny, nz);
      if (!len || Math.abs((nx * n.x + nz * n.z) / len) < 0.8) continue;
      if (Math.abs(across) <= reach) {
        if (tu1 < u0 || tu0 > u1 || tv1 < v0 || tv0 > v1) continue;
        count++;
        lo = Math.min(lo, across);
        hi = Math.max(hi, across);
      } else if (tu1 > u0 - 1 && tu0 < u1 + 1 && tv1 > v0 - 1 && tv0 < v1 + 1 && Math.abs(across) < 8) {
        // Something beyond the slab, roughly in front of the cut.
        if (across < 0) behindNeg = true;
        else behindPos = true;
      }
    }
  }
  const measured = count > 0;
  // Never thinner than the model says (the scan may only have seen one face).
  const b0 = Math.min(-modeledHalfM, measured ? lo - BAND_MARGIN_M : -modeledHalfM - 2 * IN) - extraM;
  const b1 = Math.max(modeledHalfM, measured ? hi + BAND_MARGIN_M : modeledHalfM + 2 * IN) + extraM;
  return { b0, b1, measured, behindNeg, behindPos };
}

/** The two faces of a wall at a cut, across the wall (meters, as WallBand), and how each was found. */
export interface WallFaces {
  f0: number;
  f1: number;
  /** Which faces the scan showed: both, only the - face or the + face, or none (the plan's thickness). */
  seen: 'both' | 'neg' | 'pos' | 'none';
}

/** How far around the cut the scan's wall surfaces count towards finding its faces, meters. */
export const FACE_AREA_MARGIN_M = 0.4;
/** A wall is this thick at most, and its two faces at least this far apart, meters. */
const FACE_MIN_SEP_M = 0.05;
const FACE_MAX_SEP_M = 0.45;

/**
 * The wall's two faces near a cut, from the scan: where the most flat,
 * wall-facing surface lies across the wall. A picture frame or trim is a
 * small surface a little in front of a face and does not move it (the
 * nearest and farthest surfaces would). With only one face seen, the other
 * is the wall's thickness behind it; with a thickness you entered, the face
 * the scan saw best stays put and the other follows the thickness.
 * Same frame as wallBand; `thicknessM` is the plan's thickness.
 */
export function wallFaces(
  tris: Float32Array | null,
  o: { x: number; z: number },
  d: { x: number; z: number },
  outline: { u: number; v: number }[],
  thicknessM: number,
  manual = false,
): WallFaces {
  const IN = 0.0254;
  const n = { x: -d.z, z: d.x };
  const b = outlineBounds(outline);
  const m = FACE_AREA_MARGIN_M;
  const u0 = b.u0 * IN - m, u1 = b.u1 * IN + m, v0 = b.v0 * IN - m, v1 = b.v1 * IN + m;
  const reach = thicknessM / 2 + BAND_REACH_M + 0.1;
  const BIN = 0.01;
  const bins = Math.ceil((2 * reach) / BIN);
  const hist = new Float64Array(bins);
  if (tris) {
    for (let i = 0; i + 8 < tris.length; i += 9) {
      const ex = tris[i + 3]! - tris[i]!, ey = tris[i + 4]! - tris[i + 1]!, ez = tris[i + 5]! - tris[i + 2]!;
      const fx = tris[i + 6]! - tris[i]!, fy = tris[i + 7]! - tris[i + 1]!, fz = tris[i + 8]! - tris[i + 2]!;
      const nx = ey * fz - ez * fy, ny = ez * fx - ex * fz, nz = ex * fy - ey * fx;
      const len = Math.hypot(nx, ny, nz);
      if (!len || Math.abs((nx * n.x + nz * n.z) / len) < 0.9) continue;
      let across = 0, tu0 = Infinity, tu1 = -Infinity, tv0 = Infinity, tv1 = -Infinity;
      for (let k = 0; k < 9; k += 3) {
        const rx = tris[i + k]! - o.x, rz = tris[i + k + 2]! - o.z;
        const u = rx * d.x + rz * d.z, y = tris[i + k + 1]!;
        across += (rx * n.x + rz * n.z) / 3;
        tu0 = Math.min(tu0, u), tu1 = Math.max(tu1, u), tv0 = Math.min(tv0, y), tv1 = Math.max(tv1, y);
      }
      if (Math.abs(across) > reach) continue;
      // Counted by how much of it lies around the cut (a big triangle mostly elsewhere counts little).
      const ou = Math.min(tu1, u1) - Math.max(tu0, u0), ov = Math.min(tv1, v1) - Math.max(tv0, v0);
      if (ou <= 0 || ov <= 0) continue;
      const share = (ou / Math.max(1e-6, tu1 - tu0)) * (ov / Math.max(1e-6, tv1 - tv0));
      hist[Math.min(bins - 1, Math.floor((across + reach) / BIN))]! += (len / 2) * share;
    }
  }
  // Smoothed over 3 cm, then the peaks: surfaces of some size at one depth.
  const sm = hist.map((_, i) => (hist[i - 1] ?? 0) + hist[i]! + (hist[i + 1] ?? 0));
  const top = Math.max(0, ...sm);
  const peaks: { at: number; w: number }[] = [];
  for (let i = 0; i < bins; i++) {
    if (sm[i]! < top * 0.1 || sm[i]! < (sm[i - 1] ?? 0) || sm[i]! < (sm[i + 1] ?? 0) || sm[i] === sm[i - 1]) continue;
    peaks.push({ at: -reach + (i + 0.5) * BIN, w: sm[i]! });
  }
  const fromModel = (): WallFaces => ({ f0: -thicknessM / 2, f1: thicknessM / 2, seen: 'none' });
  if (!top || !peaks.length) return fromModel();
  // Two faces: the pair a wall's thickness apart with the most surface on its weaker side.
  let pair: [{ at: number; w: number }, { at: number; w: number }] | null = null;
  for (const p of peaks) {
    for (const q of peaks) {
      const sep = q.at - p.at;
      if (sep < FACE_MIN_SEP_M || sep > FACE_MAX_SEP_M) continue;
      if (q.w < top * 0.2 || p.w < top * 0.2) continue;
      if (!pair || Math.min(p.w, q.w) > Math.min(pair[0].w, pair[1].w)) pair = [p, q];
    }
  }
  if (pair && !manual) return { f0: pair[0].at, f1: pair[1].at, seen: 'both' };
  // One face known (the best seen): the other is the thickness behind it, away from the plan's line.
  const best = pair ? (pair[0].w >= pair[1].w ? pair[0] : pair[1]) : peaks.reduce((a, c) => (c.w > a.w ? c : a));
  const neg = pair ? best === pair[0] : best.at < 0;
  return neg ? { f0: best.at, f1: best.at + thicknessM, seen: pair ? 'both' : 'neg' } : { f0: best.at - thicknessM, f1: best.at, seen: pair ? 'both' : 'pos' };
}
