import { produce } from 'immer';
import { describe, expect, it } from 'vitest';
import { dist, type Vec2 } from '../src/core/geom2d';
import { addWallBetween } from '../src/core/ops';
import { createEmptyPlan, type Plan } from '../src/core/plan';
import { findRoomFaces } from '../src/core/rooms';
import { drawRound, pickWallOfRound, readWall, type Side, type WallPick } from '../src/core/wall-round';

const T = 4;
/** Pinches in the middle of each face of a room, clockwise from its corners, each facing `off` degrees and `bump` inches wrong. */
function faces(corners: [number, number][], off = 0, bump = 0): WallPick[] {
  return corners.map(([x, y], i) => {
    const [x1, y1] = corners[(i + 1) % corners.length]!, len = Math.hypot(x1 - x, y1 - y);
    const a = Math.atan2(x1 - x, -(y1 - y)) + ((i % 2 ? 1 : -1) * off * Math.PI) / 180;
    const n = { x: -(y1 - y) / len, y: (x1 - x) / len }, k = i % 3 ? bump : -bump;
    return { p: { x: (x + x1) / 2 + n.x * k, y: (y + y1) / 2 + n.y * k }, n: { x: Math.cos(a), y: Math.sin(a) } };
  });
}
function trace(picks: WallPick[], from: Vec2, plan: Plan = createEmptyPlan()) {
  let sides: Side[] = [], what: string[] = [], round = null as ReturnType<typeof last>;
  function last() { return null as null | Extract<ReturnType<typeof pickWallOfRound>, { round: unknown }>['round']; }
  for (const p of picks) {
    const r = pickWallOfRound(sides, p, from, plan, T);
    what.push(r.sides ? r.what : r.why);
    if (r.sides) { sides = r.sides; round = r.round; }
  }
  return { sides, what, round: round! };
}
const rect: [number, number][] = [[0, 0], [144, 0], [144, 120], [0, 120]];
const L: [number, number][] = [[0, 0], [200, 0], [200, 80], [90, 80], [90, 160], [0, 160]];

