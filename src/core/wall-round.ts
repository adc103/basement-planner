import type { Draft } from 'immer';
import { add, cross, dist, dot, intersectLines, norm, scale, sub, type Vec2 } from './geom2d.js';
import { addWallBetween, findNodeNear, moveNode, nameNewRooms, wallEnds, wallsAtNode } from './ops.js';
import type { Plan } from './plan.js';

/**
 * A room traced by pinching each of its real walls once, in order: nothing else is known about the room, and
 * its corners (often behind furniture) are worked out where the walls' lines cross. Inches, plan space.
 */

/** One pinch on a wall: the spot on its face, and which way the face looks (into the room). */
export interface WallPick {
  p: Vec2;
  n: Vec2;
  /** How much of the wall `n` was read from, inches: 0 when it is the headset's own idea of one spot. */
  spread?: number;
}
/** One wall of the round: the pinches on it. `on` is the wall already in the plan that it is the other side of. */
export interface Side {
  picks: readonly WallPick[];
  on?: { id: string; a: Vec2; b: Vec2; thickness: number };
}
export interface RoundLine {
  /** On the wall's middle line. */
  o: Vec2;
  u: Vec2;
  n: Vec2;
}
export interface Round {
  lines: RoundLine[];
  /** Each wall's two ends, in the order walked. */
  ends: [Vec2, Vec2][];
  closed: boolean;
}

const deg = Math.PI / 180;
/** Picks on one wall this far apart give its direction better than the headset's idea of which way it faces. */
const SPREAD_IN = 24;
/** A face this close to square with the rest is square: the headset is off by several degrees. */
const FACE_OFF = 15 * deg;
/** One pinch is squared from this far off: curtains and short steps read badly, and a wall truly at an angle is nearly always at 45. */
const ONE_PINCH_OFF = 20 * deg;
/** Two picks can be this far off square together, inches. */
const PICKS_OFF_IN = 5;
/** Pinches are this far from a wall's line at most, inches. */
const NEAR_IN = 4;
/** How far past a corner a pinch can seem to be, inches. */
const PAST_IN = 6;

/** Spots on one flat wall stray this far from it at most, inches: real ones are not quite flat. */
const FLAT_IN = 1.6;
/**
 * The wall at `pick`, from spots read either side of it at the same time. Those on something else (furniture, the
 * next wall, through a doorway) are left out; with too few on the wall it is as the headset saw it.
 */
export function readWall(pick: WallPick, spots: readonly Vec2[]): WallPick {
  const all = [pick.p, ...spots];
  let best: Vec2[] = [];
  for (const s of spots) {
    const l = dist(s, pick.p);
    if (l < 4) continue;
    const u = scale(sub(s, pick.p), 1 / l);
    // Across the line of sight of the face, or it is another wall.
    if (Math.abs(dot(u, pick.n)) > 0.5) continue;
    const on = all.filter((q) => Math.abs(cross(u, sub(q, pick.p))) <= FLAT_IN);
    if (on.length > best.length) best = on;
  }
  if (best.length < 4) return pick;
  const m = mean(best);
  let xx = 0, xy = 0, yy = 0;
  for (const q of best) { const d = sub(q, m); xx += d.x * d.x; xy += d.x * d.y; yy += d.y * d.y; }
  const at = Math.atan2(2 * xy, xx - yy) / 2, u = { x: Math.cos(at), y: Math.sin(at) };
  const along = best.map((q) => dot(sub(q, m), u)), spread = Math.max(...along) - Math.min(...along);
  if (spread < 12) return pick;
  const side = dot({ x: -u.y, y: u.x }, pick.n) > 0 ? 1 : -1;
  return { p: add(m, scale(u, dot(sub(pick.p, m), u))), n: { x: -u.y * side, y: u.x * side }, spread };
}

const mean = (v: Vec2[]) => scale(v.reduce(add), 1 / v.length);

