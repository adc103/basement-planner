import { fixtureBoxes } from './fixtures.js';
import {
  add,
  dist,
  fromAngle,
  intersectLines,
  norm,
  perp,
  projectOnLine,
  projectOnSegment,
  rotate,
  scale,
  sub,
  type Line,
  type Vec2,
} from './geom2d.js';
import { wallEnds } from './ops.js';
import type { Plan } from './plan.js';

/**
 * SketchUp-style inference snapping in plan space (inches).
 *
 * Priority: endpoints > midpoints > guide intersections > on-wall points >
 * single guide lines > grid. Every snap reports the guide lines that produced
 * it so the XR layer can draw them.
 */

export type SnapKind =
  | 'endpoint'
  | 'midpoint'
  | 'intersection'
  | 'edge'
  | 'angle'
  | 'extension'
  | 'perpendicular'
  | 'follow'
  | 'grid'
  | 'free';

export interface GuideLine {
  line: Line;
  kind: 'angle' | 'extension' | 'perpendicular' | 'follow';
  /** Where the guide originates (for drawing a dashed segment). */
  origin: Vec2;
}

export interface SnapResult {
  point: Vec2;
  kind: SnapKind;
  guides: GuideLine[];
  /** Id of the node/wall snapped to, if any. */
  targetId?: string;
}

export interface SnapOptions {
  /** Snap radius in inches (the XR layer derives this from viewing distance). */
  tolerance: number;
  /** Chain start: the last placed point while drawing. */
  from?: Vec2;
  /** Primary axis of the room, radians in plan space. */
  axisAngle: number;
  angleStepDeg: number;
  grid: number;
  /** Thickness of the wall being drawn (for foundation-follow offsets). */
  drawThickness: number;
  /** Gap between a new wall and the foundation it follows. */
  foundationGap: number;
  /** Turn all snapping off (still rounds to 1/4"). */
  disabled?: boolean;
  /** Max number of nearby nodes to build extension guides from. */
  maxGuideNodes?: number;
  /** Ignore this node and its walls (the corner being dragged). */
  excludeNodeId?: string;
  /** Use floor and wall guides without snapping to fixture edges or corners. */
  ignoreFixtures?: boolean;
  /** Points the user hovered recently (SketchUp-style inference): guides run through them. */
  acquired?: Vec2[];
  /** More points to give angle guides from, like from: a dragged corner's other neighbours. */
  alsoFrom?: Vec2[];
}

export const defaultSnapOptions: SnapOptions = {
  tolerance: 3,
  axisAngle: 0,
  angleStepDeg: 45,
  grid: 1,
  drawThickness: 4.5,
  foundationGap: 1,
};

const PRIORITY: Record<SnapKind, number> = {
  endpoint: 0,
  midpoint: 1,
  intersection: 2,
  edge: 3,
  follow: 4,
  angle: 5,
  perpendicular: 5,
  extension: 6,
  grid: 7,
  free: 8,
};

export function snapPriority(kind: SnapKind): number {
  return PRIORITY[kind];
}

function roundTo(v: number, step: number): number {
  return Math.round(v / step) * step;
}

/**
 * A wall length along a guide: whole grid steps, but pulled to a whole foot
 * (within 3/4 of the snap tolerance) or half foot (a quarter) when close, as
 * CAD tools favour round numbers. Pointing from across a room is a few inches
 * off; nobody means 9' 10".
 */
export function stickyLength(t: number, grid: number, tol: number): number {
  const sign = Math.sign(t) || 1;
  const a = Math.abs(t);
  const foot = Math.round(a / 12) * 12;
  if (foot > 0 && Math.abs(a - foot) <= Math.max(1, tol * 0.75)) return sign * foot;
  const half = Math.round(a / 6) * 6;
  if (half > 0 && Math.abs(a - half) <= Math.max(0.75, tol * 0.25)) return sign * half;
  return sign * roundTo(a, grid);
}

