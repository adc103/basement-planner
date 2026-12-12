import { fixtureSoffits } from './fixtures.js';
import type { Vec2 } from './geom2d.js';
import { formatLength } from './units.js';
import { add, norm, perp, scale, sub } from './geom2d.js';
import type { Plan, Room, Soffit } from './plan.js';
import type { CeilingType } from './plan.js';
import { centroid, pointInPolygon } from './poly.js';

/** Drywall hung on the joists lowers the ceiling by its thickness, inches. */
export const DRYWALL_IN = 0.5;
/** A drop ceiling grid hangs at least this far below the joists, inches. */
export const DROP_BELOW_JOISTS_IN = 4;
/** ...and this far below the lowest duct or beam it passes under, inches. */
export const DROP_BELOW_DUCT_IN = 2;
/** Finished heights under this are flagged (a common minimum for living space; check local code). */
export const HEADROOM_MIN_IN = 84;
/** Width given to a soffit pointed out along a duct, until changed. */
export const SOFFIT_WIDTH_IN = 16;

export interface CeilingInfo {
  type: CeilingType;
  /** Finished ceiling height (open: the joists), inches; null when the joists were never measured. */
  height: number | null;
  /** Lowest point overhead: a duct, beam or soffit in the room, or the ceiling itself. */
  lowest: number | null;
  /** Ducts and beams in this room (with drop ceilings they are hidden above the grid). */
  soffits: Soffit[];
  /** True when a drop ceiling passes under every duct, so no soffits need building. */
  ductsHidden: boolean;
  /** Finished height or lowest point under the minimum. */
  lowWarning: boolean;
}

/** Soffit footprint from a center line and width (plan inches). */
export function soffitPoly(a: Vec2, b: Vec2, width: number): Vec2[] {
  const n = scale(perp(norm(sub(b, a))), width / 2);
  return [add(a, n), add(b, n), sub(b, n), sub(a, n)];
}

/** Soffits that sit over a room: their middle is inside its outline. */
export function soffitsIn(plan: Plan, outline: Vec2[] | null): Soffit[] {
  if (!outline) return fixtureSoffits(plan);
  return fixtureSoffits(plan).filter((s) => pointInPolygon(centroid(s.poly), outline));
}

/**
 * What a room's ceiling will be and how much headroom is left. Everything is
 * measured from the real structure: the joist underside and the ducts and
 * beams pointed out under it. Nothing is invented: an open ceiling is simply
 * the real joists.
 */
export function ceilingFor(plan: Plan, room: Room | null, outline: Vec2[] | null): CeilingInfo {
  const type = room?.ceilingType ?? plan.settings.ceilingType;
  const joists = plan.settings.joistHeight;
  const soffits = soffitsIn(plan, outline);
  const lowestDuct = soffits.length ? Math.min(...soffits.map((s) => s.bottom)) : null;
  let height: number | null = null;
  let lowest: number | null = null;
  let ductsHidden = false;
  if (type === 'open') {
    height = joists;
    lowest = min(joists, lowestDuct);
  } else if (type === 'drywall') {
    height = room?.ceilingHeight ?? (joists !== null ? joists - DRYWALL_IN : null);
    lowest = min(height, lowestDuct !== null ? lowestDuct - DRYWALL_IN : null);
  } else {
    height = room?.ceilingHeight ?? dropHeight(joists, lowestDuct);
    ductsHidden = height !== null && (lowestDuct === null || height <= lowestDuct - DROP_BELOW_DUCT_IN);
    const exposed = soffits.filter((s) => height !== null && s.bottom - DROP_BELOW_DUCT_IN < height);
    lowest = min(height, exposed.length ? Math.min(...exposed.map((s) => s.bottom)) : null);
  }
  return { type, height, lowest, soffits, ductsHidden, lowWarning: lowest !== null && lowest < HEADROOM_MIN_IN };
}

/** Where a drop ceiling goes by default: clear of the joists and under the lowest duct. */
export function dropHeight(joists: number | null, lowestDuct: number | null): number | null {
  if (joists === null && lowestDuct === null) return null;
  const options = [joists !== null ? joists - DROP_BELOW_JOISTS_IN : Infinity, lowestDuct !== null ? lowestDuct - DROP_BELOW_DUCT_IN : Infinity];
  return Math.floor(Math.min(...options));
}

function min(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.min(a, b);
}

/**
 * Drop-ceiling grid lines inside a room outline (plan inches): main runners
 * every `stepV` across and cross tees every `stepU`, along the room's axis.
 * Each line is clipped to the outline (works for L-shaped rooms too).
 */
export function gridSegments(poly: Vec2[], axisAngle: number, stepU = 24, stepV = 48): [Vec2, Vec2][] {
  const out: [Vec2, Vec2][] = [];
  if (poly.length < 3) return out;
  const c = Math.cos(axisAngle);
  const s = Math.sin(axisAngle);
  const toLocal = (p: Vec2) => ({ x: p.x * c + p.y * s, y: -p.x * s + p.y * c });
  const toPlan = (p: Vec2) => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c });
  const local = poly.map(toLocal);
  const xs = local.map((p) => p.x);
  const ys = local.map((p) => p.y);
  const lines = (axis: 'x' | 'y', step: number) => {
    const vals = axis === 'x' ? xs : ys;
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    // Start half a step in, so the border tiles are even on both sides.
    const span = hi - lo;
    const first = lo + ((span % step) / 2 || step);
    for (let v = first; v < hi - 0.5; v += step) {
      const hits: number[] = [];
      for (let i = 0; i < local.length; i++) {
        const p = local[i];
        const q = local[(i + 1) % local.length];
        const pv = axis === 'x' ? p.x : p.y;
        const qv = axis === 'x' ? q.x : q.y;
        if ((pv <= v && qv > v) || (qv <= v && pv > v)) {
          const t = (v - pv) / (qv - pv);
          hits.push(axis === 'x' ? p.y + (q.y - p.y) * t : p.x + (q.x - p.x) * t);
        }
      }
      hits.sort((a, b) => a - b);
      for (let i = 0; i + 1 < hits.length; i += 2) {
        const a = axis === 'x' ? { x: v, y: hits[i] } : { x: hits[i], y: v };
        const b = axis === 'x' ? { x: v, y: hits[i + 1] } : { x: hits[i + 1], y: v };
        out.push([toPlan(a), toPlan(b)]);
      }
    }
  };
  lines('x', stepU);
  lines('y', stepV);
  return out;
}

/** One line for the room panel: the finished height and what limits headroom. */
export function ceilingSummary(c: CeilingInfo, measured: boolean): string {
  const ft = (v: number) => formatLength(Math.round(v * 4) / 4);
  if (!measured && c.height === null) return 'Ceiling: measure the joists first (Setup, then Ceiling joists).';
  const parts: string[] = [];
  if (c.type === 'open') parts.push(c.height !== null ? `Open joists at ${ft(c.height)}` : 'Open joists');
  else if (c.type === 'drywall') parts.push(c.height !== null ? `Drywall at ${ft(c.height)}` : 'Drywall');
  else parts.push(c.height !== null ? `Drop ceiling at ${ft(c.height)}` : 'Drop ceiling');
  if (c.type === 'drop' && c.soffits.length && c.ductsHidden) parts.push('ducts hidden above it');
  else if (c.lowest !== null && c.height !== null && c.lowest < c.height - 0.01) parts.push(`${ft(c.lowest)} under ${c.type === 'open' ? 'the duct' : 'the soffit'}`);
  if (c.lowWarning) parts.push('under 7 ft, check your local code');
  return `${parts.join(', ')}.`;
}