function rawDirection(side: Side): { u: Vec2; spread: number } {
  const n = norm(mean(side.picks.map((k) => scale(k.n, 1 + (k.spread ?? 0)))));
  const along = { x: -n.y, y: n.x };
  const by = [...side.picks].sort((a, b) => dot(a.p, along) - dot(b.p, along));
  const a = by[0]!.p, b = by.at(-1)!.p, spread = dist(a, b);
  if (spread >= SPREAD_IN) return { u: norm(sub(b, a)), spread };
  // One pinch, but read across some of the wall.
  return { u: along, spread: Math.max(...side.picks.map((k) => k.spread ?? 0)) };
}

/** The angle from `axis` to `u`, a quarter turn either way being the same: -45 to 45 degrees. */
function offAxis(u: Vec2, axis: number): number {
  const q = Math.PI / 2;
  const a = Math.atan2(u.y, u.x) - axis;
  return a - Math.round(a / q) * q;
}

/** Which way the house runs: real walls in the plan when there are any, else what the pinched walls agree on. */
export function roundAxis(sides: readonly Side[], plan?: Plan): number {
  const real = (plan?.walls ?? []).filter((w) => w.kind === 'existing' && !w.demolish).map((w) => wallEnds(plan!, w));
  if (real.length) {
    const l = real.reduce((m, w) => (dist(w.a, w.b) > dist(m.a, m.b) ? w : m));
    return Math.atan2(l.b.y - l.a.y, l.b.x - l.a.x);
  }
  const dirs = sides.map((s) => ({ ...rawDirection(s) })).map((d) => ({ u: d.u, w: 1 + d.spread / 12 }));
  if (!dirs.length) return 0;
  // The direction most of them agree with, then their average.
  const agree = (d: { u: Vec2 }) => {
    const axis = Math.atan2(d.u.y, d.u.x);
    return dirs.filter((e) => Math.abs(offAxis(e.u, axis)) <= FACE_OFF).reduce((s, e) => s + e.w, 0);
  };
  const best = dirs.reduce((m, d) => (agree(d) > agree(m) + 1e-9 ? d : m));
  const axis = Math.atan2(best.u.y, best.u.x);
  let sum = 0, w = 0;
  for (const d of dirs) {
    const off = offAxis(d.u, axis);
    if (Math.abs(off) <= FACE_OFF) { sum += off * d.w; w += d.w; }
  }
  return axis + sum / w;
}

function lineOf(side: Side, axis: number, thickness: number): RoundLine {
  const face = norm(mean(side.picks.map((k) => k.n)));
  const into = (u: Vec2): Vec2 => (dot({ x: -u.y, y: u.x }, face) > 0 ? { x: -u.y, y: u.x } : { x: u.y, y: -u.x });
  if (side.on) {
    const u = norm(sub(side.on.b, side.on.a));
    return { o: side.on.a, u, n: into(u) };
  }
  const raw = rawDirection(side), off = offAxis(raw.u, axis);
  const pinched = side.picks.length > 1 && raw.spread >= SPREAD_IN;
  const square = pinched ? Math.abs(Math.sin(off)) * raw.spread <= PICKS_OFF_IN && Math.abs(off) <= FACE_OFF : Math.abs(off) <= ONE_PINCH_OFF;
  const at = Math.atan2(raw.u.y, raw.u.x) - (square ? off : 0);
  const u = { x: Math.cos(at), y: Math.sin(at) }, n = into(u);
  return { o: sub(mean(side.picks.map((k) => k.p)), scale(n, thickness / 2)), u, n };
}

const crossing = (a: RoundLine, b: RoundLine) => (Math.abs(cross(a.u, b.u)) < 0.2 ? null : intersectLines({ p: a.o, d: a.u }, { p: b.o, d: b.u }));

/** Whether segments cross anywhere but at a shared end. */
function crosses(p: [Vec2, Vec2], q: [Vec2, Vec2]): boolean {
  const side = (a: Vec2, b: Vec2, c: Vec2) => cross(sub(b, a), sub(c, a));
  return side(...p, q[0]) * side(...p, q[1]) < -1e-6 && side(...q, p[0]) * side(...q, p[1]) < -1e-6;
}