/** Round a point to the grid in the room's axis frame. */
export function gridRound(p: Vec2, axisAngle: number, step: number, origin: Vec2 = { x: 0, y: 0 }): Vec2 {
  const local = rotate(sub(p, origin), -axisAngle);
  const r = { x: roundTo(local.x, step), y: roundTo(local.y, step) };
  return add(rotate(r, axisAngle), origin);
}

/** Build the candidate guide lines for this query. */
export function buildGuides(plan: Plan, p: Vec2, opts: SnapOptions): GuideLine[] {
  const guides: GuideLine[] = [];
  const axis = opts.axisAngle;
  const stepRad = (opts.angleStepDeg * Math.PI) / 180;

  // 1. Angle guides from the chain start (and any other anchors).
  for (const from of opts.from ? [opts.from, ...(opts.alsoFrom ?? [])] : (opts.alsoFrom ?? [])) {
    const angles = new Set<number>();
    const n = Math.round(Math.PI / stepRad);
    for (let k = 0; k < n; k++) angles.add(axis + k * stepRad);
    // Parallel / perpendicular to walls touching the chain start.
    for (const w of plan.walls) {
      const { a, b } = wallEnds(plan, w);
      if (dist(a, from) < 0.05 || dist(b, from) < 0.05) {
        const ang = Math.atan2(b.y - a.y, b.x - a.x);
        angles.add(ang);
        angles.add(ang + Math.PI / 2);
      }
    }
    for (const ang of dedupeAngles([...angles])) {
      guides.push({ line: { p: from, d: fromAngle(ang) }, kind: 'angle', origin: from });
    }
  }

  // 2. Extension guides through nearby nodes, along the axis and perpendicular.
  const maxNodes = opts.maxGuideNodes ?? 6;
  const nearNodes = [...plan.nodes]
    .map((nd) => ({ nd, d: Math.hypot(nd.x - p.x, nd.y - p.y) }))
    .sort((x, y) => x.d - y.d)
    .slice(0, maxNodes);
  const axisDir = fromAngle(axis);
  const axisPerp = perp(axisDir);
  for (const { nd } of nearNodes) {
    const np = { x: nd.x, y: nd.y };
    if (opts.from && dist(np, opts.from) < 0.05) continue; // covered by angle guides
    guides.push({ line: { p: np, d: axisDir }, kind: 'extension', origin: np });
    guides.push({ line: { p: np, d: axisPerp }, kind: 'extension', origin: np });
  }

  // 2b. Acquired points: axis, perpendicular and (from the chain start) aligned guides.
  for (const q of opts.acquired ?? []) {
    if (opts.from && dist(q, opts.from) < 0.05) continue;
    guides.push({ line: { p: q, d: axisDir }, kind: 'extension', origin: q });
    guides.push({ line: { p: q, d: axisPerp }, kind: 'extension', origin: q });
  }

  // 3. Wall extensions (collinear) and foundation-follow lines.
  for (const w of plan.walls) {
    const { a, b } = wallEnds(plan, w);
    const d = norm(sub(b, a));
    const near = projectOnSegment(p, a, b);
    const dNear = dist(near.point, p);
    if (dNear > 20 * 12) continue; // ignore walls more than 20 ft away
    const nearEnd = dist(p, a) < dist(p, b) ? a : b;
    guides.push({ line: { p: a, d }, kind: 'extension', origin: nearEnd });
    if (w.kind === 'existing') {
      const nrm = perp(d);
      const side = Math.sign((p.x - a.x) * nrm.x + (p.y - a.y) * nrm.y) || 1;
      const off = w.thickness / 2 + opts.foundationGap + opts.drawThickness / 2;
      const base = add(a, scale(nrm, side * off));
      guides.push({ line: { p: base, d }, kind: 'follow', origin: projectOnLine(p, { p: base, d }).point });
    }
  }
  return guides;
}

