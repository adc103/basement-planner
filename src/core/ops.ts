import type { Draft } from 'immer';
import { soffitPoly } from './ceiling.js';
import { add, dist, distToSegment, dot, norm, projectOnSegment, scale, sub, type Vec2 } from './geom2d.js';
import { z } from 'zod';
import { FramingSchema, MarkerSchema, newId, type Cutout, ObstacleSchema, OpeningSchema, RoomSchema, SoffitSchema, WallSchema, type Evidence, type Measure, type Plan, type PlanNode, type Room, type Wall } from './plan.js';
import { EditBlocked } from './blocked.js';
export { EditBlocked };

/** Input shapes: schema defaults fill in anything left out. */
export type OpeningInput = Omit<z.input<typeof OpeningSchema>, 'id'>;
export type MarkerInput = Omit<z.input<typeof MarkerSchema>, 'id'>;
export type ObstacleInput = Omit<z.input<typeof ObstacleSchema>, 'id'>;

/** Things that read a plan work on both frozen plans and drafts. */
type AnyPlan = Plan | Draft<Plan>;

/** Points closer than this (inches) are the same node. */
export const NODE_MERGE_TOL = 0.05;

export function nodeById(plan: AnyPlan, id: string): PlanNode | undefined {
  return plan.nodes.find((n) => n.id === id);
}

export function wallById(plan: AnyPlan, id: string): Wall | undefined {
  return plan.walls.find((w) => w.id === id);
}

export function wallEnds(plan: AnyPlan, wall: Wall): { a: Vec2; b: Vec2 } {
  const a = nodeById(plan, wall.a);
  const b = nodeById(plan, wall.b);
  if (!a || !b) throw new Error(`wall ${wall.id} has missing nodes`);
  return { a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y } };
}

export function wallLength(plan: AnyPlan, wall: Wall): number {
  const { a, b } = wallEnds(plan, wall);
  return dist(a, b);
}

/**
 * Room to take off one end of a wall that runs into a real wall: half that
 * wall's thickness (more when it meets at an angle), so lengths read face to
 * face. `dir` points from the end into the wall. 0 when nothing real is there.
 */
function realWallAllowance(plan: AnyPlan, p: Vec2, dir: Vec2, self?: string): number {
  let best = 0;
  for (const w of plan.walls as Wall[]) {
    if (w.id === self || w.kind !== 'existing') continue;
    const { a, b } = wallEnds(plan, w);
    const pr = projectOnSegment(p, a, b);
    if (dist(pr.point, p) > 0.5) continue;
    const wd = norm(sub(b, a));
    const sin = Math.abs(wd.x * dir.y - wd.y * dir.x);
    if (sin < 0.2) continue; // running along it, not into it
    best = Math.max(best, w.thickness / 2 / sin);
  }
  return best;
}

/** Length between the faces of any real walls the ends run into (centre to centre otherwise). */
export function clearSpan(plan: AnyPlan, a: Vec2, b: Vec2, self?: string): number {
  const len = dist(a, b);
  if (len < 1e-6) return 0;
  const d = norm(sub(b, a));
  const back = { x: -d.x, y: -d.y };
  return Math.max(0, len - realWallAllowance(plan, a, back, self) - realWallAllowance(plan, b, d, self));
}

/** A wall's clear span (see clearSpan). */
export function wallClearLength(plan: AnyPlan, wall: Wall): number {
  const { a, b } = wallEnds(plan, wall);
  return wall.kind === 'existing' ? dist(a, b) : clearSpan(plan, a, b, wall.id);
}

export function wallsAtNode(plan: AnyPlan, nodeId: string): Wall[] {
  return plan.walls.filter((w) => w.a === nodeId || w.b === nodeId) as Wall[];
}

export function findNodeNear(plan: AnyPlan, p: Vec2, tol = NODE_MERGE_TOL): PlanNode | undefined {
  let best: PlanNode | undefined;
  let bestD = tol;
  for (const n of plan.nodes) {
    const d = Math.hypot(n.x - p.x, n.y - p.y);
    if (d <= bestD) {
      bestD = d;
      best = n as PlanNode;
    }
  }
  return best;
}

/** A wall whose interior (not the end nodes) passes within `tol` of p. */
export function findWallThrough(
  plan: AnyPlan,
  p: Vec2,
  tol = NODE_MERGE_TOL,
): { wall: Wall; t: number } | undefined {
  for (const w of plan.walls) {
    const { a, b } = wallEnds(plan, w as Wall);
    const pr = projectOnSegment(p, a, b);
    const l = dist(a, b);
    if (pr.t * l > tol && (1 - pr.t) * l > tol && dist(pr.point, p) <= tol) {
      return { wall: w as Wall, t: pr.t };
    }
  }
  return undefined;
}