/** Every pinch is on its own wall between its corners, and the room stays on the same hand all the way round. */
function holds(sides: readonly Side[], lines: RoundLine[], ends: [Vec2, Vec2][], closed: boolean): boolean {
  let hand = 0;
  for (let i = 0; i < sides.length; i++) {
    const [a, b] = ends[i]!, len = dist(a, b);
    if (len < 1) return false;
    const u = norm(sub(b, a));
    for (const { p } of sides[i]!.picks) {
      const t = dot(sub(p, a), u);
      if ((t < -PAST_IN && (closed || i > 0)) || (t > len + PAST_IN && (closed || i < sides.length - 1))) return false;
    }
    if (sides.length === 1) continue;
    const h = Math.sign(cross(u, lines[i]!.n));
    if (hand && h !== hand) return false;
    hand = h;
  }
  for (let i = 0; i < ends.length; i++) for (let j = i + 2; j < ends.length; j++) if (crosses(ends[i]!, ends[j]!)) return false;
  if (!closed) return true;
  // Once round, not a figure whose walls face outward.
  let turn = 0;
  for (let i = 0; i < ends.length; i++) {
    const u = norm(sub(ends[i]![1], ends[i]![0])), v = norm(sub(ends[(i + 1) % ends.length]![1], ends[(i + 1) % ends.length]![0]));
    turn += Math.atan2(cross(u, v), dot(u, v));
  }
  return Math.abs(turn - hand * 2 * Math.PI) < 0.01;
}

/** The walls the pinches give, closed into a room when they go all the way round. Null when they are out of order. */
export function roundWalls(sides: readonly Side[], thickness: number, axis: number): Round | null {
  const lines = sides.map((s) => lineOf(s, axis, thickness));
  if (!lines.length) return null;
  const corners: Vec2[] = [];
  for (let i = 1; i < lines.length; i++) {
    const c = crossing(lines[i - 1]!, lines[i]!);
    if (!c) return null;
    corners.push(c);
  }
  const last = lines.length - 1;
  if (last >= 2) {
    const c = crossing(lines[last]!, lines[0]!);
    if (c) {
      const ends = lines.map((_, i): [Vec2, Vec2] => [corners[i - 1] ?? c, corners[i] ?? c]);
      if (holds(sides, lines, ends, true)) return { lines, ends, closed: true };
    }
  }
  // Not round yet: the first and last walls reach as far as they were pinched.
  const reach = (i: number, from: Vec2 | undefined, first: boolean): Vec2 => {
    const l = lines[i]!;
    const spots = sides[i]!.picks.map((k) => add(l.o, scale(l.u, dot(sub(k.p, l.o), l.u))));
    if (!from) return first ? spots[0]! : spots.reduce((m, s) => (dist(s, spots[0]!) > dist(m, spots[0]!) ? s : m));
    return spots.reduce((m, s) => (dist(s, from) > dist(m, from) ? s : m));
  };
  const ends = lines.map((_, i): [Vec2, Vec2] => [
    corners[i - 1] ?? reach(i, corners[i], true),
    corners[i] ?? reach(i, corners[i - 1], false),
  ]);
  if (lines.length > 1 && !holds(sides, lines, ends, false)) return null;
  return { lines, ends, closed: false };
}

/** The real wall in the plan this pinch is on the other side of, if any. */
function planWallAt(plan: Plan, pick: WallPick): Side['on'] {
  for (const w of plan.walls) {
    if (w.kind !== 'existing' || w.demolish) continue;
    const { a, b } = wallEnds(plan, w), len = dist(a, b);
    if (len < 1) continue;
    const u = norm(sub(b, a)), t = dot(sub(pick.p, a), u);
    if (Math.abs(dot(u, pick.n)) > 0.3 || t < -PAST_IN || t > len + PAST_IN) continue;
    if (Math.abs(cross(u, sub(pick.p, a))) <= w.thickness / 2 + NEAR_IN) return { id: w.id, a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y }, thickness: w.thickness };
  }
  return undefined;
}

function sameWall(side: Side, line: RoundLine, thickness: number, pick: WallPick, squared: boolean): boolean {
  if (dot(line.n, pick.n) < 0.8) return false;
  const face = add(line.o, scale(line.n, (side.on?.thickness ?? thickness) / 2));
  const along = Math.min(...side.picks.map((k) => Math.abs(dot(sub(pick.p, k.p), line.u))));
  // Until a second wall says which way the house runs, the first one's direction is only roughly known.
  return Math.abs(dot(sub(pick.p, face), line.n)) <= NEAR_IN + along * (squared ? 0.02 : 0.09);
}