describe('tracing a room by pinching each wall once', () => {
  it('works the corners out where the walls meet, closed after the last wall', () => {
    const { what, round } = trace(faces(rect), { x: 70, y: 60 });
    expect(what).toEqual(['next', 'next', 'next', 'room']);
    expect(round.ends.map(([a, b]) => Math.round(dist(a, b)))).toEqual([148, 124, 148, 124]);
  });
  it('is square although the headset is 5 degrees out about each wall', () => {
    const { round } = trace(faces(rect, 5, 0.5), { x: 70, y: 60 });
    expect(round.closed).toBe(true);
    for (const [i, len] of [148, 124, 148, 124].entries()) expect(Math.abs(dist(...round.ends[i]!) - len)).toBeLessThan(1.5);
  });
  it('goes round the other way too', () => {
    expect(trace(faces(rect).reverse(), { x: 70, y: 60 }).what.at(-1)).toBe('room');
  });
  it('carries on round an L from any wall, although four of its walls close on their own', () => {
    for (let s = 0; s < 6; s++) {
      const f = faces(L, 3), { round, what } = trace([...f.slice(s), ...f.slice(0, s)], { x: 45, y: 40 });
      expect(what.at(-1), `from wall ${s}: ${what}`).toBe('room');
      expect(round.ends).toHaveLength(6);
      expect(Math.max(...round.ends.map(([a, b]) => dist(a, b)))).toBeCloseTo(204, 0);
    }
  });
  it('takes a short step between two walls with one pinch', () => {
    const f = faces([[0, 0], [60, 0], [60, 15], [150, 15], [150, 100], [0, 100]], 2);
    const { round } = trace(f, { x: 80, y: 60 });
    expect(round.closed).toBe(true);
    expect(dist(...round.ends[1]!)).toBeCloseTo(15, 0);
  });
  it('keeps a wall that is at an angle', () => {
    const { round } = trace(faces([[0, 0], [150, 0], [150, 90], [110, 130], [0, 130]]), { x: 70, y: 60 });
    expect(round.closed).toBe(true);
    const [a, b] = round.ends[3]!, [c, d] = round.ends[2]!;
    expect(Math.abs(b.y - a.y)).toBeLessThan(0.01);
    expect(Math.abs((d.x - c.x) / (d.y - c.y))).toBeCloseTo(1, 1);
  });
  it('reads a wall from spots across it, not the lamp in front or the next wall', () => {
    const spots = [[-30, 0.8], [-16, -0.7], [-8, 9], [9, 0.6], [20, -0.5], [32, 14]].map(([x, y]) => ({ x: x!, y: y! }));
    const w = readWall({ p: { x: 0, y: 0 }, n: { x: 0.3, y: 0.95 } }, spots);
    expect(Math.abs((Math.atan2(w.n.x, w.n.y) * 180) / Math.PI)).toBeLessThan(2.5);
    expect(w.spread).toBeCloseTo(50, 0);
    const lone = { p: { x: 0, y: 0 }, n: { x: 0, y: 1 } };
    expect(readWall(lone, [{ x: 10, y: 8 }, { x: -12, y: 20 }])).toBe(lone);
  });
  it('makes one wall from two pinches on it', () => {
    const { what, round } = trace([{ p: { x: 10, y: 0 }, n: { x: 0.05, y: 1 } }, { p: { x: 90, y: 1 }, n: { x: -0.05, y: 1 } }], { x: 50, y: 60 });
    expect(what).toEqual(['next', 'same']);
    expect(dist(...round.ends[0]!)).toBeCloseTo(80, 0);
  });
  it('refuses the wall opposite, and one out of order', () => {
    const f = faces(rect);
    expect(trace([f[0]!, f[2]!], { x: 70, y: 60 }).what).toEqual(['next', 'across']);
    const g = faces(L);
    expect(trace([g[0]!, g[1]!, g[3]!], { x: 45, y: 40 }).what.at(-1)).not.toBe('next');
  });

  const lay = (base: Plan, picks: WallPick[], from: Vec2, now = base) => {
    const { sides, round } = trace(picks, from, base);
    return produce(now, (d) => { drawRound(d, base, sides, round, { height: 96, thickness: T }); });
  };
  it('puts one room in the plan, and replaces it as the round grows', () => {
    const empty = createEmptyPlan(), f = faces(rect), from = { x: 70, y: 60 };
    const three = lay(empty, f.slice(0, 3), from);
    expect(three.walls).toHaveLength(3);
    const four = lay(empty, f, from, three);
    expect([four.walls.length, four.nodes.length, four.rooms.length]).toEqual([4, 4, 1]);
  });
  it('shares the wall between it and the next room', () => {
    const one = lay(createEmptyPlan(), faces(rect), { x: 70, y: 60 });
    // The room past the right wall, a little shorter.
    const two = lay(one, faces([[148, 10], [260, 10], [260, 100], [148, 100]]), { x: 200, y: 50 });
    expect(findRoomFaces(two)).toHaveLength(2);
    expect(two.rooms).toHaveLength(2);
    // Three new walls, and the shared one in three pieces.
    expect(two.walls).toHaveLength(9);
  });
  it('carries a wall that is there already on to the corners of this room', () => {
    const one = produce(createEmptyPlan(), (d) => { addWallBetween(d, { x: 0, y: 0 }, { x: 0, y: 60 }, { height: 96, thickness: T, kind: 'existing' }); });
    const two = lay(one, faces([[2, 0], [100, 0], [100, 90], [2, 90]].map(([x, y]) => [x, y] as [number, number])).map((k, i) => (i === 3 ? { ...k, p: { x: 2, y: 30 } } : k)), { x: 50, y: 50 });
    expect(findRoomFaces(two)).toHaveLength(1);
    expect(two.walls).toHaveLength(4);
  });
});