/**
 * Split a wall at parameter t (0..1). Openings move to whichever half holds
 * their center. Returns the new node id.
 */
export function splitWall(d: Draft<Plan>, wallId: string, t: number): string {
  const w = d.walls.find((x) => x.id === wallId);
  if (!w) throw new Error(`no wall ${wallId}`);
  const { a, b } = wallEnds(d, w as Wall);
  const p = add(a, scale(sub(b, a), t));
  const node = { id: newId('n'), x: p.x, y: p.y };
  d.nodes.push(node);
  const total = dist(a, b);
  const cut = total * t;
  // A wall cannot meet another in the middle of a door or window.
  const inOpening = d.openings.find((o) => o.wallId === w.id && Math.abs(o.offset - cut) < o.width / 2 + OPENING_END_CLEARANCE);
  if (inOpening) throw new EditBlocked(`A wall cannot meet another in a ${inOpening.type} opening. End it beside the ${inOpening.type}.`);
  const second = {
    ...JSON.parse(JSON.stringify(w)),
    id: newId('w'),
    a: node.id,
    b: w.b,
  } as Wall;
  w.b = node.id;
  d.walls.push(second);
  // Locks on the wall carry over to both halves; a kept length no longer applies.
  d.constraints = d.constraints.filter((c) => !(c.type === 'length' && c.a === w.id));
  for (const c of [...d.constraints]) {
    if (c.a === w.id) d.constraints.push({ ...c, id: newId('k'), a: second.id });
    else if (c.b === w.id) d.constraints.push({ ...c, id: newId('k'), b: second.id });
  }
  for (const o of d.openings) {
    if (o.wallId !== w.id) continue;
    if (o.offset > cut) {
      o.wallId = second.id;
      o.offset -= cut;
    }
  }
  // A cut-out goes with the half holding most of it.
  for (const c of d.cutouts) {
    if (c.wallId !== w.id) continue;
    const mid = c.points.reduce((s, p) => s + p.u, 0) / c.points.length;
    if (mid > cut) {
      c.wallId = second.id;
      for (const p of c.points) p.u -= cut;
    }
  }
  return node.id;
}

/**
 * Return the node at p, reusing an existing node or splitting a wall the
 * point lies on. Creates a fresh node otherwise.
 */
export function ensureNode(d: Draft<Plan>, p: Vec2): string {
  const existing = findNodeNear(d, p);
  if (existing) return existing.id;
  const through = findWallThrough(d, p);
  if (through) return splitWall(d, through.wall.id, through.t);
  const node = { id: newId('n'), x: p.x, y: p.y };
  d.nodes.push(node);
  return node.id;
}

export interface NewWallProps {
  height: number;
  thickness: number;
  kind?: 'new' | 'existing';
  againstFoundation?: boolean;
  source?: 'draw' | 'scan' | 'capture';
  evidence?: Evidence;
  confidence?: number | null;
}

/** Add a wall between two points. Returns the wall id, or null if degenerate/duplicate. */
export function addWallBetween(d: Draft<Plan>, p1: Vec2, p2: Vec2, props: NewWallProps): string | null {
  if (dist(p1, p2) < 0.5) return null;
  const aId = ensureNode(d, p1);
  const bId = ensureNode(d, p2);
  if (aId === bId) return null;
  const dup = d.walls.find((w) => (w.a === aId && w.b === bId) || (w.a === bId && w.b === aId));
  if (dup) return null;
  const source = props.source ?? (props.kind === 'existing' ? 'scan' : 'draw');
  const wall: Wall = WallSchema.parse({
    id: newId('w'),
    a: aId,
    b: bId,
    height: props.height,
    thickness: props.thickness,
    kind: props.kind ?? 'new',
    source,
    againstFoundation: props.againstFoundation ?? false,
    framing: JSON.parse(JSON.stringify(d.settings.framing ?? FramingSchema.parse({}))),
    evidence: props.evidence ?? (source === 'scan' ? 'measured' : source === 'capture' ? 'partial' : 'manual'),
    confidence: props.confidence ?? null,
  });
  d.walls.push(wall);
  return wall.id;
}

/**
 * Set a wall's length by moving one end along the wall direction.
 * `keep` is the node that stays put.
 */
