/**
 * Which photo-scan splats can ever be seen through the see-through cuts.
 *
 * A cut is a hole through a wall (a slab between two faces), and you can
 * only stand inside the basement (the viewer region: the real walls'
 * footprint at eye heights). A splat beyond the wall can show only if a line
 * from some eye position in that region reaches it through the hole on both
 * faces. Everything else (your own room, the other walls, the floor and
 * ceiling away from the hole) never shows, so it needn't be drawn, sorted
 * or clip-tested every frame.
 *
 * The test is conservative (it may keep a few splats that never show, never
 * drops one that can): the eye region's vertices are projected from the
 * splat onto each face, and the bounding box of those projections (which
 * contains everything the region sees through that plane) must overlap the
 * hole's box (on the face nearest the splat), widened by the splats' own size. Both sides of each wall are
 * tested, so walking through to the far side still shows your own room.
 *
 * Pure: plain arrays in, splat indices out (runs on a worker).
 */

/** A cut in plan-space meters (as the reveal clip): wall frame, slab across it, outline (u along, v up). */
export interface VisWindow {
  ox: number;
  oz: number;
  dx: number;
  dz: number;
  b0: number;
  b1: number;
  /** The wall's own faces (inside b0..b1), when known: the opening a line from an eye passes through. */
  a0?: number;
  a1?: number;
  outline: { u: number; v: number }[];
  /**
   * Only eyes on this side: +1 where across > b1, -1 where across < b0 (the
   * splats kept are then on the other side). Unset: eyes on either side.
   */
  eyeSide?: 1 | -1;
  /**
   * Where eyes can be for this cut (the room on its eye side), instead of the
   * whole basement. Sound for eyes further away too: any line from another
   * room to the hole crosses this room on the way.
   */
  eyeRegion?: VisRegion;
}

/** The RayQuadratic kernel never draws a splat whose peak opacity is below this (its cutoff is 0.0625, less 8-bit rounding). */
export const NEVER_DRAWN_OPACITY = 0.06;

/** Which side of a cut's wall a point (plan-space meters) is on: the side whose set to show. */
export function eyeSideOf(w: VisWindow, x: number, z: number): 1 | -1 {
  const a = (x - w.ox) * -w.dz + (z - w.oz) * w.dx;
  return a >= (w.b0 + w.b1) / 2 ? 1 : -1;
}

/** Where eyes can be, plan-space meters (x, z horizontal; y up). */
export interface VisRegion {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

/** A splat's centre this close to the hole's edge may still put pixels in it, meters. */
export const SPLAT_MARGIN_M = 0.15;

/** A cut you can walk into: starts this near the floor, is at least this tall and wide, meters. */
export const WALK_FLOOR_M = 0.3;
export const WALK_HEIGHT_M = 1.7;
export const WALK_WIDTH_M = 0.5;

/** Eye heights: kneeling to tall, meters. */
export const EYE_MIN_Y = 0.7;
export const EYE_MAX_Y = 2.1;

interface Side {
  /** Eye-region vertices on this side, in the wall frame: [u, a, y] triples. */
  verts: Float64Array;
  /** The face on the splat's side, and the one on the eyes' side: lines from the eyes pass the hole at both. */
  farFace: number;
  nearFace: number;
  /** Eyes standing in the hole itself (a doorway, a removed wall): [u, a, y] box corners; only the far face counts for them. */
  inHole: Float64Array;
  /** +1: eyes at a > b1, splats at a < b0; -1 the reverse. */
  sign: 1 | -1;
}

/** The eye region's part on one side of a wall plane, as polyhedron vertices (box corners kept, edges cut at the plane). */
function sideVerts(w: VisWindow, r: VisRegion, sign: 1 | -1): Float64Array {
  const nx = -w.dz, nz = w.dx;
  // Eyes on this side of the wall (beyond its eye-side face).
  const plane = sign > 0 ? w.b1 : w.b0;
  const corners: [number, number, number][] = [];
  for (const x of [r.minX, r.maxX]) for (const y of [r.minY, r.maxY]) for (const z of [r.minZ, r.maxZ]) corners.push([x, y, z]);
  const across = (p: [number, number, number]) => (p[0] - w.ox) * nx + (p[2] - w.oz) * nz;
  const inSide = (a: number) => (sign > 0 ? a >= plane : a <= plane);
  const out: number[] = [];
  const push = (p: [number, number, number]) => {
    const u = (p[0] - w.ox) * w.dx + (p[2] - w.oz) * w.dz;
    out.push(u, across(p), p[1]);
  };
  for (const c of corners) if (inSide(across(c))) push(c);
  // Box edges (corners differing in one coordinate) crossing the plane.
  for (let i = 0; i < 8; i++) {
    for (let j = i + 1; j < 8; j++) {
      const d = (i ^ j);
      if (d !== 1 && d !== 2 && d !== 4) continue;
      const ai = across(corners[i]!), aj = across(corners[j]!);
      if ((ai - plane) * (aj - plane) >= 0) continue;
      const t = (plane - ai) / (aj - ai);
      const a = corners[i]!, b = corners[j]!;
      push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])]);
    }
  }
  return new Float64Array(out);
}