function dedupeAngles(angles: number[]): number[] {
  const out: number[] = [];
  for (const a of angles) {
    // Lines are undirected: compare modulo PI.
    const norm = ((a % Math.PI) + Math.PI) % Math.PI;
    if (!out.some((b) => {
      const diff = Math.abs(norm - b);
      return diff < 1e-3 || Math.abs(diff - Math.PI) < 1e-3;
    })) out.push(norm);
  }
  return out;
}

export function snap(fullPlan: Plan, raw: Vec2, opts: SnapOptions): SnapResult {
  const ex = opts.excludeNodeId;
  const plan: Plan = ex
    ? { ...fullPlan, nodes: fullPlan.nodes.filter((n) => n.id !== ex), walls: fullPlan.walls.filter((w) => w.a !== ex && w.b !== ex) }
    : fullPlan;
  if (opts.disabled) {
    return { point: gridRound(raw, opts.axisAngle, 0.25), kind: 'free', guides: [] };
  }
  const tol = opts.tolerance;

  // --- Point snaps (stickier than lines: corners are what you aim for) -----
  let best: SnapResult | null = null;
  let bestD = tol * 1.5;
  for (const n of plan.nodes) {
    const d = Math.hypot(n.x - raw.x, n.y - raw.y);
    if (d <= bestD) {
      bestD = d;
      best = { point: { x: n.x, y: n.y }, kind: 'endpoint', guides: [], targetId: n.id };
    }
  }
  if (best) return best;

  bestD = tol;
  for (const w of plan.walls) {
    const { a, b } = wallEnds(plan, w);
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const d = dist(mid, raw);
    if (d <= bestD) {
      bestD = d;
      best = { point: mid, kind: 'midpoint', guides: [], targetId: w.id };
    }
  }
  if (best) return best;

  // --- Guide lines ---------------------------------------------------------
  const guides = buildGuides(plan, raw, opts);
  const close = guides
    .map((g) => {
      let pr = projectOnLine(raw, g.line);
      // Angle guides are rays from the chain start in both directions: aim
      // each one toward the cursor (their stored angle is folded to 0..180°,
      // which once made the 90° guide work on one side only).
      if (g.kind === 'angle' && pr.t < 0) {
        g = { ...g, line: { p: g.line.p, d: scale(g.line.d, -1) } };
        pr = projectOnLine(raw, g.line);
      }
      return { g, pr, d: dist(pr.point, raw) };
    })
    .filter((c) => c.d <= tol);

  // Intersections between two close guides.
  let bestX: SnapResult | null = null;
  let bestXD = tol;
  for (let i = 0; i < close.length; i++) {
    for (let j = i + 1; j < close.length; j++) {
      const x = intersectLines(close[i].g.line, close[j].g.line);
      if (!x) continue;
      const d = dist(x, raw);
      if (d <= bestXD) {
        bestXD = d;
        bestX = { point: x, kind: 'intersection', guides: [close[i].g, close[j].g] };
      }
    }
  }

  // On-wall (edge) snaps, optionally refined by a guide crossing that wall.
  let bestE: SnapResult | null = null;
  let bestED = tol;
  for (const w of plan.walls) {
    const { a, b } = wallEnds(plan, w);
    const pr = projectOnSegment(raw, a, b);
    // Aiming anywhere on the wall's visible face counts as on the wall: the
    // corner goes to its centre line, so the new wall joins it (rooms close).
    // (Not while running along it: there the framing line just off it is the aim.)
    const wd0 = norm(sub(b, a));
    const run0 = opts.from ? sub(raw, opts.from) : null;
    const len0 = run0 ? Math.hypot(run0.x, run0.y) : 0;
    const along = !!run0 && len0 > 1 && Math.abs((run0.x * wd0.x + run0.y * wd0.y) / len0) >= Math.cos(Math.PI / 6);
    const d = Math.max(0, dist(pr.point, raw) - (along ? 0 : (w.thickness ?? 0) / 2));
    if (d > bestED) continue;
    bestED = d;
    let point = pr.point;
    let used: GuideLine[] = [];
    const wl: Line = { p: a, d: norm(sub(b, a)) };
    for (const c of close) {
      if (c.g.kind === 'extension' && Math.abs(c.g.line.d.x * wl.d.y - c.g.line.d.y * wl.d.x) < 1e-3) continue;
      const x = intersectLines(wl, c.g.line);
      if (x && dist(x, raw) <= tol + (along ? 0 : (w.thickness ?? 0) / 2)) {
        const onSeg = projectOnSegment(x, a, b);
        if (dist(onSeg.point, x) < 0.01) {
          point = x;
          used = [c.g];
          break;
        }
      }
    }
    bestE = { point, kind: 'edge', guides: used, targetId: w.id };
  }

  // Fixture corners can guide a layout, but a nearby wall must win so a
  // new partition actually joins the existing room boundary.
  const boxes = bestE || opts.ignoreFixtures ? [] : fixtureBoxes(plan);
  let cornerDistance = tol * 1.5;
  for (const box of boxes) for (const corner of box.poly) {
    const distance = dist(corner, raw);
    if (distance > cornerDistance) continue;
    cornerDistance = distance;
    best = { point: { ...corner }, kind: 'endpoint', guides: [], targetId: box.id };
  }
  if (best) return best;

  // Edges of scanned objects (furniture), only when no wall is in reach: a
  // corner near a wall belongs on the wall, not on the sofa in front of it.
  for (const o of boxes) {
    for (let i = 0; i < o.poly.length; i++) {
      const pr = projectOnSegment(raw, o.poly[i], o.poly[(i + 1) % o.poly.length]);
      const d = dist(pr.point, raw);
      if (d < bestED) {
        bestED = d;
        bestE = { point: pr.point, kind: 'edge', guides: [], targetId: o.id };
      }
    }
  }

  // Aiming on a wall's face means "end on this wall": that beats guide
  // crossings (such as the line that frames a new wall just off a real one).
  // So does running into a wall across it (not along it, where the framing line is the point).
  const hitWall = bestE ? plan.walls.find((w) => w.id === bestE?.targetId) : undefined;
  let across = false;
  if (hitWall && opts.from) {
    const { a, b } = wallEnds(plan, hitWall);
    const wd = norm(sub(b, a));
    const run = sub(raw, opts.from);
    const len = Math.hypot(run.x, run.y);
    across = len > 1 && Math.abs((run.x * wd.x + run.y * wd.y) / len) < Math.cos(Math.PI / 6);
  }
  const onFace = !!hitWall && (bestED === 0 || across);
  if (bestX && !onFace && (!bestE || bestXD <= bestED + 0.5)) return bestX;
  if (bestE) return bestE;

  if (close.length) {
    close.sort((p, q) => snapPriority(kindOf(p.g)) - snapPriority(kindOf(q.g)) || p.d - q.d);
    const c = close[0];
    // Round the distance along the guide to the grid.
    let point: Vec2;
    if (c.g.kind === 'angle') {
      // Length from the corner this guide comes from (the chain start, or another anchor).
      const t = stickyLength(c.pr.t, opts.grid, tol);
      point = add(c.g.line.p, scale(c.g.line.d, t));
    } else {
      const origin = c.g.origin;
      const t = roundTo(projectOnLine(raw, { p: origin, d: c.g.line.d }).t, opts.grid);
      point = add(origin, scale(c.g.line.d, t));
    }
    return { point, kind: kindOf(c.g), guides: [c.g] };
  }

  // --- Grid ---------------------------------------------------------------
  const origin = opts.from ?? (plan.nodes[0] ? { x: plan.nodes[0].x, y: plan.nodes[0].y } : { x: 0, y: 0 });
  if (opts.from) {
    // Drawing from a corner: each axis offset favours round feet, like lengths on guides.
    const c = Math.cos(opts.axisAngle);
    const s = Math.sin(opts.axisAngle);
    const dx = raw.x - origin.x;
    const dy = raw.y - origin.y;
    const u = stickyLength(dx * c + dy * s, opts.grid, tol);
    const v = stickyLength(-dx * s + dy * c, opts.grid, tol);
    return { point: { x: origin.x + u * c - v * s, y: origin.y + u * s + v * c }, kind: 'grid', guides: [] };
  }
  return { point: gridRound(raw, opts.axisAngle, opts.grid, origin), kind: 'grid', guides: [] };
}