export function setWallLength(d: Draft<Plan>, wallId: string, length: number, keep: 'a' | 'b' = 'a'): boolean {
  const w = d.walls.find((x) => x.id === wallId);
  if (!w || length < 0.5) return false;
  const fixedId = keep === 'a' ? w.a : w.b;
  const movingId = keep === 'a' ? w.b : w.a;
  const fixed = d.nodes.find((n) => n.id === fixedId)!;
  const moving = d.nodes.find((n) => n.id === movingId)!;
  const dir = norm(sub(moving, fixed));
  const p = add(fixed, scale(dir, length));
  // In a square room, typing a length should keep it square: when the moving
  // corner leads into one wall at right angles, slide that whole wall (like
  // push/pull in CAD) instead of skewing it.
  const others = d.walls.filter((x) => x.id !== wallId && (x.a === movingId || x.b === movingId));
  if (others.length === 1) {
    const o = others[0];
    const far = d.nodes.find((n) => n.id === (o.a === movingId ? o.b : o.a))!;
    const od = norm(sub(far, moving));
    if (Math.abs(od.x * dir.x + od.y * dir.y) < 0.03) {
      const delta = sub(p, moving);
      moveWall(d, o.id, delta);
      settleOpenings(d, wallId);
      return true;
    }
  }
  moving.x = p.x;
  moving.y = p.y;
  settleAround(d, [moving.id]);
  return true;
}

export function setWallHeight(d: Draft<Plan>, wallId: string, height: number): void {
  const w = d.walls.find((x) => x.id === wallId);
  if (w && height > 0) w.height = height;
}

/** Delete a wall, its openings and any nodes that become orphaned. */
export function deleteWall(d: Draft<Plan>, wallId: string): void {
  const idx = d.walls.findIndex((w) => w.id === wallId);
  if (idx < 0) return;
  d.walls.splice(idx, 1);
  d.openings = d.openings.filter((o) => o.wallId !== wallId);
  d.cutouts = d.cutouts.filter((c) => c.wallId !== wallId);
  d.constraints = d.constraints.filter((c) => c.a !== wallId && c.b !== wallId);
  for (const m of d.markers) if (m.wallId === wallId) m.wallId = null;
  pruneNodes(d);
}

export function pruneNodes(d: Draft<Plan>): void {
  const used = new Set<string>();
  for (const w of d.walls) {
    used.add(w.a);
    used.add(w.b);
  }
  d.nodes = d.nodes.filter((n) => used.has(n.id));
}

/** Edge clearance kept between an opening and a wall end, inches. */
export const OPENING_END_CLEARANCE = 1.5;

/**
 * Clamp an opening's center so it sits fully inside the wall.
 * Returns null if the wall is too short for this width.
 */
export function clampOpeningOffset(wallLen: number, width: number, offset: number): number | null {
  const min = width / 2 + OPENING_END_CLEARANCE;
  const max = wallLen - width / 2 - OPENING_END_CLEARANCE;
  if (max < min) return null;
  return Math.max(min, Math.min(max, offset));
}


/** Gap kept between two openings on one wall, inches (matches openingOverlaps). */
const OPENING_GAP = 1;

/**
 * Keep a wall's openings inside it and apart after its length changed:
 * each stays where it was if it can, otherwise slides just enough, in order.
 * Throws EditBlocked when they no longer fit, so nothing is ever dropped.
 */
function settleOpenings(d: Draft<Plan>, wallId: string): void {
  const w = d.walls.find((x) => x.id === wallId);
  if (!w) return;
  const ops = d.openings.filter((o) => o.wallId === wallId).sort((a, b) => a.offset - b.offset);
  if (!ops.length) return;
  const l = wallLength(d, w as Wall);
  const need = ops.reduce((s, o) => s + o.width, 0) + OPENING_GAP * (ops.length - 1) + 2 * OPENING_END_CLEARANCE;
  if (need > l + 1e-6) {
    const what = ops.length === 1 ? `its ${ops[0]!.type}` : `its ${ops.length} openings`;
    throw new EditBlocked(`That would leave this wall too short for ${what} (${Math.ceil(need)} in needed). Move or delete ${ops.length === 1 ? 'it' : 'them'} first.`);
  }
  // Left to right: no closer to the start (or the one before) than allowed.
  let edge = OPENING_END_CLEARANCE;
  for (const o of ops) {
    o.offset = Math.max(o.offset, edge + o.width / 2);
    edge = o.offset + o.width / 2 + OPENING_GAP;
  }
  // Right to left: no closer to the end (or the one after).
  edge = l - OPENING_END_CLEARANCE;
  for (let i = ops.length - 1; i >= 0; i--) {
    const o = ops[i]!;
    o.offset = Math.min(o.offset, edge - o.width / 2);
    edge = o.offset - o.width / 2 - OPENING_GAP;
  }
}