function prepare(w: VisWindow, r: VisRegion): { sides: Side[]; box: [number, number, number, number] } {
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const p of w.outline) {
    u0 = Math.min(u0, p.u);
    u1 = Math.max(u1, p.u);
    v0 = Math.min(v0, p.v);
    v1 = Math.max(v1, p.v);
  }
  // Standing in the hole: only one you can walk into (from the floor, door-tall and wide), at eye heights.
  const walkable = v0 <= WALK_FLOOR_M && v1 >= WALK_HEIGHT_M && u1 - u0 >= WALK_WIDTH_M;
  const y0 = Math.max(v0, r.minY), y1 = Math.min(v1, r.maxY);
  const inHole: number[] = [];
  if (walkable && y1 > y0) for (const u of [u0, u1]) for (const a of [w.b0, w.b1]) for (const y of [y0, y1]) inHole.push(u, a, y);
  const sides: Side[] = [];
  for (const sign of [1, -1] as const) {
    if (w.eyeSide !== undefined && w.eyeSide !== sign) continue;
    const verts = sideVerts(w, r, sign);
    sides.push({ verts, sign, farFace: sign > 0 ? w.b0 : w.b1, nearFace: sign > 0 ? w.b1 : w.b0, inHole: new Float64Array(inHole) });
  }
  return { sides, box: [u0 - SPLAT_MARGIN_M, u1 + SPLAT_MARGIN_M, v0 - SPLAT_MARGIN_M, v1 + SPLAT_MARGIN_M] };
}

/** Whether the eye vertices, seen from the splat at (u, a, y), land in the box on the plane `across = face`. */
function seesThrough(verts: Float64Array, u: number, a: number, y: number, face: number, box: [number, number, number, number]): boolean {
  let lo = Infinity, hi = -Infinity, ylo = Infinity, yhi = -Infinity;
  for (let k = 0; k < verts.length; k += 3) {
    const t = (face - a) / (verts[k + 1]! - a);
    const pu = u + t * (verts[k]! - u);
    const py = y + t * (verts[k + 2]! - y);
    if (pu < lo) lo = pu;
    if (pu > hi) hi = pu;
    if (py < ylo) ylo = py;
    if (py > yhi) yhi = py;
  }
  return hi >= box[0] && lo <= box[1] && yhi >= box[2] && ylo <= box[3];
}

/**
 * Indices of the splats that may show through any window. `centers` are xyz
 * per splat in the splat's own frame; `toPlan` is its 4x4 (column-major) to
 * plan-space meters.
 */
export function visibleSplats(centers: Float32Array, toPlan: ArrayLike<number>, windows: VisWindow[], region: VisRegion, opacity?: Float32Array): Uint32Array {
  const n = centers.length / 3;
  const prepared = windows.map((w) => ({ w, ...prepare(w, w.eyeRegion ?? region) }));
  const out = new Uint32Array(n);
  let count = 0;
  const m = toPlan;
  for (let i = 0; i < n; i++) {
    // Too faint to ever be drawn: not worth a slot.
    if (opacity && opacity[i]! < NEVER_DRAWN_OPACITY) continue;
    const lx = centers[i * 3]!, ly = centers[i * 3 + 1]!, lz = centers[i * 3 + 2]!;
    const x = m[0]! * lx + m[4]! * ly + m[8]! * lz + m[12]!;
    const y = m[1]! * lx + m[5]! * ly + m[9]! * lz + m[13]!;
    const z = m[2]! * lx + m[6]! * ly + m[10]! * lz + m[14]!;
    for (const { w, sides, box } of prepared) {
      const a = (x - w.ox) * -w.dz + (z - w.oz) * w.dx;
      let keep = false;
      for (const s of sides) {
        // The splat must be beyond the far face, on the side away from these eyes.
        if (s.sign > 0 ? a >= w.b0 : a <= w.b1) continue;
        const u = (x - w.ox) * w.dx + (z - w.oz) * w.dz;
        // Lines from the splat through the hole on the far face, carried on to the near face, cut with the hole there:
        // the window every line that clears both faces passes. The eyes' projection onto the near face must reach it.
        const k = (s.nearFace - a) / (s.farFace - a);
        const both: [number, number, number, number] = [
          Math.max(box[0], u + (box[0] - u) * k),
          Math.min(box[1], u + (box[1] - u) * k),
          Math.max(box[2], y + (box[2] - y) * k),
          Math.min(box[3], y + (box[3] - y) * k),
        ];
        const fromRoom = s.verts.length > 0 && both[0] <= both[1] && both[2] <= both[3] && seesThrough(s.verts, u, a, y, s.nearFace, both);
        if (fromRoom || (s.inHole.length > 0 && seesThrough(s.inHole, u, a, y, s.farFace, box))) {
          keep = true;
          break;
        }
      }
      if (keep) {
        out[count++] = i;
        break;
      }
    }
  }
  return out.slice(0, count);
}