export type PickResult =
  | { sides: Side[]; round: Round; what: 'same' | 'next' | 'room' | 'done' }
  /** Nothing changes: the wall opposite, or one that does not follow on. */
  | { sides: null; why: 'across' | 'order' };

function inside(p: Vec2, ends: [Vec2, Vec2][]): boolean {
  let is = false;
  for (const [a, b] of ends) if (a.y > p.y !== b.y > p.y && p.x < a.x + ((p.y - a.y) / (b.y - a.y)) * (b.x - a.x)) is = !is;
  return is;
}

/** Add a pinch to the round. `plan` is without the round's own walls; `from` is where you pointed from. */
export function pickWallOfRound(sides: readonly Side[], pick: WallPick, from: Vec2, plan: Plan, thickness: number): PickResult {
  const start = (): PickResult => {
    const next: Side[] = [{ picks: [pick], on: planWallAt(plan, pick) }];
    return { sides: next, round: roundWalls(next, thickness, roundAxis(next, plan))!, what: 'next' };
  };
  const now = sides.length ? roundWalls(sides, thickness, roundAxis(sides, plan)) : null;
  if (!now) return start();
  const squared = sides.length > 1 || plan.walls.some((w) => w.kind === 'existing' && !w.demolish);
  // On a wall already pinched: a second pinch makes it more exact.
  const again = now.closed ? sides.findIndex((s, i) => sameWall(s, now.lines[i]!, thickness, pick, true)) : sameWall(sides.at(-1)!, now.lines.at(-1)!, thickness, pick, squared) ? sides.length - 1 : -1;
  if (again >= 0) {
    const next = sides.map((s, i) => (i === again ? { ...s, picks: [...s.picks, pick] } : s));
    const round = roundWalls(next, thickness, roundAxis(next, plan));
    if (round && round.closed === now.closed) return { sides: next, round, what: now.closed ? 'done' : 'same' };
    return { sides: null, why: 'order' };
  }
  // The room is complete and you are standing outside it: this is the next room.
  if (now.closed && !inside(from, now.ends)) return start();
  const next: Side[] = [...sides, { picks: [pick], on: planWallAt(plan, pick) }];
  const round = roundWalls(next, thickness, roundAxis(next, plan));
  if (round) return { sides: next, round, what: round.closed ? 'room' : 'next' };
  return { sides: null, why: Math.abs(dot(now.lines.at(-1)!.n, pick.n)) > 0.9 ? 'across' : 'order' };
}

/** The parts of a plan walls touch. */
const PARTS = ['nodes', 'walls', 'openings', 'cutouts', 'constraints', 'fixtures', 'rooms'] as const;

/** Put the round's walls in the plan as it was before the round began. Returns the rooms they close. */
export function drawRound(d: Draft<Plan>, base: Plan, sides: readonly Side[], round: Round, props: { height: number; thickness: number }): string[] {
  for (const k of PARTS) (d as Record<string, unknown>)[k] = structuredClone(base[k]);
  // The other side of a wall that is there already: only carried on to this room's corners, for the rest to join.
  round.ends.forEach(([a, b], i) => {
    const on = sides[i]!.on;
    if (!on) return;
    const u = norm(sub(on.b, on.a)), len = dist(on.a, on.b);
    for (const p of [a, b]) {
      const t = dot(sub(p, on.a), u);
      if (t >= -0.5 && t <= len + 0.5) continue;
      const from = t < 0 ? on.a : on.b, node = findNodeNear(d, from);
      if (node && wallsAtNode(d, node.id).length === 1) moveNode(d, node.id, p);
      else addWallBetween(d, from, p, { ...props, kind: 'existing', source: 'capture' });
    }
  });
  round.ends.forEach(([a, b], i) => {
    if (!sides[i]!.on) addWallBetween(d, a, b, { ...props, kind: 'existing', source: 'capture' });
  });
  return nameNewRooms(d, base);
}