/** Settle the openings of every wall that ends at one of these nodes. */
function settleAround(d: Draft<Plan>, nodeIds: string[]): void {
  for (const w of d.walls) if (nodeIds.includes(w.a) || nodeIds.includes(w.b)) settleOpenings(d, w.id);
}

/** True if an opening [offset±width/2] overlaps another on the same wall. */
export function openingOverlaps(plan: AnyPlan, wallId: string, offset: number, width: number, ignoreId?: string): boolean {
  return plan.openings.some(
    (o) =>
      o.wallId === wallId &&
      o.id !== ignoreId &&
      Math.abs(o.offset - offset) < (o.width + width) / 2 + 1,
  );
}

export function addOpening(d: Draft<Plan>, input: OpeningInput): string | null {
  const o = OpeningSchema.parse({ ...input, id: 'tmp' });
  const w = d.walls.find((x) => x.id === o.wallId);
  if (!w) return null;
  const l = wallLength(d, w as Wall);
  const offset = clampOpeningOffset(l, o.width, o.offset);
  if (offset === null) return null;
  if (openingOverlaps(d, o.wallId, offset, o.width)) return null;
  const height = Math.min(o.height, w.height - o.sill - 1);
  if (height <= 0) return null;
  const id = newId('o');
  d.openings.push({ ...o, id, offset, height });
  return id;
}

export function deleteOpening(d: Draft<Plan>, id: string): void {
  d.openings = d.openings.filter((o) => o.id !== id);
}

/** Replace all 'existing' walls (e.g. a fresh room-scan import). */
export function replaceExistingWalls(
  d: Draft<Plan>,
  segments: Array<{
    a: Vec2;
    b: Vec2;
    thickness?: number;
    openings?: Array<{ type: 'door' | 'window'; offset: number; width: number; height: number; sill: number }>;
  }>,
  height: number,
): number {
  // Only scanned walls are replaced; captured walls and everything you drew stay.
  // A wall that is still there (the same room imported again) is kept and
  // moved onto the new line, so its doors, cut-outs, pins, a removal mark and
  // walls joined to it all stay. That includes a real wall split in two by a
  // planned wall teed into it.
  const MATCH_IN = 8;
  const scanned = d.walls.filter((w) => w.kind === 'existing' && w.source !== 'capture' && !w.locked);
  const kept = new Set<string>();
  const placed = new Set<number>();
  segments.forEach((sg, i) => {
    const len = dist(sg.a, sg.b);
    if (len < 1) return;
    const dir = norm(sub(sg.b, sg.a));
    const along = (p: Vec2) => dot(sub(p, sg.a), dir);
    const off = (p: Vec2) => Math.abs(dir.x * (p.y - sg.a.y) - dir.y * (p.x - sg.a.x));
    const group = scanned.filter((w) => {
      if (kept.has(w.id)) return false;
      const { a, b } = wallEnds(d, w as Wall);
      return off(a) <= MATCH_IN && off(b) <= MATCH_IN && Math.min(along(a), along(b)) >= -MATCH_IN && Math.max(along(a), along(b)) <= len + MATCH_IN;
    });
    if (!group.length) return;
    const ends = group.flatMap((w) => [w.a, w.b]);
    const pos = ends.map((id) => d.nodes.find((n) => n.id === id)!).map((n) => along(n));
    // The kept walls must run the new wall's whole length, end to end.
    if (Math.abs(Math.min(...pos)) > MATCH_IN || Math.abs(Math.max(...pos) - len) > MATCH_IN) return;
    for (const id of new Set(ends)) {
      const n = d.nodes.find((x) => x.id === id)!;
      const t = Math.max(0, Math.min(len, along(n)));
      // The two outermost corners land on the new ends; the rest stay where they are along it.
      const at = Math.abs(along(n)) <= MATCH_IN ? 0 : Math.abs(along(n) - len) <= MATCH_IN ? len : t;
      n.x = sg.a.x + dir.x * at;
      n.y = sg.a.y + dir.y * at;
    }
    for (const w of group) {
      kept.add(w.id);
      w.height = height;
      w.thickness = sg.thickness ?? w.thickness;
    }
    placed.add(i);
    // Doors the scan found that are not there yet go on whichever kept wall holds them.
    for (const o of sg.openings ?? []) {
      const centre = { x: sg.a.x + dir.x * o.offset, y: sg.a.y + dir.y * o.offset };
      const host = group.find((w) => {
        const loc = locateOnWall(d, w as Wall, centre);
        return loc.along > 0 && loc.along < loc.length;
      });
      if (host) {
        const loc = locateOnWall(d, host as Wall, centre);
        addOpening(d, { wallId: host.id, type: o.type, offset: loc.along, width: o.width, height: Math.min(o.height, height - o.sill), sill: o.sill, hinge: 'a', swing: 'left', kind: 'existing', evidence: 'measured' });
      }
    }
  });
  for (const w of scanned) if (!kept.has(w.id)) deleteWall(d, w.id);
  // Kept walls changed length a little: keep their doors on them (never drop one).
  for (const id of kept) {
    try {
      settleOpenings(d, id);
    } catch (e) {
      if (!(e instanceof EditBlocked)) throw e;
    }
  }
  let count = kept.size ? new Set([...placed]).size : 0;
  for (const [i, s] of segments.entries()) {
    if (placed.has(i)) continue;
    const id = addWallBetween(d, s.a, s.b, {
      height,
      thickness: s.thickness ?? d.settings.foundationThickness,
      kind: 'existing',
      source: 'scan',
    });
    if (!id) continue;
    count++;
    for (const o of s.openings ?? []) {
      addOpening(d, { wallId: id, type: o.type, offset: o.offset, width: o.width, height: Math.min(o.height, height - o.sill), sill: o.sill, hinge: 'a', swing: 'left', kind: 'existing', evidence: 'measured' });
    }
  }
  return count;
}

