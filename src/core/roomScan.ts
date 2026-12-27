import { furniture, reconcileFurniture } from './physical-memory.js';
import { boxFixture, rectFixture, type Fixture, type Plan } from './plan.js';
import { attachWallItems, isWallArtLabel, type ScanItem } from './wallItems.js';
import { add, dist, intersectLines, norm, scale, sub, type Vec2 } from './geom2d.js';
import { convexHull, minimumAreaRectangleYaw } from './poly.js';

export interface P3 {
  x: number;
  y: number;
  z: number;
}

export interface ScanPlane {
  /** Semantic label from the headset's room setup ('wall', 'floor', 'ceiling', ...). */
  label: string;
  /** Polygon points (any 3D space; `toPlan` maps them). */
  points: P3[];
  /** Optional inward normal from the XR plane pose. */
  normal?: P3;
}

export interface ScanOpening {
  type: 'door' | 'window';
  /** Distance from wall end a to the opening's center, inches. */
  offset: number;
  width: number;
  height: number;
  sill: number;
}

export interface ScanWall {
  a: Vec2;
  b: Vec2;
  /** Inches: measured between the two faces of a shared wall, else the foundation default. */
  thickness?: number;
  openings?: ScanOpening[];
  /** True when both faces were seen (thickness measured). */
  bothFaces?: boolean;
  /** A point just off the seen face (one face seen), so the plan knows which side is real. */
  seenSide?: Vec2;
}

export interface ScanResult {
  /** Existing wall centerlines, plan inches. */
  walls: ScanWall[];
  /** Floor and ceiling heights in the plan root's local meters, if seen. */
  floorY: number | null;
  ceilingY: number | null;
}

/** Corners closer than this (inches) are joined at their line intersection. */
const JOIN = 18;

/**
 * Turn detected room planes into existing-wall centerlines.
 * `toPlan` maps a point to plan inches plus its height (meters) in the plan root.
 */