function kindOf(g: GuideLine): SnapKind {
  return g.kind;
}

/**
 * Primary room axis: direction of the longest wall (existing walls preferred),
 * folded into [0, PI/2) so the axis and its perpendicular are equivalent.
 */
export function primaryAxis(plan: Plan): number {
  let bestLen = 0;
  let ang = 0;
  let haveExisting = false;
  for (const w of plan.walls) {
    const isExisting = w.kind === 'existing';
    if (haveExisting && !isExisting) continue;
    const { a, b } = wallEnds(plan, w);
    const l = dist(a, b);
    if ((isExisting && !haveExisting) || l > bestLen) {
      bestLen = l;
      ang = Math.atan2(b.y - a.y, b.x - a.x);
      haveExisting = haveExisting || isExisting;
    }
  }
  const q = Math.PI / 2;
  return ((ang % q) + q) % q;
}

/** Where a slid wall would line up: its new offset across, and the line it lines up with. */
export interface SlideSnap {
  across: number;
  guide: { p: Vec2; d: Vec2 } | null;
}

/**
 * Snap a wall slid across itself (offset in inches along its normal) so it
 * lines up with the room: its centre line through another corner, or either
 * face flush with a parallel wall's face. Whole inches otherwise.
 */
export function slideSnap(plan: Plan, wallId: string, start: { a: Vec2; b: Vec2; thickness: number }, across: number, tolerance: number): SlideSnap {
  const { a, b } = start;
  const d = norm(sub(b, a));
  const n = perp(d);
  const own = new Set<string>();
  const wall = plan.walls.find((w) => w.id === wallId);
  if (wall) {
    own.add(wall.a);
    own.add(wall.b);
  }
  let best: { across: number; miss: number; p: Vec2 } | null = null;
  const consider = (target: number, p: Vec2) => {
    const miss = Math.abs(target - across);
    if (miss <= tolerance && (!best || miss < best.miss)) best = { across: target, miss, p };
  };
  const offsetOf = (p: Vec2) => (p.x - a.x) * n.x + (p.y - a.y) * n.y;
  for (const nd of plan.nodes) {
    if (own.has(nd.id)) continue;
    consider(offsetOf(nd), { x: nd.x, y: nd.y });
  }
  for (const w of plan.walls) {
    if (w.id === wallId) continue;
    const e = wallEnds(plan, w);
    const wd = norm(sub(e.b, e.a));
    if (Math.abs(wd.x * n.x + wd.y * n.y) > 0.02) continue; // not parallel
    const c = offsetOf(e.a);
    // A wall on the same line (a neighbour): lining faces up with it only makes a jog.
    if (Math.abs(c) < (w.thickness + start.thickness) / 2 + 0.5) continue;
    for (const s1 of [-1, 1])
      for (const s2 of [-1, 1]) consider(c + (s2 * w.thickness) / 2 - (s1 * start.thickness) / 2, add(e.a, scale(n, (s2 * w.thickness) / 2)));
  }
  const hit = best as { across: number; p: Vec2 } | null;
  if (hit) return { across: Math.round(hit.across * 4) / 4, guide: { p: hit.p, d } };
  return { across: Math.round(across), guide: null };
}