/** Offset of point p along wall (distance from node a), and signed distance from centerline. */
export function locateOnWall(plan: AnyPlan, wall: Wall, p: Vec2): { along: number; across: number; length: number } {
  const { a, b } = wallEnds(plan, wall);
  const l = dist(a, b);
  const dir = norm(sub(b, a));
  const rel = sub(p, a);
  return { along: dot(rel, dir), across: dir.x * rel.y - dir.y * rel.x, length: l };
}

// --- Editing -----------------------------------------------------------------

/** Move a corner. Openings on the attached walls are re-clamped. */
export function moveNode(d: Draft<Plan>, nodeId: string, p: Vec2): void {
  const n = d.nodes.find((x) => x.id === nodeId);
  if (!n) return;
  n.x = p.x;
  n.y = p.y;
  settleAround(d, [nodeId]);
}

/** Slide an opening along its wall. Returns false if it doesn't fit there. */
export function moveOpening(d: Draft<Plan>, openingId: string, offset: number): boolean {
  const o = d.openings.find((x) => x.id === openingId);
  if (!o) return false;
  const w = d.walls.find((x) => x.id === o.wallId);
  if (!w) return false;
  const c = clampOpeningOffset(wallLength(d, w as Wall), o.width, offset);
  if (c === null || openingOverlaps(d, o.wallId, c, o.width, o.id)) return false;
  o.offset = c;
  return true;
}

export function setWallThickness(d: Draft<Plan>, wallId: string, thickness: number): void {
  const w = d.walls.find((x) => x.id === wallId);
  if (!w || thickness <= 0) return;
  w.thickness = thickness;
  w.framing.studSize = thickness >= 6 ? '2x6' : '2x4';
}

// --- Markers, rooms, measures ---------------------------------------------------

export function addMarker(d: Draft<Plan>, m: MarkerInput): string {
  const id = newId('m');
  d.markers.push(MarkerSchema.parse({ ...m, id }));
  return id;
}

export function deleteMarker(d: Draft<Plan>, id: string): void {
  d.markers = d.markers.filter((m) => m.id !== id);
}

export function moveMarker(d: Draft<Plan>, id: string, p: { x: number; y: number; z: number }, wallId: string | null): void {
  const m = d.markers.find((x) => x.id === id);
  if (!m) return;
  m.x = p.x;
  m.y = p.y;
  m.z = p.z;
  m.wallId = wallId;
}

export function upsertRoom(d: Draft<Plan>, seed: Vec2, patch: Partial<Omit<Room, 'id' | 'seed'>>, existingId?: string): string {
  const r = existingId ? d.rooms.find((x) => x.id === existingId) : undefined;
  if (r) {
    Object.assign(r, patch);
    return r.id;
  }
  const id = newId('r');
  d.rooms.push(RoomSchema.parse({ ...patch, id, seed: { ...seed }, name: patch.name ?? 'Room' }));
  return id;
}

export function deleteRoom(d: Draft<Plan>, id: string): void {
  d.rooms = d.rooms.filter((r) => r.id !== id);
}

export function addMeasure(d: Draft<Plan>, a: Measure['a'], b: Measure['b']): string {
  const id = newId('ms');
  d.measures.push({ id, a: { ...a }, b: { ...b }, truth: null });
  return id;
}