export function wallsFromScan(
  planes: ScanPlane[],
  toPlan: (w: P3) => { p: Vec2; y: number },
  foundationThickness: number,
): ScanResult {
  let floorY: number | null = null;
  let ceilingY: number | null = null;
  const faces: Array<{ a: Vec2; b: Vec2; normal?: Vec2 }> = [];
  const floors: Vec2[][] = [];
  const frames: Array<{ door: boolean; a: Vec2; b: Vec2; lo: number; hi: number }> = [];

  const farthest = (pts: Array<{ p: Vec2 }>) => {
    let best = 0;
    let a = pts[0].p;
    let b = pts[0].p;
    for (let i = 0; i < pts.length; i++)
      for (let j = i + 1; j < pts.length; j++) {
        const d = dist(pts[i].p, pts[j].p);
        if (d > best) [best, a, b] = [d, pts[i].p, pts[j].p];
      }
    return { a, b, len: best };
  };

  for (const pl of planes) {
    const label = pl.label.toLowerCase();
    const pts = pl.points.map(toPlan);
    if (!pts.length) continue;
    const meanY = pts.reduce((s2, q) => s2 + q.y, 0) / pts.length;
    if (label === 'floor') {
      floorY = floorY === null ? meanY : Math.min(floorY, meanY);
      if (pts.length >= 3) floors.push(pts.map((q) => q.p));
    } else if (label === 'ceiling') {
      ceilingY = ceilingY === null ? meanY : Math.max(ceilingY, meanY);
    } else if (label === 'wall') {
      // Horizontal extent of the wall: the furthest pair of points in plan.
      const f = farthest(pts);
      if (f.len >= 12) {
        const projected = pl.normal ? sub(toPlan(pl.normal).p, toPlan({ x: 0, y: 0, z: 0 }).p) : undefined;
        const normal = projected && Math.hypot(projected.x, projected.y) > 1e-6 ? norm(projected) : undefined;
        if (normal) {
          // The pose defines the plane orientation. Project its measured extent
          // onto the horizontal tangent instead of inferring direction from a
          // potentially tilted polygon's diagonal. Translation cancels above.
          const tangent = { x: -normal.y, y: normal.x };
          let lo = Infinity,
            hi = -Infinity,
            offset = 0;
          for (const q of pts) {
            const u = q.p.x * tangent.x + q.p.y * tangent.y;
            lo = Math.min(lo, u);
            hi = Math.max(hi, u);
            offset += q.p.x * normal.x + q.p.y * normal.y;
          }
          offset /= pts.length;
          const point = (u: number) => add(scale(tangent, u), scale(normal, offset));
          if (hi - lo >= 12) faces.push({ a: point(lo), b: point(hi), normal });
        } else faces.push({ a: f.a, b: f.b });
      }
    } else if (label.startsWith('door') || label.startsWith('window')) {
      const f = farthest(pts);
      const ys = pts.map((q) => q.y);
      if (f.len >= 12)
        frames.push({ door: label.startsWith('door'), a: f.a, b: f.b, lo: Math.min(...ys), hi: Math.max(...ys) });
    }
  }

  if (!faces.length) return { walls: [], floorY, ceilingY };

  // Which side of each face is the room: the side with a scanned floor in front of it
  // (Space Setup can hold several rooms), else the side facing the middle of everything.
  const inside = (pt: Vec2, poly: Vec2[]) => {
    let c = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i];
      const b = poly[j];
      if (a.y > pt.y !== b.y > pt.y && pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x) c = !c;
    }
    return c;
  };
  const center = faces.reduce((acc, f) => add(acc, scale(add(f.a, f.b), 0.5 / faces.length)), { x: 0, y: 0 });
  const half = foundationThickness / 2;
  const sides = faces.map((f) => {
    const d = norm(sub(f.b, f.a));
    let n = { x: -d.y, y: d.x }; // points into the room
    const mid = scale(add(f.a, f.b), 0.5);
    // This face's room: the floor outline with an edge running along the face
    // (outlines are rough and can overlap the room next door, so probing for
    // "any floor" isn't enough). The room is on the side where that outline is.
    let room: Vec2[] | null = null;
    let roomD = 12;
    for (const poly of floors) {
      for (let k = 0; k < poly.length; k++) {
        const p0 = poly[k];
        const p1 = poly[(k + 1) % poly.length];
        const L = dist(p0, p1);
        if (L < 1) continue;
        const e = scale(sub(p1, p0), 1 / L);
        if (Math.abs(e.x * d.y - e.y * d.x) > 0.17) continue;
        const t = (mid.x - p0.x) * e.x + (mid.y - p0.y) * e.y;
        if (t < -6 || t > L + 6) continue;
        const off = Math.abs((mid.x - p0.x) * -e.y + (mid.y - p0.y) * e.x);
        if (off < roomD) [roomD, room] = [off, poly];
      }
    }
    const front = room ? inside(add(mid, scale(n, 18)), room) : floors.some((p) => inside(add(mid, scale(n, 18)), p));
    const back = room ? inside(add(mid, scale(n, -18)), room) : floors.some((p) => inside(add(mid, scale(n, -18)), p));
    // An oriented WebXR normal is authoritative, even when the floor overlaps both sides.
    const orientation = f.normal ? f.normal.x * n.x + f.normal.y * n.y : 0;
    if (Math.abs(orientation) > 0.5) {
      if (orientation < 0) n = scale(n, -1);
    } else if (back && !front) n = scale(n, -1);
    else if (front === back) {
      const toward = sub(center, mid);
      if (toward.x * n.x + toward.y * n.y < 0) n = scale(n, -1);
    }
    return { ...f, d, n, mid };
  });

  // Two faces back to back, a few inches apart (one room on each side), are the two
  // sides of one wall: its thickness is measured, not assumed.
  const used = new Set<number>();
  const lines: Array<Line> = [];
  for (let i = 0; i < sides.length; i++) {
    if (used.has(i)) continue;
    const f = sides[i];
    let mate = -1;
    let gapBest = Infinity;
    for (let j = 0; j < sides.length; j++) {
      if (j === i || used.has(j)) continue;
      const g = sides[j];
      if (Math.abs(f.d.x * g.d.y - f.d.y * g.d.x) > 0.1) continue;
      if (f.n.x * g.n.x + f.n.y * g.n.y > -0.9) continue; // must face away from each other
      const gap = -((g.mid.x - f.mid.x) * f.n.x + (g.mid.y - f.mid.y) * f.n.y); // g behind f
      if (gap < 2.5 || gap > 10) continue;
      const ta = (g.a.x - f.a.x) * f.d.x + (g.a.y - f.a.y) * f.d.y;
      const tb = (g.b.x - f.a.x) * f.d.x + (g.b.y - f.a.y) * f.d.y;
      const L = dist(f.a, f.b);
      const ov = Math.min(L, Math.max(ta, tb)) - Math.max(0, Math.min(ta, tb));
      if (ov < 0.4 * Math.min(L, dist(g.a, g.b))) continue;
      if (gap < gapBest) [gapBest, mate] = [gap, j];
    }
    if (mate >= 0) {
      used.add(i);
      used.add(mate);
      const g = sides[mate];
      const ta = (g.a.x - f.a.x) * f.d.x + (g.a.y - f.a.y) * f.d.y;
      const tb = (g.b.x - f.a.x) * f.d.x + (g.b.y - f.a.y) * f.d.y;
      const t0 = Math.min(0, ta, tb);
      const t1 = Math.max(dist(f.a, f.b), ta, tb);
      const base = add(f.a, scale(f.n, -gapBest / 2));
      lines.push({
        a: add(base, scale(f.d, t0)),
        b: add(base, scale(f.d, t1)),
        d: f.d,
        thickness: Math.round(gapBest * 4) / 4,
        bothFaces: true,
      });
    }
  }
  // Single faces: push back by half the foundation thickness, away from the room,
  // so the wall's inside face stays where the headset saw the real wall.
  sides.forEach((f, i) => {
    if (used.has(i)) return;
    lines.push({
      a: add(f.a, scale(f.n, -half)),
      b: add(f.b, scale(f.n, -half)),
      d: f.d,
      thickness: foundationThickness,
      seenNormal: f.n,
    });
  });

  // Join neighbouring walls at their true corner (line intersection).
  const joined = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    for (const endI of ['a', 'b'] as const) {
      for (let j = i + 1; j < lines.length; j++) {
        for (const endJ of ['a', 'b'] as const) {
          const pi = lines[i][endI];
          const pj = lines[j][endJ];
          if (dist(pi, pj) > JOIN) continue;
          const x = intersectLines({ p: lines[i].a, d: lines[i].d }, { p: lines[j].a, d: lines[j].d });
          if (x && dist(x, pi) < JOIN * 1.5 && dist(x, pj) < JOIN * 1.5) {
            lines[i][endI] = x;
            lines[j][endJ] = x;
            joined.add(`${i}${endI}`).add(`${j}${endJ}`);
          } else if (!x && Math.abs((pj.x - pi.x) * -lines[i].d.y + (pj.y - pi.y) * lines[i].d.x) < 0.05) {
            // Parallel faces on different lines must not move sideways: doing
            // so displaces the measured room-facing surface. Only collinear
            // segments can share a midpoint.
            const m = scale(add(pi, pj), 0.5);
            lines[i][endI] = m;
            lines[j][endJ] = m;
            joined.add(`${i}${endI}`).add(`${j}${endJ}`);
          }
        }
      }
    }
  }

  // T-junctions: a wall that stops short of (or runs a little into) the middle
  // of another meets that wall's centre line there, and the through-wall is
  // split at the joint so both share it. Endpoint matching alone misses these.
  const tees = teeJoins(lines, joined);

  // Door and window frames onto the wall they sit in.
  const walls: ScanWall[] = tees.map((l) => {
    const mid = scale(add(l.a, l.b), 0.5);
    return {
      a: l.a,
      b: l.b,
      thickness: l.thickness,
      openings: [],
      ...(l.bothFaces ? { bothFaces: true } : {}),
      ...(l.seenNormal ? { seenSide: add(mid, scale(l.seenNormal, l.thickness / 2 + 1)) } : {}),
    };
  });
  const y0 = floorY ?? 0;
  for (const fr of frames) {
    const mid = scale(add(fr.a, fr.b), 0.5);
    const fd = norm(sub(fr.b, fr.a));
    let best: ScanWall | null = null;
    let bestOff = Infinity;
    for (const w of walls) {
      const d = norm(sub(w.b, w.a));
      if (Math.abs(d.x * fd.y - d.y * fd.x) > 0.17) continue;
      const off = Math.abs((mid.x - w.a.x) * -d.y + (mid.y - w.a.y) * d.x);
      const t = (mid.x - w.a.x) * d.x + (mid.y - w.a.y) * d.y;
      if (off > (w.thickness ?? foundationThickness) / 2 + 8 || t < 0 || t > dist(w.a, w.b)) continue;
      if (off < bestOff) [bestOff, best] = [off, w];
    }
    if (!best) continue;
    const d = norm(sub(best.b, best.a));
    const width = Math.round(dist(fr.a, fr.b) * 4) / 4;
    const sill = Math.max(0, Math.round(((fr.lo - y0) / 0.0254) * 4) / 4);
    const height = Math.round(((fr.hi - fr.lo) / 0.0254) * 4) / 4;
    const door = fr.door || sill < 6;
    best.openings!.push({
      type: door ? 'door' : 'window',
      offset: (mid.x - best.a.x) * d.x + (mid.y - best.a.y) * d.y,
      width,
      height: door ? height + sill : height,
      sill: door ? 0 : sill,
    });
  }
  return { walls, floorY, ceilingY };
}

