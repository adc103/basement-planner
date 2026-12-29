import { BoxWallContact, wallFaces } from './surfaceSnap.js';
import { isSimplePolygon } from './proceduralModel.js';
import { objectPresetDimensions, validateFixture, type ObjectPreset } from './fixtures.js';
import type { Draft } from 'immer';
import { soffitPoly } from './ceiling.js';
import { add, dist, distToSegment, dot, norm, projectOnSegment, scale, sub, type Vec2 } from './geom2d.js';
import { z } from 'zod';
import {
  FramingSchema,
  boxFixture,
  FixtureSchema,
  newId,
  type Fixture,
  type Cutout,
  OpeningSchema,
  RoomSchema,
  WallSchema,
  type Evidence,
  type Measure,
  type Plan,
  type PlanNode,
  type Room,
  type Wall,
} from './plan.js';
import { EditBlocked } from './blocked.js';
import { snapWallEnds } from './wallDetect.js';
import { faceAt, findRoomFaces, nextRoomName, openSpot, resolveRooms } from './rooms.js';
export { EditBlocked };

/** Input shapes: schema defaults fill in anything left out. */
export type OpeningInput = Omit<z.input<typeof OpeningSchema>, 'id'>;
/** A point fixture to place: what it is, where (plan inches, z above the floor) and the wall it is on. */
export type PinInput = { category: string; x: number; y: number; z: number; wallId?: string | null; label?: string };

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
export function findWallThrough(plan: AnyPlan, p: Vec2, tol = NODE_MERGE_TOL): { wall: Wall; t: number } | undefined {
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
type WallIdAllocator = (prefix: string, key: string) => string;
const freshWallId: WallIdAllocator = (prefix) => newId(prefix);

export function splitWall(d: Draft<Plan>, wallId: string, t: number, allocate: WallIdAllocator = freshWallId): string {
  const w = d.walls.find((x) => x.id === wallId);
  if (!w) throw new Error(`no wall ${wallId}`);
  const { a, b } = wallEnds(d, w as Wall);
  const p = add(a, scale(sub(b, a), t));
  const node = { id: allocate('n', 'split-node:' + wallId), x: p.x, y: p.y };
  const total = dist(a, b);
  const cut = total * t;
  // A wall cannot meet another in the middle of a door or window.
  const inOpening = d.openings.find(
    (o) => o.wallId === w.id && Math.abs(o.offset - cut) < o.width / 2 + OPENING_END_CLEARANCE,
  );
  if (inOpening)
    throw new EditBlocked(
      `A wall cannot meet another in a ${inOpening.type} opening. End it beside the ${inOpening.type}.`,
    );
  for (const f of d.fixtures) {
    if (f.shape === 'rect' && f.attachment.wallId === w.id && Math.abs(f.attachment.offset - cut) < f.width / 2)
      throw new EditBlocked('A wall cannot split through a wall fixture.');
  }
  if (
    w.kind === 'existing' &&
    d.cutouts.some((c) => {
      if (c.wallId !== w.id) return false;
      const bounds = cutoutBounds(c);
      return cut > bounds.u && cut < bounds.u + bounds.width;
    })
  )
    throw new EditBlocked('A wall cannot split through a cut-out.');
  d.nodes.push(node);
  const second = {
    ...JSON.parse(JSON.stringify(w)),
    id: allocate('w', 'split-wall:' + wallId),
    a: node.id,
    b: w.b,
  } as Wall;
  w.b = node.id;
  d.walls.push(second);
  // Locks on the wall carry over to both halves; a kept length no longer applies.
  d.constraints = d.constraints.filter((c) => !(c.type === 'length' && c.a === w.id));
  for (const c of [...d.constraints]) {
    if (c.a === w.id)
      d.constraints.push({ ...c, id: allocate('k', 'split-constraint:' + wallId + ':' + c.id + ':a'), a: second.id });
    else if (c.b === w.id)
      d.constraints.push({ ...c, id: allocate('k', 'split-constraint:' + wallId + ':' + c.id + ':b'), b: second.id });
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
  for (const f of d.fixtures) {
    if (f.attachment.kind !== 'wall' || f.attachment.wallId !== w.id) continue;
    if (f.shape === 'rect' && f.attachment.offset > cut) {
      f.attachment.wallId = second.id;
      f.attachment.offset -= cut;
    } else if (f.shape === 'point' && locateOnWall(d, second, f).along > 0) {
      f.attachment.wallId = second.id;
    }
  }
  return node.id;
}

/**
 * Return the node at p, reusing an existing node or splitting a wall the
 * point lies on. Creates a fresh node otherwise.
 */
export function ensureNode(d: Draft<Plan>, p: Vec2, allocate: WallIdAllocator = freshWallId): string {
  const existing = findNodeNear(d, p);
  if (existing) return existing.id;
  const through = findWallThrough(d, p);
  if (through) return splitWall(d, through.wall.id, through.t, allocate);
  const node = { id: allocate('n', 'endpoint'), x: p.x, y: p.y };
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
export function addWallBetween(
  d: Draft<Plan>,
  p1: Vec2,
  p2: Vec2,
  props: NewWallProps,
  preferredId?: string,
  allocate: WallIdAllocator = freshWallId,
): string | null {
  if (dist(p1, p2) < 0.5) return null;
  const aId = ensureNode(d, p1, (prefix, key) => allocate(prefix, 'a:' + key));
  const bId = ensureNode(d, p2, (prefix, key) => allocate(prefix, 'b:' + key));
  if (aId === bId) return null;
  const dup = d.walls.find((w) => (w.a === aId && w.b === bId) || (w.a === bId && w.b === aId));
  if (dup) return null;
  const source = props.source ?? (props.kind === 'existing' ? 'scan' : 'draw');
  const wall: Wall = WallSchema.parse({
    id: preferredId ?? newId('w'),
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
      return true;
    }
  }
  moveNode(d, moving.id, p);
  return true;
}

export function setWallHeight(d: Draft<Plan>, wallId: string, height: number): void {
  const w = d.walls.find((x) => x.id === wallId);
  if (!w || height <= 0 || !Number.isFinite(height)) return;
  if (
    d.openings.some((o) => o.wallId === wallId && o.sill + o.height > height) ||
    d.cutouts.some((c) => c.wallId === wallId && c.points.some((p) => p.v > height)) ||
    d.fixtures.some((f) => f.shape === 'rect' && f.attachment.wallId === wallId && f.z + f.height > height)
  )
    throw new EditBlocked('Wall height must fit its openings and cutouts.');
  w.height = height;
}

/** Delete a wall, its openings and any nodes that become orphaned. */
export function deleteWall(d: Draft<Plan>, wallId: string): void {
  const idx = d.walls.findIndex((w) => w.id === wallId);
  if (idx < 0) return;
  d.walls.splice(idx, 1);
  d.openings = d.openings.filter((o) => o.wallId !== wallId);
  d.cutouts = d.cutouts.filter((c) => c.wallId !== wallId);
  d.constraints = d.constraints.filter((c) => c.a !== wallId && c.b !== wallId);
  d.fixtures = d.fixtures.filter((f) => f.shape !== 'rect' || f.attachment.wallId !== wallId);
  for (const f of d.fixtures) {
    if (f.shape === 'point' && f.attachment.kind === 'wall' && f.attachment.wallId === wallId)
      f.attachment = { kind: 'floor' };
  }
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
    throw new EditBlocked(
      `That would leave this wall too short for ${what} (${Math.ceil(need)} in needed). Move or delete ${ops.length === 1 ? 'it' : 'them'} first.`,
    );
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

/** Keep the longitudinal placement when an end changes the wall's coordinate origin. */
function rebaseWallAttachments(d: Draft<Plan>, wall: Wall, previousStart: Vec2): void {
  const { a, b } = wallEnds(d, wall);
  const shift = dot(sub(previousStart, a), norm(sub(b, a)));
  if (Math.abs(shift) < 1e-8) return;
  for (const opening of d.openings) if (opening.wallId === wall.id) opening.offset += shift;
  for (const cutout of d.cutouts) if (cutout.wallId === wall.id) for (const point of cutout.points) point.u += shift;
  for (const fixture of d.fixtures)
    if (fixture.shape === 'rect' && fixture.attachment.wallId === wall.id) fixture.attachment.offset += shift;
}

function settleWallAttachments(d: Draft<Plan>, wall: Wall): void {
  settleOpenings(d, wall.id);
  const length = wallLength(d, wall);
  if (d.cutouts.some((c) => c.wallId === wall.id && c.points.some((p) => p.u < -1e-6 || p.u > length + 1e-6)))
    throw new EditBlocked('That would leave a cut-out beyond the end of the wall.');
  for (const fixture of d.fixtures) {
    if (fixture.attachment.kind !== 'wall' || fixture.attachment.wallId !== wall.id) continue;
    const along = fixture.shape === 'rect' ? fixture.attachment.offset : locateOnWall(d, wall, fixture).along;
    const half = fixture.shape === 'rect' ? fixture.width / 2 : 0;
    if (along - half < -1e-6 || along + half > length + 1e-6)
      throw new EditBlocked('That would leave a wall fixture beyond the end of the wall.');
  }
}

function settleAround(d: Draft<Plan>, oldNodes: ReadonlyMap<string, Vec2>, translatedWall?: string): void {
  for (const wall of d.walls) {
    if (!oldNodes.has(wall.a) && !oldNodes.has(wall.b)) continue;
    const oldStart = oldNodes.get(wall.a);
    if (oldStart && wall.id !== translatedWall) rebaseWallAttachments(d, wall, oldStart);
    settleWallAttachments(d, wall);
  }
}

/** True if an opening [offset±width/2] overlaps another on the same wall. */
export function openingOverlaps(
  plan: AnyPlan,
  wallId: string,
  offset: number,
  width: number,
  ignoreId?: string,
): boolean {
  return plan.openings.some(
    (o) => o.wallId === wallId && o.id !== ignoreId && Math.abs(o.offset - offset) < (o.width + width) / 2 + 1,
  );
}

export function addOpening(d: Draft<Plan>, input: OpeningInput, clamp = true, preferredId?: string): string | null {
  const o = OpeningSchema.parse({ ...input, id: 'tmp' });
  const w = d.walls.find((x) => x.id === o.wallId);
  if (!w || (o.type === 'door' && o.sill !== 0)) return null;
  const l = wallLength(d, w as Wall);
  const offset = clampOpeningOffset(l, o.width, o.offset);
  if (offset === null || (!clamp && Math.abs(offset - o.offset) > 1e-6)) return null;
  if (openingOverlaps(d, o.wallId, offset, o.width)) return null;
  const height = clamp ? Math.min(o.height, w.height - o.sill - 1) : o.height;
  if (height + o.sill > w.height) return null;
  if (height <= 0) return null;
  const id = preferredId ?? newId('o');
  d.openings.push({ ...o, id, offset, height });
  return id;
}

export function deleteOpening(d: Draft<Plan>, id: string): void {
  d.openings = d.openings.filter((o) => o.id !== id);
}

/** Edits you made to a wall that a re-import must not throw away. */
function userEditsOn(d: Draft<Plan>, w: Wall, scannedIds: Set<string>): string[] {
  const out: string[] = [];
  const doors = d.openings.filter((o) => o.wallId === w.id && !o.fromScan);
  if (doors.length) out.push(doors.length === 1 ? `a ${doors[0]!.type}` : `${doors.length} doors or windows`);
  if (w.demolish) out.push('a removal mark');
  if (d.cutouts.some((c) => c.wallId === w.id)) out.push('a cut-out');
  if (d.fixtures.some((f) => f.attachment.kind === 'wall' && f.attachment.wallId === w.id && f.source !== 'scan'))
    out.push('a fixture');
  if (d.constraints.some((c) => c.a === w.id || c.b === w.id)) out.push('a lock');
  const joined = d.walls.some(
    (x) => !scannedIds.has(x.id) && x.id !== w.id && [x.a, x.b].some((n) => n === w.a || n === w.b),
  );
  if (joined) out.push('a wall joined to it');
  return out;
}

/**
 * Bring in a fresh Space Setup room (real walls). A wall that is still there
 * is kept and moved onto its new line, so its doors, cut-outs, pins, removal
 * mark, locks and joined walls all stay, also when a planned wall tees into
 * it. Walls that are gone are removed, new ones added. The whole import is
 * worked out on the plan as it was before anything moves, then checked.
 *
 * Refused (EditBlocked, nothing changes) when it would lose your work or
 * break the plan: a wall you edited that the new scan no longer has, a corner
 * the new scan moves two different ways, or a door that no longer fits.
 */
export function replaceExistingWalls(
  d: Draft<Plan>,
  segments: Array<{
    a: Vec2;
    b: Vec2;
    thickness?: number;
    openings?: Array<{ type: 'door' | 'window'; offset: number; width: number; height: number; sill: number }>;
    bothFaces?: boolean;
    seenSide?: Vec2;
  }>,
  height: number,
  // A scan segment can match several independently edited pieces.
  imported?: Map<string, number>,
): number {
  /** How far a wall may sit from its new line and still be the same wall, inches. */
  const MATCH_IN = 8;
  /** Two new walls may put a shared corner this far apart and it still counts as one corner. */
  const CORNER_AGREE_IN = 3;
  const scanned = d.walls.filter((w) => w.kind === 'existing' && w.source !== 'capture' && !w.locked) as Wall[];
  const scannedIds = new Set(scanned.map((w) => w.id));
  const nodePos = new Map(d.nodes.map((n) => [n.id, { x: n.x, y: n.y }] as const));
  const P = (id: string) => nodePos.get(id)!;

  // 1. Matches and proposed corner moves, all from the plan as it is now.
  type Match = { seg: number; walls: Wall[] };
  const matches: Match[] = [];
  const claimed = new Set<string>();
  const proposals = new Map<string, Vec2[]>();
  segments.forEach((sg, i) => {
    const len = dist(sg.a, sg.b);
    if (len < 1) return;
    const dir = norm(sub(sg.b, sg.a));
    const along = (p: Vec2) => dot(sub(p, sg.a), dir);
    const off = (p: Vec2) => Math.abs(dir.x * (p.y - sg.a.y) - dir.y * (p.x - sg.a.x));
    const group = scanned.filter((w) => {
      if (claimed.has(w.id)) return false;
      const a = P(w.a);
      const b = P(w.b);
      return (
        off(a) <= MATCH_IN &&
        off(b) <= MATCH_IN &&
        Math.min(along(a), along(b)) >= -MATCH_IN &&
        Math.max(along(a), along(b)) <= len + MATCH_IN
      );
    });
    if (!group.length) return;
    // One unbroken chain of walls: two ends, everything else an inside joint.
    const degree = new Map<string, number>();
    for (const w of group) for (const n of [w.a, w.b]) degree.set(n, (degree.get(n) ?? 0) + 1);
    const chainEnds = [...degree].filter(([, k]) => k === 1).map(([n]) => n);
    if (chainEnds.length !== 2 || [...degree.values()].some((k) => k > 2)) return;
    const [first, last] = chainEnds.sort((m, n) => along(P(m)) - along(P(n)));
    if (Math.abs(along(P(first!))) > MATCH_IN || Math.abs(along(P(last!)) - len) > MATCH_IN) return;
    // The chain's own ends go to the new ends; inside joints keep their place along the wall.
    const move = new Map<string, Vec2>();
    move.set(first!, sg.a);
    move.set(last!, sg.b);
    const inside = [...degree.keys()]
      .filter((n) => n !== first && n !== last)
      .sort((m, n) => along(P(m)) - along(P(n)));
    let prev = 0;
    for (const n of inside) {
      const t = along(P(n));
      if (t <= prev + 1 || t >= len - 1) return; // a piece would vanish: not the same wall any more
      move.set(n, { x: sg.a.x + dir.x * t, y: sg.a.y + dir.y * t });
      prev = t;
    }
    for (const [n, p] of move) proposals.set(n, [...(proposals.get(n) ?? []), p]);
    for (const w of group) claimed.add(w.id);
    matches.push({ seg: i, walls: group });
  });

  // 2. Each corner moves once. Two walls that disagree about it: refuse rather than guess.
  const moves = new Map<string, Vec2>();
  for (const [n, ps] of proposals) {
    const spread = Math.max(...ps.flatMap((p) => ps.map((q) => dist(p, q))));
    if (spread > CORNER_AGREE_IN) {
      const at = P(n);
      throw new EditBlocked(
        `Room import refused: Space Setup puts the corner at (${Math.round(at.x)}, ${Math.round(at.y)}) in two places ${Math.round(spread)} in apart. Re-run Space Setup, or trace that corner by hand.`,
      );
    }
    const avg = { x: ps.reduce((s, p) => s + p.x, 0) / ps.length, y: ps.reduce((s, p) => s + p.y, 0) / ps.length };
    if (dist(avg, P(n)) > 1e-6) moves.set(n, avg);
  }

  // 3. Walls the new scan no longer has: fine to remove unless you edited them.
  const gone = scanned.filter((w) => !claimed.has(w.id));
  for (const w of gone) {
    const edits = userEditsOn(d, w, scannedIds);
    if (edits.length) {
      const l = Math.round(dist(P(w.a), P(w.b)));
      throw new EditBlocked(
        `Room import refused: Space Setup no longer has a real wall (${l} in long) that has ${edits.join(', ')}. Nothing was changed. If that wall really moved, delete or redo those edits, then import again.`,
      );
    }
  }

  // 4. Apply.
  for (const [id, p] of moves) {
    const n = d.nodes.find((x) => x.id === id)!;
    n.x = p.x;
    n.y = p.y;
  }
  for (const m of matches) {
    const sg = segments[m.seg]!;
    for (const w of m.walls) {
      const dw = d.walls.find((x) => x.id === w.id)!;
      imported?.set(dw.id, m.seg);
      dw.height = height;
      // A thickness you set yourself stays; otherwise the scan's, and where it came from.
      if (dw.thicknessFrom !== 'manual') {
        dw.thickness = sg.thickness ?? dw.thickness;
        markThicknessSource(d, dw, sg);
      }
    }
  }
  // A wall you made thicker or thinner, with one face seen: the scan gives
  // the seen face's line for the assumed thickness, so move it to keep that
  // face where the scan saw it at your thickness.
  const faceShifts = new Map<string, Vec2[]>();
  for (const m of matches) {
    const sg = segments[m.seg]!;
    if (!sg.seenSide || sg.bothFaces) continue;
    for (const w of m.walls) {
      const dw = d.walls.find((x) => x.id === w.id);
      if (!dw || dw.thicknessFrom !== 'manual') continue;
      const assumed = sg.thickness ?? d.settings.foundationThickness;
      const side = sideOfWall(d as Plan, dw as Wall, sg.seenSide);
      const { a, b } = wallEnds(d as Plan, dw as Wall);
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const shift = -(dw.thickness - assumed) / 2;
      const delta = { x: (-(b.y - a.y) / len) * side * shift, y: ((b.x - a.x) / len) * side * shift };
      for (const id of [dw.a, dw.b]) {
        const shifts = faceShifts.get(id) ?? [];
        if (!shifts.some((existing) => dist(existing, delta) < 1e-6)) shifts.push(delta);
        faceShifts.set(id, shifts);
      }
    }
  }
  for (const [id, shifts] of faceShifts) {
    const node = nodeById(d, id)!;
    for (const delta of shifts) {
      node.x += delta.x;
      node.y += delta.y;
    }
  }
  for (const w of gone) deleteWall(d, w.id);
  let count = matches.length;
  const placed = new Set(matches.map((m) => m.seg));
  for (const [i, sg] of segments.entries()) {
    if (placed.has(i)) continue;
    const id = addWallBetween(d, sg.a, sg.b, {
      height,
      thickness: sg.thickness ?? d.settings.foundationThickness,
      kind: 'existing',
      source: 'scan',
    });
    if (!id) continue;
    imported?.set(id, i);
    markThicknessSource(
      d,
      d.walls.find((x) => x.id === id)!,
      sg,
    );
    count++;
    for (const o of sg.openings ?? [])
      addOpening(d, {
        wallId: id,
        type: o.type,
        offset: o.offset,
        width: o.width,
        height: Math.min(o.height, height - o.sill),
        sill: o.sill,
        hinge: 'a',
        swing: 'left',
        kind: 'existing',
        evidence: 'measured',
        fromScan: true,
      });
  }
  // Doors the scan found on kept walls that are not there yet.
  for (const m of matches) {
    const sg = segments[m.seg]!;
    const dir = norm(sub(sg.b, sg.a));
    for (const o of sg.openings ?? []) {
      const centre = { x: sg.a.x + dir.x * o.offset, y: sg.a.y + dir.y * o.offset };
      const host = m.walls
        .map((w) => d.walls.find((x) => x.id === w.id) as Wall)
        .find((w) => {
          const loc = locateOnWall(d, w, centre);
          return loc.along > 0 && loc.along < loc.length;
        });
      if (!host) continue;
      const loc = locateOnWall(d, host, centre);
      addOpening(d, {
        wallId: host.id,
        type: o.type,
        offset: loc.along,
        width: o.width,
        height: Math.min(o.height, height - o.sill),
        sill: o.sill,
        hinge: 'a',
        swing: 'left',
        kind: 'existing',
        evidence: 'measured',
        fromScan: true,
      });
    }
  }

  // 5. Check every wall a moved corner touches, yours included.
  const touched = d.walls.filter((w) => moves.has(w.a) || moves.has(w.b) || faceShifts.has(w.a) || faceShifts.has(w.b));
  for (const w of touched) {
    if (wallLength(d, w as Wall) < 1)
      throw new EditBlocked('Room import refused: it would shrink a wall to nothing. Nothing was changed.');
    try {
      settleWallAttachments(d, w);
    } catch (e) {
      if (e instanceof EditBlocked) throw new EditBlocked(`Room import refused (nothing changed): ${e.message}`);
      throw e;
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
  const oldNodes = new Map([[nodeId, { x: n.x, y: n.y }]]);
  n.x = p.x;
  n.y = p.y;
  settleAround(d, oldNodes);
}

/** Slide an opening along its wall. Returns false if it doesn't fit there. */
export function moveOpening(d: Draft<Plan>, openingId: string, offset: number, clamp = true): boolean {
  const o = d.openings.find((x) => x.id === openingId);
  if (!o) return false;
  const w = d.walls.find((x) => x.id === o.wallId);
  if (!w) return false;
  const c = clampOpeningOffset(wallLength(d, w as Wall), o.width, offset);
  if (c === null || (!clamp && c !== offset) || openingOverlaps(d, o.wallId, c, o.width, o.id)) return false;
  o.offset = c;
  return true;
}

/**
 * Set a wall's thickness (you set it: manual). A wall with one known face
 * (seen by the scan) keeps that face where it is and grows or shrinks on the
 * other side; `keep` overrides that (+1 left face, -1 right, 0 both sides
 * equally). Walls joined to it follow (settled), and an opening that no
 * longer fits refuses the edit.
 */
export function setWallThickness(d: Draft<Plan>, wallId: string, thickness: number, keep?: 1 | -1 | 0): void {
  const w = d.walls.find((x) => x.id === wallId);
  if (!w || thickness <= 0) return;
  const side = keep ?? w.knownFace ?? 0;
  const delta = thickness - w.thickness;
  if (side !== 0 && Math.abs(delta) > 1e-9) {
    // Move the centre line away from the kept face by half the change.
    const { a, b } = wallEnds(d as Plan, w as Wall);
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const left = { x: -(b.y - a.y) / len, y: (b.x - a.x) / len };
    moveWall(d, wallId, { x: -left.x * side * (delta / 2), y: -left.y * side * (delta / 2) });
  }
  w.thickness = thickness;
  w.framing.studSize = thickness >= 6 ? '2x6' : '2x4';
  w.thicknessFrom = 'manual';
}

/** Which side of a wall a point is on: +1 its left (a to b), -1 its right. */
export function sideOfWall(plan: Plan, w: Wall, p: Vec2): 1 | -1 {
  const { a, b } = wallEnds(plan, w);
  return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) >= 0 ? 1 : -1;
}

/** Record where an imported wall's thickness came from and which face was seen. */
function markThicknessSource(d: Draft<Plan>, w: Draft<Wall>, sg: { bothFaces?: boolean; seenSide?: Vec2 }): void {
  w.thicknessFrom = sg.bothFaces ? 'faces' : 'default';
  w.knownFace = sg.seenSide ? sideOfWall(d as Plan, w as Wall, sg.seenSide) : null;
}

// --- Markers, rooms, measures ---------------------------------------------------

export function addPin(d: Draft<Plan>, pin: PinInput): string {
  const id = newId('m');
  d.fixtures.push(
    FixtureSchema.parse({
      id,
      kind: 'new',
      shape: 'point',
      category: pin.category,
      label: pin.label ?? '',
      x: pin.x,
      y: pin.y,
      z: pin.z,
      width: 4,
      depth: 4,
      height: 4,
      attachment: pin.wallId ? { kind: 'wall', wallId: pin.wallId, offset: 0, side: 1 } : { kind: 'floor' },
    }),
  );
  return id;
}

export function moveMarker(
  d: Draft<Plan>,
  id: string,
  p: { x: number; y: number; z: number },
  wallId: string | null,
): void {
  const f = d.fixtures.find((x) => x.id === id);
  if (f?.shape !== 'point') return;
  updateFixture(d, id, { ...p, attachment: wallId ? { kind: 'wall', wallId, offset: 0, side: 1 } : { kind: 'floor' } });
}

export function placeFixture(
  d: Draft<Plan>,
  input: Omit<Fixture, 'id'> | Record<string, unknown>,
  id = newId('fx'),
): string {
  if (d.fixtures.some((f) => f.id === id)) throw new EditBlocked('That fixture already exists.');
  d.fixtures.push(validateFixture(d, { ...input, id }));
  return id;
}

export type FixturePatch = Partial<
  Pick<
    Fixture,
    | 'x'
    | 'y'
    | 'z'
    | 'width'
    | 'depth'
    | 'height'
    | 'category'
    | 'label'
    | 'attachment'
    | 'kind'
    | 'assetId'
    | 'materialId'
    | 'partMaterials'
  >
> & { yaw?: number };

/** Center-based inspector edits preserve existing wall contact. Explicit
 * coordinates from handles, imports and proposals keep their own semantics. */
export function adjustFixture(d: Draft<Plan>, id: string, patch: Pick<FixturePatch, 'width' | 'depth' | 'height' | 'z' | 'yaw'>): void {
  const f = d.fixtures.find(item => item.id === id);
  if (f?.shape === 'box' && f.category !== 'soffit' &&
      (patch.width !== undefined || patch.depth !== undefined || patch.yaw !== undefined)) {
    const contact = new BoxWallContact(wallFaces(d, true), f);
    const fitted = contact.fit(f, f, patch.width ?? f.width, patch.depth ?? f.depth, patch.yaw ?? f.yaw);
    if (fitted) return updateFixture(d, id, { ...patch, x: fitted.x, y: fitted.y });
  }
  updateFixture(d, id, patch);
}

export function updateFixture(d: Draft<Plan>, id: string, patch: FixturePatch): void {
  const index = d.fixtures.findIndex((f) => f.id === id);
  const f = d.fixtures[index];
  if (!f || f.locked) throw new EditBlocked('That fixture is missing or locked.');
  if (
    Object.entries(patch).every(
      ([key, value]) => (key === 'yaw' ? f.shape === 'box' && f.yaw : f[key as keyof Fixture]) === value,
    )
  )
    return;
  if (f.shape === 'box' && f.category === 'soffit' && patch.z !== undefined) {
    const top = d.settings.joistHeight ?? d.settings.wallHeight;
    if (!(patch.z > 0 && patch.z <= top - 1))
      throw new EditBlocked('Clearance must be at least 1 inch below the ceiling.');
    patch = { ...patch, height: top - patch.z };
  }
  const next = validateFixture(d, {
    ...f,
    ...patch,
    source: 'manual',
    ...(f.category === 'soffit' && patch.z !== undefined
      ? { toJoists: true }
      : patch.height === undefined
        ? {}
        : { toJoists: false }),
  });
  d.fixtures[index] = next;
}

/** Replace an item with another of the same kind (floor or wall) where it stands. */
export function swapFixture(d: Draft<Plan>, id: string, preset: Extract<ObjectPreset, { shape: 'rect' | 'box' }>): void {
  const f = d.fixtures.find((item) => item.id === id);
  if (!f || f.shape !== preset.shape || f.category === 'soffit')
    throw new EditBlocked(preset.shape === 'box' ? 'That one stands on the floor. Pick something for the wall.' : 'That one goes on a wall. Pick something for the floor.');
  adjustFixture(d, id, objectPresetDimensions(d.settings, preset));
  updateFixture(d, id, { category: preset.category, label: preset.label, assetId: preset.assetId, materialId: undefined, partMaterials: undefined });
}

/** Move a volume fixture along its attachment, preserving shape and dimensions. */
export function moveFixtureOnSurface(
  d: Draft<Plan>,
  id: string,
  at: { x: number; y: number; z: number; yaw?: number },
): boolean {
  const f = d.fixtures.find((item) => item.id === id);
  if (!f || f.shape === 'point' || f.locked) return false;
  if (f.shape === 'box') {
    if (f.x === at.x && f.y === at.y && (at.yaw === undefined || f.yaw === at.yaw)) return false;
    updateFixture(d, id, { x: at.x, y: at.y, ...(at.yaw === undefined ? {} : { yaw: at.yaw }) });
    return true;
  }
  const attachment = f.attachment;
  const wall = d.walls.find((item) => item.id === attachment.wallId);
  if (!wall || wall.demolish) return false;
  const { along, length } = locateOnWall(d, wall, at);
  if (f.width > length || f.height > wall.height) return false;
  const half = f.width / 2;
  const offset = Math.max(half, Math.min(length - half, along));
  const z = Math.max(0, Math.min(wall.height - f.height, at.z));
  if (offset === attachment.offset && z === f.z) return false;
  updateFixture(d, id, { z, attachment: { ...attachment, offset } });
  return true;
}

export function deleteFixture(d: Draft<Plan>, id: string): void {
  const f = d.fixtures.find((item) => item.id === id);
  if (!f || f.locked) return;
  if (f.scanKey && !d.settings.ignoredScanFixtures.includes(f.scanKey)) d.settings.ignoredScanFixtures.push(f.scanKey);
  d.fixtures = d.fixtures.filter((item) => item.id !== id);
}

export function upsertRoom(
  d: Draft<Plan>,
  seed: Vec2,
  patch: Partial<Omit<Room, 'id' | 'seed'>>,
  existingId?: string,
  preferredId?: string,
): string {
  const r = existingId ? d.rooms.find((x) => x.id === existingId) : undefined;
  if (r) {
    Object.assign(r, patch);
    return r.id;
  }
  const id = preferredId ?? newId('r');
  d.rooms.push(RoomSchema.parse({ ...patch, id, seed: { ...seed }, name: patch.name ?? 'Room' }));
  return id;
}

/** How far to the side of a wall's own line a corner can be and still be its corner, inches. */
const OUT_OF_LINE_IN = 3;
/** How far past a corner a real wall can run and be cut back to it, inches: the scan of the next wall's edge. */
const CORNER_PAST_IN = 18;
/**
 * Where a real wall's ends go so it meets the ones already traced: their corners, or where the lines cross. A
 * traced wall stops where the scan saw it last, a foot or so short of the corner, so one that ends loose nearby
 * is carried to the corner too (its loose end moves in `d`). Inches.
 */
export function meetRealWalls(d: Draft<Plan>, a: Vec2, b: Vec2, tol: number): { a: Vec2; b: Vec2 } {
  const real = d.walls.filter((w) => w.kind === 'existing' && !w.demolish);
  const uses = (id: string) => d.walls.filter((w) => w.a === id || w.b === id).length;
  const lines = real.map((w) => wallEnds(d as Plan, w as Wall));
  // Only corners on its own line: a wall is made longer or shorter to meet another, never turned to reach it.
  const len = dist(a, b) || 1;
  const inLine = (p: Vec2) => Math.abs((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / len <= OUT_OF_LINE_IN;
  const met = snapWallEnds(lines, d.nodes.filter((n) => uses(n.id) > 1 && inLine(n)), a, b, tol);
  // Nothing crosses there: carry on from a loose end in line with it.
  const loose = snapWallEnds([], d.nodes.filter((n) => uses(n.id) === 1 && inLine(n)), a, b, tol);
  const ends = { a: dist(met.a, a) < 1e-6 ? loose.a : met.a, b: dist(met.b, b) < 1e-6 ? loose.b : met.b };
  for (const p of [ends.a, ends.b])
    for (const w of real) {
      const e = wallEnds(d as Plan, w as Wall);
      const len = dist(e.a, e.b);
      if (len < 1 || Math.abs(((p.x - e.a.x) * (e.b.y - e.a.y) - (p.y - e.a.y) * (e.b.x - e.a.x)) / len) > 0.6) continue;
      for (const id of [w.a, w.b]) {
        const node = d.nodes.find((n) => n.id === id)!;
        const gap = dist(node, p);
        // Short of the corner: carried to it. A little past it: cut back. Further along is a wall meeting it midway.
        const short = dist(node, p) <= tol + 1 && Math.max(dist(e.a, p), dist(e.b, p)) > len - 1e-6;
        if (uses(id) === 1 && gap > 1e-6 && (short || gap <= CORNER_PAST_IN)) moveNode(d, id, { ...p });
      }
    }
  return ends;
}

/** How far two hand-made picks can be off a square line together, inches, and the most a wall is turned for it. */
const PICKS_OFF_IN = 4;
const MOST_TURN = Math.sin((12 * Math.PI) / 180);
/**
 * A wall traced by hand from two picks, turned square with the longest real wall when the picks are only
 * inches off it. A wall that is truly at an angle stays there. `held` is the end that is on a corner already.
 */
export function squareToRealWalls(plan: Plan, a: Vec2, b: Vec2, held: 'a' | 'b' | null = null): { a: Vec2; b: Vec2 } {
  const lines = plan.walls.filter((w) => w.kind === 'existing' && !w.demolish).map((w) => wallEnds(plan, w));
  const len = dist(a, b);
  if (!lines.length || len < 1) return { a, b };
  const longest = lines.reduce((m, l) => (dist(l.a, l.b) > dist(m.a, m.b) ? l : m));
  const u = norm(sub(longest.b, longest.a)), dir = norm(sub(b, a));
  for (const axis of [u, { x: -u.y, y: u.x }]) {
    const off = Math.abs(dir.x * axis.y - dir.y * axis.x);
    if (off > MOST_TURN || off * len > PICKS_OFF_IN) continue;
    const to = scale(axis, dir.x * axis.x + dir.y * axis.y > 0 ? len : -len);
    if (held === 'a') return { a, b: add(a, to) };
    if (held === 'b') return { a: sub(b, to), b };
    const mid = scale(add(a, b), 0.5);
    return { a: sub(mid, scale(to, 0.5)), b: add(mid, scale(to, 0.5)) };
  }
  return { a, b };
}

/**
 * The short wall between two loose ends of real walls, where a wall steps in or out: a chimney breast, the
 * side of an opening. Added only where `seen` says the scan has wall all the way between them. Returns its id.
 */
export function addReturnWall(d: Draft<Plan>, wallId: string, reach: number, seen: (a: Vec2, b: Vec2) => boolean): string | null {
  const wall = d.walls.find((w) => w.id === wallId);
  if (!wall) return null;
  const loose = (id: string) => d.walls.filter((w) => w.a === id || w.b === id).length === 1;
  const at = (id: string) => d.nodes.find((n) => n.id === id)!;
  // It comes straight off one wall's corner to the other wall's line; that wall then ends there.
  let best: { corner: Vec2; foot: Vec2; node: string; cost: number } | null = null;
  const consider = (cornerId: string, w: { a: string; b: string }, node: string) => {
    const corner = { ...at(cornerId) }, end = at(node), other = at(w.a === node ? w.b : w.a);
    const len = dist(end, other);
    if (len < 1) return;
    const u = norm(sub(end, other));
    const t = (corner.x - other.x) * u.x + (corner.y - other.y) * u.y;
    const foot = add(other, scale(u, t));
    const step = dist(corner, foot), moved = Math.abs(t - len);
    if (t < 1 || step < 2 || step > reach || moved > (t < len ? CORNER_PAST_IN : reach / 2)) return;
    if ((best && step + moved >= best.cost) || !seen(foot, corner)) return;
    best = { corner, foot, node, cost: step + moved };
  };
  for (const end of [wall.a, wall.b].filter(loose))
    for (const other of d.walls) {
      if (other.id === wallId || other.kind !== 'existing' || other.demolish) continue;
      for (const id of [other.a, other.b].filter(loose)) {
        consider(id, wall, end);
        consider(end, other, id);
      }
    }
  if (!best) return null;
  const { corner, foot, node } = best as { corner: Vec2; foot: Vec2; node: string };
  moveNode(d, node, foot);
  return addWallBetween(d, foot, corner, { height: wall.height, thickness: wall.thickness, kind: 'existing', source: 'capture', evidence: 'measured' });
}

/**
 * Walls that newly close off a space make it a room, so it can be named and
 * finished without a separate step. A space that was already closed and left
 * unnamed stays that way. One split off another keeps its floor and ceiling.
 * Returns the new rooms' ids.
 */
export function nameNewRooms(d: Draft<Plan>, before: Plan): string[] {
  const known = new Set(findRoomFaces(before).map((f) => f.key));
  const faces = findRoomFaces(d as Plan);
  const named = new Set(resolveRooms(d as Plan, faces).map((r) => r.face?.key));
  const was = resolveRooms(before);
  return faces
    .filter((f) => !known.has(f.key) && !named.has(f.key))
    // The middle of an L or U can lie outside it.
    .map((f) => {
      const seed = faceAt(faces, f.center) === f ? f.center : openSpot(f.inner, f.holes);
      const from = faceAt(was.flatMap((r) => r.face ?? []), seed), old = from && was.find((r) => r.face === from)?.room;
      const kept = old && { finish: old.finish, floorMaterialId: old.floorMaterialId, ceilingType: old.ceilingType, ceilingHeight: old.ceilingHeight, ceilingPaint: old.ceilingPaint, ceilingMaterialId: old.ceilingMaterialId };
      return upsertRoom(d, seed, { ...kept, name: nextRoomName(d.rooms) });
    });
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

// --- Ceiling ----------------------------------------------------------------------

/** A soffit pointed out along a duct or beam: its center line, width and underside (inches). */
export function addSoffitAlong(d: Draft<Plan>, a: Vec2, b: Vec2, width: number, bottom: number): string | null {
  if (dist(a, b) < 6) return null;
  const id = newId('sf');
  const meta = { id, label: 'Soffit', category: 'soffit', kind: 'new', source: 'manual', locked: false } as const;
  d.fixtures.push(boxFixture(meta, soffitPoly(a, b, width), bottom, 12, Math.atan2(b.y - a.y, b.x - a.x), true));
  return id;
}

export function setSoffitWidth(d: Draft<Plan>, id: string, width: number): boolean {
  if (width < 2 || !d.fixtures.some((f) => f.id === id && f.category === 'soffit')) return false;
  updateFixture(d, id, { depth: width });
  return true;
}

/** Record the measured joist underside; planned walls still at the old default follow it. */
export function setJoistHeight(d: Draft<Plan>, height: number): void {
  const old = d.settings.wallHeight;
  d.settings.joistHeight = height;
  d.settings.wallHeight = Math.round(height);
  for (const wall of d.walls) {
    if (wall.kind !== 'new' || Math.abs(wall.height - old) >= 0.01) continue;
    let minimum = 0;
    for (const opening of d.openings)
      if (opening.wallId === wall.id) minimum = Math.max(minimum, opening.sill + opening.height);
    for (const fixture of d.fixtures)
      if (fixture.shape === 'rect' && fixture.attachment.wallId === wall.id)
        minimum = Math.max(minimum, fixture.z + fixture.height);
    wall.height = Math.max(Math.round(height), minimum);
  }
}

export function setSoffitBottom(d: Draft<Plan>, id: string, bottom: number): void {
  if (bottom > 0 && d.fixtures.some((f) => f.id === id)) updateFixture(d, id, { z: bottom });
}

/** Ceiling height and type for a room (its overrides or the plan default). */
export function roomCeiling(
  plan: AnyPlan,
  room?: Room | null,
): { height: number; type: Plan['settings']['ceilingType'] } {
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
  const oldNodes = new Map<string, Vec2>();
  for (const id of [w.a, w.b]) {
    const node = nodeById(d, id);
    if (!node) continue;
    oldNodes.set(id, { x: node.x, y: node.y });
    node.x += delta.x;
    node.y += delta.y;
  }
  // Point fixtures store plan coordinates rather than a distance from node a.
  for (const fixture of d.fixtures) {
    if (fixture.shape !== 'point' || fixture.attachment.kind !== 'wall' || fixture.attachment.wallId !== wallId)
      continue;
    fixture.x += delta.x;
    fixture.y += delta.y;
  }
  settleAround(d, oldNodes, wallId);
}

/** Real (existing) <-> planned (new) wall. */
export function setWallKind(d: Draft<Plan>, wallId: string, kind: 'new' | 'existing'): void {
  const w = d.walls.find((x) => x.id === wallId);
  if (!w) return;
  if (kind === 'new' && d.cutouts.some((c) => c.wallId === wallId))
    throw new EditBlocked('Remove the cut-outs before marking this wall as planned.');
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
  const from = nodeById(d, fromId);
  if (!from || !nodeById(d, intoId)) return;
  const previousStart = { x: from.x, y: from.y };
  const rebased = new Set<string>();
  for (const w of d.walls) {
    if (w.a === fromId) {
      w.a = intoId;
      rebased.add(w.id);
    }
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
  for (const w of wallsAtNode(d, intoId)) {
    if (rebased.has(w.id)) rebaseWallAttachments(d, w, previousStart);
    settleWallAttachments(d, w);
  }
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

/** Legacy callers can still reverse both properties together. */
export function flipOpening(d: Draft<Plan>, openingId: string, part: 'hinge' | 'swing' | 'both' = 'both'): void {
  const o = d.openings.find((x) => x.id === openingId);
  if (!o) return;
  if (part !== 'swing') o.hinge = o.hinge === 'a' ? 'b' : 'a';
  if (part !== 'hinge') o.swing = o.swing === 'left' ? 'right' : 'left';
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
  if (!inLine.length) return { error: 'No wall in the plan there. Add it with Real wall, or Setup > Import Quest room, first.' };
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
      return addWallBetween(d, near, endPt, {
        height: host.w.height,
        thickness: host.w.thickness,
        kind: host.w.kind,
        source: host.w.source,
        evidence: host.w.evidence,
      });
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
export function addCutout(
  d: Draft<Plan>,
  wallId: string,
  points: { u: number; v: number }[],
  preferredId?: string,
): string | null {
  const w = d.walls.find((x) => x.id === wallId);
  if (!w || w.kind !== 'existing' || points.length < 3) return null;
  const len = wallLength(d, w as Wall);
  const pts = points.map((p) => ({
    u: Math.min(len, Math.max(0, Math.round(p.u * 4) / 4)),
    v: Math.min(w.height, Math.max(0, Math.round(p.v * 4) / 4)),
  }));
  const us = pts.map((p) => p.u);
  const vs = pts.map((p) => p.v);
  if (Math.max(...us) - Math.min(...us) < CUTOUT_MIN_IN || Math.max(...vs) - Math.min(...vs) < CUTOUT_MIN_IN)
    return null;
  if (Math.abs(polygonArea(pts)) < CUTOUT_MIN_IN * CUTOUT_MIN_IN || !isSimplePolygon(pts.map(({ u, v }) => [u, v])))
    return null;
  const id = preferredId ?? newId('c');
  d.cutouts.push({
    id,
    wallId,
    points: pts,
    color: '#f59e0b',
    evidence: 'manual',
    confidence: null,
    locked: false,
  } as Cutout);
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

/** Clamp a dragged opening to its current free interval; it cannot jump across another opening. */
export function slideOpening(d: Draft<Plan>, id: string, offset: number): boolean {
  const o = d.openings.find((x) => x.id === id);
  const wall = o && d.walls.find((w) => w.id === o.wallId);
  if (!o || !wall || o.locked) return false;
  const half = o.width / 2;
  let lo = half + OPENING_END_CLEARANCE,
    hi = wallLength(d, wall as Wall) - half - OPENING_END_CLEARANCE;
  for (const other of d.openings) {
    if (other.id === id || other.wallId !== o.wallId) continue;
    const gap = half + other.width / 2 + OPENING_GAP;
    if (other.offset < o.offset) lo = Math.max(lo, other.offset + gap);
    else hi = Math.min(hi, other.offset - gap);
  }
  if (lo > hi) return false;
  return moveOpening(d, id, Math.max(lo, Math.min(hi, offset)));
}

export function setOpeningHeight(d: Draft<Plan>, id: string, height: number): boolean {
  const o = d.openings.find((x) => x.id === id);
  const wall = o && d.walls.find((w) => w.id === o.wallId);
  if (!o || !wall || o.locked || !Number.isFinite(height) || height <= 0 || o.sill + height > wall.height) return false;
  o.height = height;
  return true;
}

export function setOpeningSill(d: Draft<Plan>, id: string, sill: number): boolean {
  const o = d.openings.find((x) => x.id === id);
  const wall = o && d.walls.find((w) => w.id === o.wallId);
  if (
    !o ||
    !wall ||
    o.locked ||
    !Number.isFinite(sill) ||
    sill < 0 ||
    sill + o.height > wall.height ||
    (o.type === 'door' && sill !== 0)
  )
    return false;
  o.sill = sill;
  return true;
}

export function cutoutBounds(c: Pick<Cutout, 'points'>) {
  let u = Infinity,
    v = Infinity,
    right = -Infinity,
    top = -Infinity;
  for (const p of c.points) {
    u = Math.min(u, p.u);
    v = Math.min(v, p.v);
    right = Math.max(right, p.u);
    top = Math.max(top, p.v);
  }
  return { u, v, width: right - u, height: top - v };
}

export function moveCutout(d: Draft<Plan>, id: string, du: number, dv: number): boolean {
  const c = d.cutouts.find((x) => x.id === id);
  const w = c && d.walls.find((x) => x.id === c.wallId);
  if (!c || !w || c.locked || !Number.isFinite(du) || !Number.isFinite(dv)) return false;
  const b = cutoutBounds(c);
  du = Math.max(-b.u, Math.min(wallLength(d, w as Wall) - b.u - b.width, du));
  dv = Math.max(-b.v, Math.min(w.height - b.v - b.height, dv));
  for (const p of c.points) {
    p.u += du;
    p.v += dv;
  }
  return true;
}

export function setCutoutBounds(
  d: Draft<Plan>,
  id: string,
  size: { width?: number; height?: number; sill?: number },
): boolean {
  const c = d.cutouts.find((x) => x.id === id);
  const w = c && d.walls.find((x) => x.id === c.wallId);
  if (!c || !w || c.locked) return false;
  const b = cutoutBounds(c);
  const width = size.width ?? b.width,
    height = size.height ?? b.height,
    sill = size.sill ?? b.v;
  const length = wallLength(d, w as Wall);
  if (
    ![width, height, sill].every(Number.isFinite) ||
    width < CUTOUT_MIN_IN ||
    height < CUTOUT_MIN_IN ||
    width > length ||
    sill < 0 ||
    sill + height > w.height ||
    b.width <= 0 ||
    b.height <= 0
  )
    return false;
  const u = Math.min(b.u, length - width);
  if ((((Math.abs(polygonArea(c.points)) * width) / b.width) * height) / b.height < CUTOUT_MIN_IN * CUTOUT_MIN_IN)
    return false;
  for (const p of c.points) {
    p.u = u + ((p.u - b.u) * width) / b.width;
    p.v = sill + ((p.v - b.v) * height) / b.height;
  }
  return true;
}

/** In plan x/z coordinates, A is on the viewer's left on the positive
 * side of A -> B. Keep the previous side within two inches of the wall axis. */
export function openingLeftIsA(a: Vec2, b: Vec2, viewer: Vec2, previous = true): boolean {
  const dx = b.x - a.x, dy = b.y - a.y;
  const side = dx * (viewer.y - a.y) - dy * (viewer.x - a.x);
  return Math.abs(side) <= 2 * Math.hypot(dx, dy) ? previous : side > 0;
}

/** Exact distance from a wall endpoint to the nearer edge of the opening. */
export function setOpeningGap(d: Draft<Plan>, id: string, fromA: boolean, gap: number): boolean {
  const o = d.openings.find(item => item.id === id);
  const wall = o && d.walls.find(item => item.id === o.wallId);
  if (!o || !wall || o.locked || wall.locked || wall.demolish || !Number.isFinite(gap) ||
      gap < OPENING_END_CLEARANCE) return false;
  const center = gap + o.width / 2;
  const offset = fromA ? center : wallLength(d, wall) - center;
  return setOpeningBounds(d, id, { offset, width: o.width, height: o.height, sill: o.sill });
}

/** Atomic resize of the opening rectangle, preserving the requested edges. */
export function setOpeningBounds(
  d: Draft<Plan>,
  id: string,
  bounds: { offset: number; width: number; height: number; sill: number },
): boolean {
  const o = d.openings.find((x) => x.id === id),
    w = o && d.walls.find((x) => x.id === o.wallId);
  if (
    !o ||
    !w ||
    o.locked ||
    !Object.values(bounds).every(Number.isFinite) ||
    bounds.width <= 0 ||
    bounds.height <= 0 ||
    bounds.sill < 0 ||
    bounds.sill + bounds.height > w.height ||
    (o.type === 'door' && bounds.sill !== 0)
  )
    return false;
  const offset = clampOpeningOffset(wallLength(d, w as Wall), bounds.width, bounds.offset);
  if (
    offset === null ||
    Math.abs(offset - bounds.offset) > 1e-6 ||
    openingOverlaps(d, o.wallId, offset, bounds.width, id)
  )
    return false;
  Object.assign(o, bounds);
  return true;
}

/** Move one freehand vertex, rejecting any invalid outline atomically. */
export function moveCutoutVertex(
  d: Draft<Plan>,
  id: string,
  index: number,
  u: number,
  v: number,
  snap = 0.75,
): boolean {
  const c = d.cutouts.find((x) => x.id === id),
    w = c && d.walls.find((x) => x.id === c.wallId);
  if (
    !c ||
    !w ||
    c.locked ||
    w.locked ||
    w.demolish ||
    !Number.isInteger(index) ||
    index < 0 ||
    index >= c.points.length ||
    !Number.isFinite(u + v)
  )
    return false;
  const length = wallLength(d, w);
  u = Math.max(0, Math.min(length, u));
  v = Math.max(0, Math.min(w.height, v));
  const prev = c.points[(index + c.points.length - 1) % c.points.length],
    next = c.points[(index + 1) % c.points.length];
  const axis = (value: number, a: number, b: number) =>
    Math.min(Math.abs(value - a), Math.abs(value - b)) <= snap
      ? Math.abs(value - a) <= Math.abs(value - b)
        ? a
        : b
      : value;
  u = axis(u, prev.u, next.u);
  v = axis(v, prev.v, next.v);
  const points = c.points.map((p, i) => (i === index ? { u, v } : { u: p.u, v: p.v }));
  if (Math.abs(polygonArea(points)) < CUTOUT_MIN_IN * CUTOUT_MIN_IN || !isSimplePolygon(points.map((p) => [p.u, p.v])))
    return false;
  c.points[index] = { u, v };
  return true;
}

type DuplicateKind = 'fixture' | 'door' | 'cutout';
/** Closest free slot to the right, then left, with a six-inch separation. */
function freeSlot(
  length: number,
  width: number,
  center: number,
  occupied: { lo: number; hi: number }[],
  edge = 0,
): number | null {
  const half = width / 2,
    min = edge + half,
    max = length - edge - half,
    gap = 6;
  if (min > max) return null;
  const choices = [center + width + gap, center - width - gap, min, max];
  for (const interval of occupied) choices.push(interval.hi + half + gap, interval.lo - half - gap);
  const okay = choices.filter(
    (x) =>
      x >= min - 1e-7 &&
      x <= max + 1e-7 &&
      occupied.every((i) => x - half >= i.hi + gap - 1e-7 || x + half <= i.lo - gap + 1e-7),
  );
  okay.sort((a, b) => Number(a < center) - Number(b < center) || Math.abs(a - center) - Math.abs(b - center));
  return okay[0] ?? null;
}
export function duplicateItem(d: Draft<Plan>, kind: DuplicateKind, id: string): string | null {
  if (kind === 'door') {
    const o = d.openings.find((x) => x.id === id),
      w = o && d.walls.find((x) => x.id === o.wallId);
    if (!o || !w || o.locked || w.locked || w.demolish) return null;
    const offset = freeSlot(
      wallLength(d, w),
      o.width,
      o.offset,
      d.openings
        .filter((x) => x.wallId === w.id)
        .map((x) => ({ lo: x.offset - x.width / 2, hi: x.offset + x.width / 2 })),
      OPENING_END_CLEARANCE,
    );
    if (offset === null) return null;
    const copy = OpeningSchema.parse({
      ...o,
      id: newId('op'),
      offset,
      locked: false,
      fromScan: false,
      evidence: 'manual',
      confidence: null,
    });
    d.openings.push(copy);
    return copy.id;
  }
  if (kind === 'cutout') {
    const c = d.cutouts.find((x) => x.id === id),
      w = c && d.walls.find((x) => x.id === c.wallId);
    if (!c || !w || c.locked || w.locked || w.demolish) return null;
    const b = cutoutBounds(c);
    const offset = freeSlot(
      wallLength(d, w),
      b.width,
      b.u + b.width / 2,
      d.cutouts
        .filter((x) => x.wallId === w.id)
        .map((x) => {
          const bounds = cutoutBounds(x);
          return { lo: bounds.u, hi: bounds.u + bounds.width };
        }),
    );
    if (offset === null) return null;
    const delta = offset - b.u - b.width / 2,
      copyId = newId('cut');
    d.cutouts.push({
      ...c,
      id: copyId,
      locked: false,
      evidence: 'manual',
      confidence: null,
      points: c.points.map((p) => ({ u: p.u + delta, v: p.v })),
    });
    return copyId;
  }
  const f = d.fixtures.find((x) => x.id === id);
  if (!f || f.locked) return null;
  const copyId = newId('fx');
  if (f.attachment.kind === 'wall') {
    const attachment = f.attachment,
      w = d.walls.find((x) => x.id === attachment.wallId);
    if (!w || w.locked || w.demolish) return null;
    const length = wallLength(d, w),
      { a, b } = wallEnds(d, w);
    const current = f.shape === 'point' ? locateOnWall(d, w, f).along : attachment.offset;
    const occupied = d.fixtures.flatMap((x) =>
      x.attachment.kind === 'wall' && x.attachment.wallId === w.id && x.attachment.side === attachment.side
        ? [
            {
              lo: (x.shape === 'point' ? locateOnWall(d, w, x).along : x.attachment.offset) - x.width / 2,
              hi: (x.shape === 'point' ? locateOnWall(d, w, x).along : x.attachment.offset) + x.width / 2,
            },
          ]
        : [],
    );
    const offset = freeSlot(length, f.width, current, occupied);
    if (offset === null) return null;
    const shift = offset - current;
    return placeFixture(
      d,
      {
        ...f,
        x: f.x + ((b.x - a.x) * shift) / length,
        y: f.y + ((b.y - a.y) * shift) / length,
        attachment: { ...attachment, offset },
        locked: false,
        source: 'manual',
        scanKey: undefined,
      },
      copyId,
    );
  }
  return placeFixture(d, { ...f, x: f.x + f.width + 6, locked: false, source: 'manual', scanKey: undefined, relocatedFrom: undefined }, copyId);
}

export function centerItemOnWall(d: Draft<Plan>, kind: DuplicateKind, id: string): boolean {
  if (kind === 'door') {
    const o = d.openings.find((x) => x.id === id),
      w = o && d.walls.find((x) => x.id === o.wallId);
    return (
      !!o &&
      !!w &&
      !w.locked &&
      !w.demolish &&
      setOpeningBounds(d, id, { offset: wallLength(d, w) / 2, width: o.width, height: o.height, sill: o.sill })
    );
  }
  if (kind === 'cutout') {
    const c = d.cutouts.find((x) => x.id === id),
      w = c && d.walls.find((x) => x.id === c.wallId);
    if (!c || !w || w.locked || w.demolish) return false;
    const b = cutoutBounds(c);
    return moveCutout(d, id, (wallLength(d, w) - b.width) / 2 - b.u, 0);
  }
  const f = d.fixtures.find((x) => x.id === id);
  if (f?.shape !== 'rect' || f.locked) return false;
  const w = d.walls.find((x) => x.id === f.attachment.wallId);
  if (!w || w.locked || w.demolish || f.width > wallLength(d, w)) return false;
  updateFixture(d, id, { attachment: { ...f.attachment, offset: wallLength(d, w) / 2 } });
  return true;
}

/** Nearest parallel wall with positive longitudinal overlap, measured face to face. */
export function nearestParallelWall(
  plan: AnyPlan,
  id: string,
  accept?: (other: Wall, gap: number) => boolean,
): { id: string; gap: number; normal: Vec2 } | null {
  const w = plan.walls.find((x) => x.id === id);
  if (!w || w.demolish) return null;
  const { a, b } = wallEnds(plan, w),
    len = wallLength(plan, w);
  if (len < 0.5) return null;
  const dx = (b.x - a.x) / len,
    dy = (b.y - a.y) / len,
    nx = -dy,
    ny = dx;
  let best: { id: string; gap: number; normal: Vec2 } | null = null;
  for (const other of plan.walls) {
    if (other.id === id || other.demolish) continue;
    const ends = wallEnds(plan, other),
      l = wallLength(plan, other);
    if (l < 0.5) continue;
    if (Math.abs(dx * (ends.b.y - ends.a.y) - dy * (ends.b.x - ends.a.x)) > l * 0.002) continue;
    const u = (ends.a.x - a.x) * dx + (ends.a.y - a.y) * dy,
      v = (ends.b.x - a.x) * dx + (ends.b.y - a.y) * dy;
    if (Math.min(len, Math.max(u, v)) - Math.max(0, Math.min(u, v)) <= 0.5) continue;
    const center = (ends.a.x - a.x) * nx + (ends.a.y - a.y) * ny;
    const gap = Math.abs(center) - (w.thickness + other.thickness) / 2;
    if (gap < 0 || (best && best.gap <= gap) || (accept && !accept(other, gap))) continue;
    const sign = Math.sign(center);
    best = { id: other.id, gap, normal: { x: nx * sign, y: ny * sign } };
  }
  return best;
}