export function deleteMeasure(d: Draft<Plan>, id: string): void {
  d.measures = d.measures.filter((m) => m.id !== id);
}

export function setObstacles(d: Draft<Plan>, obstacles: ObstacleInput[]): void {
  d.obstacles = d.obstacles.filter((o) => o.source === 'manual' || o.locked);
  for (const o of obstacles) d.obstacles.push(ObstacleSchema.parse({ ...o, id: newId('ob'), poly: o.poly.map((p) => ({ ...p })) }));
}

// --- Ceiling ----------------------------------------------------------------------

export function addSoffit(d: Draft<Plan>, poly: Vec2[], bottom: number): string | null {
  if (poly.length < 3) return null;
  const id = newId('sf');
  d.soffits.push(SoffitSchema.parse({ id, poly: poly.map((p) => ({ x: p.x, y: p.y })), bottom }));
  return id;
}

/** A soffit pointed out along a duct or beam: its center line, width and underside (inches). */
export function addSoffitAlong(d: Draft<Plan>, a: Vec2, b: Vec2, width: number, bottom: number): string | null {
  if (dist(a, b) < 6) return null;
  const id = newId('sf');
  d.soffits.push(SoffitSchema.parse({ id, poly: soffitPoly(a, b, width), a: { ...a }, b: { ...b }, width, bottom }));
  return id;
}

export function setSoffitWidth(d: Draft<Plan>, id: string, width: number): boolean {
  const s = d.soffits.find((x) => x.id === id);
  if (!s || !s.a || !s.b || width < 2) return false;
  s.width = width;
  s.poly = soffitPoly(s.a, s.b, width);
  return true;
}

/** Record the measured joist underside; planned walls still at the old default follow it. */
export function setJoistHeight(d: Draft<Plan>, height: number): void {
  const old = d.settings.wallHeight;
  d.settings.joistHeight = height;
  d.settings.wallHeight = Math.round(height);
  for (const w of d.walls) if (w.kind === 'new' && Math.abs(w.height - old) < 0.01) w.height = Math.round(height);
}

export function deleteSoffit(d: Draft<Plan>, id: string): void {
  d.soffits = d.soffits.filter((s) => s.id !== id);
}

export function setSoffitBottom(d: Draft<Plan>, id: string, bottom: number): void {
  const s = d.soffits.find((x) => x.id === id);
  if (s && bottom > 0) s.bottom = bottom;
}

/** Ceiling height and type for a room (its overrides or the plan default). */
export function roomCeiling(plan: AnyPlan, room?: Room | null): { height: number; type: Plan['settings']['ceilingType'] } {
  return {
    height: room?.ceilingHeight ?? plan.settings.wallHeight,
    type: room?.ceilingType ?? plan.settings.ceilingType,
  };
}

/** Unit normal of a wall (plan space) on the side facing `toward`. */
export function wallNormalToward(plan: AnyPlan, wallId: string, toward: Vec2): Vec2 | undefined {
  const w = wallById(plan, wallId);
  if (!w) return undefined;
  const { a, b } = wallEnds(plan, w);
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  if (len < 1e-6) return undefined;
  const n = { x: -(b.y - a.y) / len, y: (b.x - a.x) / len };
  const side = (toward.x - a.x) * n.x + (toward.y - a.y) * n.y;
  return side >= 0 ? n : { x: -n.x, y: -n.y };
}

/**
 * Split every wall that has another wall's corner lying on it (a tee added
 * before the wall it butts into). Keeps the wall graph connected for rooms.
 */
export function splitAtNodes(d: Draft<Plan>): void {
  for (let guard = 0; guard < 200; guard++) {
    let did = false;
    for (const n of d.nodes) {
      const through = findWallThrough(d, n, 0.1);
      if (through && through.wall.a !== n.id && through.wall.b !== n.id) {
        // Reuse the node: split, then merge the new node into it.
        const nid = splitWall(d, through.wall.id, through.t);
        for (const w of d.walls) {
          if (w.a === nid) w.a = n.id;
          if (w.b === nid) w.b = n.id;
        }
        d.nodes = d.nodes.filter((x) => x.id !== nid);
        did = true;
        break;
      }
    }
    if (!did) return;
  }
}

/** Slide a wall sideways (both corners move; walls meeting it stretch to follow). */
export function moveWall(d: Draft<Plan>, wallId: string, delta: Vec2): void {
  const w = d.walls.find((x) => x.id === wallId);
  if (!w) return;
  for (const id of [w.a, w.b]) {
    const n = d.nodes.find((x) => x.id === id);
    if (n) {
      n.x += delta.x;
      n.y += delta.y;
    }
  }
  // The walls it drags along change length.
  settleAround(d, [w.a, w.b]);
}