type Line = { a: Vec2; b: Vec2; d: Vec2; thickness: number; bothFaces?: boolean; seenNormal?: Vec2 };

/**
 * Snap free wall ends onto the middle of a nearby wall (a T-junction) and split
 * that wall there. An end counts when it lies within JOIN of the other wall's
 * centre line (plus half its thickness, as Space Setup traces faces), between
 * its ends, and the two walls cross at more than 30 degrees.
 */
export function teeJoins(lines: Line[], joined: Set<string>): Line[] {
  // Joints as points, not distances along the host: another tee may still
  // move the host's ends, and a distance from its old start would land wrong.
  const cuts = new Map<number, Vec2[]>();
  for (let i = 0; i < lines.length; i++) {
    for (const end of ['a', 'b'] as const) {
      if (joined.has(`${i}${end}`)) continue;
      const p = lines[i][end];
      const other = end === 'a' ? lines[i].b : lines[i].a;
      let best: { j: number; x: Vec2; t: number; gap: number } | null = null;
      for (let j = 0; j < lines.length; j++) {
        if (j === i) continue;
        const L = lines[j];
        const len = dist(L.a, L.b);
        if (Math.abs(lines[i].d.x * L.d.y - lines[i].d.y * L.d.x) < 0.5) continue; // under 30 degrees
        const gap = Math.abs((p.x - L.a.x) * -L.d.y + (p.y - L.a.y) * L.d.x);
        if (gap > JOIN + L.thickness / 2) continue;
        const x = intersectLines({ p: lines[i].a, d: lines[i].d }, { p: L.a, d: L.d });
        if (!x) continue;
        const t = (x.x - L.a.x) * L.d.x + (x.y - L.a.y) * L.d.y;
        // Strictly inside the other wall: its ends are corners, handled above.
        if (t < 6 || t > len - 6) continue;
        // A short overshoot inside the host thickness is a T. If an arm
        // continues past the host's far face, it is a genuine crossing; keep
        // it for the crossing pass instead of erasing that fourth segment.
        const fromEnd = sub(x, p),
          towardOther = sub(other, p);
        const advance = fromEnd.x * towardOther.x + fromEnd.y * towardOther.y;
        if (advance > 0 && gap > L.thickness / 2 + 1e-6) continue;
        // The end moves along its own wall, never past the other end.
        if (dist(x, other) < 6 || dist(x, p) > JOIN + L.thickness / 2 || advance > dist(p, other) ** 2) continue;
        if (!best || gap < best.gap) best = { j, x, t, gap };
      }
      if (!best) continue;
      lines[i][end] = best.x;
      cuts.set(best.j, [...(cuts.get(best.j) ?? []), best.x]);
    }
  }
  // Split both hosts at an interior crossing, sharing the exact same point.
  for (let i = 0; i < lines.length; i++)
    for (let j = i + 1; j < lines.length; j++) {
      const a = lines[i],
        b = lines[j];
      const x = intersectLines({ p: a.a, d: a.d }, { p: b.a, d: b.d });
      if (!x) continue;
      const ta = (x.x - a.a.x) * a.d.x + (x.y - a.a.y) * a.d.y;
      const tb = (x.x - b.a.x) * b.d.x + (x.y - b.a.y) * b.d.y;
      if (ta <= 1 || ta >= dist(a.a, a.b) - 1 || tb <= 1 || tb >= dist(b.a, b.b) - 1) continue;
      cuts.set(i, [...(cuts.get(i) ?? []), x]);
      cuts.set(j, [...(cuts.get(j) ?? []), x]);
    }
  const out: Line[] = [];
  lines.forEach((l, j) => {
    // Split at each joint, ordered along the host as it now is; the joint
    // point itself is the shared end (the branch already ends exactly there).
    const along = (x: Vec2) => (x.x - l.a.x) * l.d.x + (x.y - l.a.y) * l.d.y;
    const len = along(l.b);
    const xs = (cuts.get(j) ?? [])
      .filter((x) => along(x) > 1 && along(x) < len - 1)
      .sort((p, q) => along(p) - along(q));
    let start = l.a;
    for (const x of xs) {
      if (dist(x, start) < 1) continue;
      out.push({ ...l, a: start, b: x });
      start = x;
    }
    out.push({ ...l, a: start, b: l.b });
  });
  return out;
}

export interface ScanBox {
  label: string;
  /** The 8 corners of the object's bounding box. */
  corners: P3[];
}

const NOT_OBSTACLES = new Set([
  '',
  'global mesh',
  'wall',
  'floor',
  'ceiling',
  'door frame',
  'window frame',
  'wall art',
  'invisible wall face',
]);

/** Space Setup objects (storage, tables, "other"...) -> obstacle footprints in plan inches. */
export function obstaclesFromScan(
  boxes: ScanBox[],
  toPlan: (w: P3) => { p: Vec2; y: number },
  floorY: number,
): Array<{ label: string; poly: Vec2[]; height: number; source: 'scan' }> {
  const out: Array<{ label: string; poly: Vec2[]; height: number; source: 'scan' }> = [];
  for (const b of boxes) {
    const label = b.label.toLowerCase();
    if (NOT_OBSTACLES.has(label)) continue;
    const pts = b.corners.map(toPlan);
    const poly = convexHull(pts.map((q) => q.p));
    if (poly.length < 3) continue;
    const top = Math.max(...pts.map((q) => q.y));
    const height = (top - floorY) / 0.0254;
    if (height < 1) continue;
    const xs = poly.map((p) => p.x);
    const ys = poly.map((p) => p.y);
    if (Math.max(...xs) - Math.min(...xs) > 240 || Math.max(...ys) - Math.min(...ys) > 240) continue; // >20 ft: not an object
    out.push({ label: b.label || 'object', poly, height, source: 'scan' });
  }
  return out;
}