/** Real (existing) <-> planned (new) wall. */
export function setWallKind(d: Draft<Plan>, wallId: string, kind: 'new' | 'existing'): void {
  const w = d.walls.find((x) => x.id === wallId);
  if (!w) return;
  w.kind = kind;
  if (kind === 'existing' && w.source === 'draw') w.source = 'capture';
}

/** Mark a real wall to be torn out, or keep it. Only real walls can be removed. */
export function setWallRemoved(d: Draft<Plan>, wallId: string, removed: boolean): void {
  const w = d.walls.find((x) => x.id === wallId);
  if (!w || w.kind !== 'existing') return;
  w.demolish = removed;
}

/**
 * Merge one corner into another (a dragged corner dropped on an existing
 * one). Walls that would collapse to zero length or duplicate an existing
 * wall are removed.
 */
export function mergeNode(d: Draft<Plan>, fromId: string, intoId: string): void {
  if (fromId === intoId) return;
  for (const w of d.walls) {
    if (w.a === fromId) w.a = intoId;
    if (w.b === fromId) w.b = intoId;
  }
  const seen = new Set<string>();
  const drop = new Set<string>();
  for (const w of d.walls) {
    const key = w.a < w.b ? `${w.a}|${w.b}` : `${w.b}|${w.a}`;
    if (w.a === w.b || seen.has(key)) drop.add(w.id);
    seen.add(key);
  }
  for (const id of drop) deleteWall(d, id);
  pruneNodes(d);
  settleAround(d, [intoId]);
}

/**
 * Change an opening's width (kept centered, nudged to fit the wall) and/or
 * type. Returns false and changes nothing if the new width does not fit.
 */
export function setOpeningWidth(d: Draft<Plan>, openingId: string, width: number): boolean {
  const o = d.openings.find((x) => x.id === openingId);
  if (!o || width <= 0) return false;
  const w = d.walls.find((x) => x.id === o.wallId);
  if (!w) return false;
  const c = clampOpeningOffset(wallLength(d, w as Wall), width, o.offset);
  if (c === null || openingOverlaps(d, o.wallId, c, width, o.id)) return false;
  o.width = width;
  o.offset = c;
  return true;
}

/** Swap which end a door hinges on (its swing flips with it). */
export function flipOpening(d: Draft<Plan>, openingId: string): void {
  const o = d.openings.find((x) => x.id === openingId);
  if (!o) return;
  o.hinge = o.hinge === 'a' ? 'b' : 'a';
  o.swing = o.swing === 'left' ? 'right' : 'left';
}

/**
 * Put a door whose jambs are at `pa` and `pb` (plan inches, measured on the
 * real doorway) into the wall that runs along them. People often trace a real
 * wall on one side of a doorway only, or as two pieces either side of it, so:
 * a wall that stops short of the doorway is extended over it when its end is
 * free, and a gap between two pieces in line is bridged with a new wall.
 * Returns the opening id, or a reason it could not be placed.
 */