/** Short fingerprint of a scan so an unchanged room isn't re-imported. */
export function scanSignature(walls: Array<{ a: Vec2; b: Vec2 }>, obstacles: Array<{ poly: Vec2[] }>): string {
  const r = (v: number) => Math.round(v / 3);
  const parts = [
    ...walls.map((w) => [r(w.a.x), r(w.a.y), r(w.b.x), r(w.b.y)].join(',')),
    ...obstacles.map((o) => o.poly.map((p) => `${r(p.x)},${r(p.y)}`).join(';')),
  ].sort();
  let h = 5381;
  const str = parts.join('|');
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  return `${walls.length}w${obstacles.length}o:${(h >>> 0).toString(36)}`;
}

/** Space Setup labels for fixtures. Room boundaries and openings are handled separately. */
export function fixtureCategory(label: string): string | null {
  const category = label
    .trim()
    .toLowerCase()
    .replace(/[_ -]+/g, ' ');
  if (isWallArtLabel(category) || category === 'screen') return category === 'screen' ? 'screen' : 'wall art';
  return /^(storage|couch|sofa|table|chair|desk|bed|shelf|cabinet|furniture|other furniture|other|lamp|plant|wall mounted appliance|door frame|stairs|column)$/.test(
    category,
  ) && category !== 'door frame'
    ? category
    : null;
}

export function fixturesFromScan(plan: Plan, items: ScanItem[]): Fixture[] {
  const fixtures = new Map<string, Fixture>();
  for (const item of items) {
    const category = fixtureCategory(item.label);
    if (!category || item.corners.length < 3) continue;
    const xs = item.corners.map((c) => c.p.x),
      ys = item.corners.map((c) => c.p.y),
      zs = item.corners.map((c) => c.z);
    const z = Math.max(0, Math.min(...zs));
    const height = Math.max(...zs) - z;
    const key = [
      category,
      ...[Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys), z, height].map((v) => Math.round(v)),
    ].join(':');
    const id = 'scan-fixture:' + key;
    const wallItem = category === 'wall art' || category === 'screen' ? attachWallItems(plan, [item])[0] : undefined;
    let fixture: Fixture;
    if (wallItem) {
      fixture = rectFixture({ ...wallItem, id, label: category });
    } else {
      const poly = convexHull(item.corners.map((c) => c.p));
      if (poly.length < 3 || height < 1) continue;
      fixture = boxFixture(
        { id, category, label: category, kind: 'real', source: 'scan', locked: false },
        poly,
        z,
        height,
        minimumAreaRectangleYaw(poly),
      );
    }
    fixtures.set(key, { ...fixture, scanKey: key });
  }
  return [...fixtures.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function reconcileScanFixtures(plan: Plan, detected: Fixture[]): Fixture[] {
  const previous=plan.fixtures.filter(furniture);
  const objects=reconcileFurniture(previous.length?previous:plan.roomMemory?.objects??[],
    detected.filter(furniture),plan.settings.ignoredScanFixtures);
  const kept = plan.fixtures.filter((f) => !furniture(f) && (f.source !== 'scan' || f.locked));
  const retained = new Set(kept.map((f) => f.scanKey));
  const ignored = new Set(plan.settings.ignoredScanFixtures);
  return [...kept, ...objects, ...detected.filter((f) => !furniture(f) && !retained.has(f.scanKey) && f.scanKey && !ignored.has(f.scanKey))];
}