export function placeDoorBetween(
  d: Draft<Plan>,
  pa: Vec2,
  pb: Vec2,
  props: Omit<OpeningInput, 'wallId' | 'offset' | 'width'>,
  tol = 12,
): { id: string } | { error: string } {
  const width = Math.round(dist(pa, pb));
  if (width < 12) return { error: 'Those points are too close for a doorway.' };
  const mid = scale(add(pa, pb), 0.5);
  const dir = norm(sub(pb, pa));
  const lineDist = (p: Vec2, a: Vec2, u: Vec2) => Math.abs((p.x - a.x) * u.y - (p.y - a.y) * u.x);
  // Walls in line with the doorway, nearest first.
  const inLine = d.walls
    .map((w) => {
      const { a, b } = wallEnds(d, w as Wall);
      const u = norm(sub(b, a));
      const parallel = Math.abs(u.x * dir.x + u.y * dir.y) > 0.94;
      const near = parallel && lineDist(pa, a, u) < tol && lineDist(pb, a, u) < tol;
      const gap = distToSegment(mid, a, b);
      return { w, a, b, u, near, gap };
    })
    .filter((c) => c.near && c.gap < width + 48)
    .sort((x, y) => x.gap - y.gap);
  if (!inLine.length) return { error: 'No wall in the plan there. Add it with Real wall or Import room first.' };
  const host = inLine[0];
  const len = dist(host.a, host.b);
  const along = (p: Vec2) => (p.x - host.a.x) * host.u.x + (p.y - host.a.y) * host.u.y;
  const lo = Math.min(along(pa), along(pb)) - 2;
  const hi = Math.max(along(pa), along(pb)) + 2;
  const extend = (endId: string, endPt: Vec2, target: number): string | null => {
    // Another in-line piece beyond this end: bridge the gap.
    const beyond = inLine.slice(1).find((c) => {
      const s = Math.min(along(c.a), along(c.b));
      const e = Math.max(along(c.a), along(c.b));
      return target < 0 ? e <= 0.5 && e >= target - 1 - width : s >= len - 0.5 && s <= target + 1 + width;
    });
    if (beyond) {
      const nearB = target < 0 === along(beyond.a) > along(beyond.b);
      const near = nearB ? beyond.a : beyond.b;
      const nearId = nearB ? beyond.w.a : beyond.w.b;
      // Free end: stretch this wall over the doorway and join it to the other piece.
      if (wallsAtNode(d, endId).length === 1) {
        mergeNode(d, endId, nearId);
        return host.w.id;
      }
      return addWallBetween(d, near, endPt, { height: host.w.height, thickness: host.w.thickness, kind: host.w.kind, source: host.w.source, evidence: host.w.evidence });
    }
    if (wallsAtNode(d, endId).length !== 1) return null;
    moveNode(d, endId, add(host.a, scale(host.u, target)));
    return host.w.id;
  };
  let wallId = host.w.id;
  if (lo < 0) {
    const id = extend(host.w.a, host.a, lo);
    if (!id) return { error: 'The doorway runs past a corner. Pinch both sides on the same wall.' };
    if (id !== host.w.id) wallId = id;
  }
  if (hi > len) {
    const id = extend(host.w.b, host.b, hi);
    if (!id) return { error: 'The doorway runs past a corner. Pinch both sides on the same wall.' };
    if (id !== host.w.id) wallId = id;
  }
  // The wall now under the doorway's middle (the host, or the bridge).
  const target = d.walls.find((w) => w.id === wallId)!;
  const ends = wallEnds(d, target as Wall);
  const t = projectOnSegment(mid, ends.a, ends.b).t * dist(ends.a, ends.b);
  const id = addOpening(d, { ...props, wallId, offset: t, width });
  return id ? { id } : { error: 'That door overlaps another opening or does not fit.' };
}

/** Smallest cut-out side, inches: anything smaller is a stray tap. */
export const CUTOUT_MIN_IN = 3;

/**
 * Add a cut-out to a real wall. Points are on the wall's face (u along the
 * wall from node a, v up from the floor); they are kept inside the wall.
 * Returns its id, or null when the wall isn't real or the shape is too small.
 */
export function addCutout(d: Draft<Plan>, wallId: string, points: { u: number; v: number }[]): string | null {
  const w = d.walls.find((x) => x.id === wallId);
  if (!w || w.kind !== 'existing' || points.length < 3) return null;
  const len = wallLength(d, w as Wall);
  const pts = points.map((p) => ({ u: Math.min(len, Math.max(0, Math.round(p.u * 4) / 4)), v: Math.min(w.height, Math.max(0, Math.round(p.v * 4) / 4)) }));
  const us = pts.map((p) => p.u);
  const vs = pts.map((p) => p.v);
  if (Math.max(...us) - Math.min(...us) < CUTOUT_MIN_IN || Math.max(...vs) - Math.min(...vs) < CUTOUT_MIN_IN) return null;
  if (Math.abs(polygonArea(pts)) < CUTOUT_MIN_IN * CUTOUT_MIN_IN) return null;
  const id = newId('c');
  d.cutouts.push({ id, wallId, points: pts, evidence: 'manual', confidence: null, locked: false } as Cutout);
  return id;
}

/** Rectangle cut-out from two opposite corners on the wall's face. */
export function rectCutout(a: { u: number; v: number }, b: { u: number; v: number }): { u: number; v: number }[] {
  return [
    { u: a.u, v: a.v },
    { u: b.u, v: a.v },
    { u: b.u, v: b.v },
    { u: a.u, v: b.v },
  ];
}

export function deleteCutout(d: Draft<Plan>, id: string): void {
  d.cutouts = d.cutouts.filter((c) => c.id !== id);
}

/** Signed area (shoelace), square inches. */
export function polygonArea(pts: { u: number; v: number }[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const q = pts[(i + 1) % pts.length]!;
    a += p.u * q.v - q.u * p.v;
  }
  return a / 2;
}
