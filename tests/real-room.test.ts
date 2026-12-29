import { describe, expect, it } from 'vitest';
import { produce } from 'immer';
import { closingSheets } from '../src/core/capture';
import { addReturnWall, addWallBetween, meetRealWalls, nameNewRooms, squareToRealWalls, wallEnds } from '../src/core/ops';
import { createEmptyPlan, type Plan } from '../src/core/plan';
import { findRoomFaces } from '../src/core/rooms';
import { detectWall } from '../src/core/wallDetect';

/** Points every 4 cm along segments, bumpy like a scan, normals wobbling with the bumps. */
function pts(segs: [number, number, number, number][], bump = 0.03): Float32Array {
  const out: number[] = [];
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2;
  for (const [x0, y0, x1, y1] of segs) {
    const len = Math.hypot(x1 - x0, y1 - y0), ux = (x1 - x0) / len, uy = (y1 - y0) / len;
    for (let t = 0; t <= len; t += 0.04) {
      const off = rnd() * bump, lean = rnd() * 0.4, c = Math.cos(lean), s = Math.sin(lean);
      out.push(x0 + ux * t - uy * off, y0 + uy * t + ux * off, -uy * c - ux * s, ux * c - uy * s);
    }
  }
  return new Float32Array(out);
}
const span = (w: { a: { x: number; y: number }; b: { x: number; y: number } }) => Math.hypot(w.a.x - w.b.x, w.a.y - w.b.y);

describe('tracing a wall by hand', () => {
  const plan = produce(createEmptyPlan(), (d) => {
    addWallBetween(d, { x: 0, y: 0 }, { x: 120, y: 0 }, { height: 96, thickness: 4, kind: 'existing' });
  });
  it('is square with the walls already traced when the picks are inches off', () => {
    const w = squareToRealWalls(plan, { x: 120, y: 0 }, { x: 123, y: 90 }, 'a');
    expect(w.a).toEqual({ x: 120, y: 0 });
    expect(w.b.x).toBeCloseTo(120, 6);
    const short = squareToRealWalls(plan, { x: 0, y: 40 }, { x: 14, y: 42 });
    expect(short.a.y).toBeCloseTo(short.b.y, 6);
  });
  it('keeps the angle of a wall that has one', () => {
    for (const b of [{ x: 100, y: 30 }, { x: 30, y: 30 }]) expect(squareToRealWalls(plan, { x: 0, y: 0 }, b)).toEqual({ a: { x: 0, y: 0 }, b });
  });
});

describe('tracing a wall from a real scan', () => {
  it('follows a bumpy wall end to end, square with the house, from anywhere on it', () => {
    const wall = pts([[0, 0, 4, 0.06]]);
    for (const x of [0.3, 2, 3.8]) {
      const w = detectWall(wall, { x, y: 0.03 }, { square: 0 })!;
      expect(span(w)).toBeGreaterThan(3.85);
      expect(Math.abs(w.a.y - w.b.y)).toBeLessThan(1e-6);
    }
  });
  it('leaves a wall that is really at an angle at that angle', () => {
    const w = detectWall(pts([[0, 0, 3, 0.8]]), { x: 1.5, y: 0.4 }, { square: 0 })!;
    expect(Math.abs((w.b.y - w.a.y) / (w.b.x - w.a.x))).toBeCloseTo(0.8 / 3, 1);
  });
  it('finds an opening with its header, not a cabinet or a hole in the scan', () => {
    const above = pts([[0, 0, 5, 0]]);
    // An opening from 3 to 3.9 under a header at 2.1, a cabinet at 1 to 2, and a hole in the scan at 4.2 to 4.7, waist up.
    const rows = Array.from({ length: 22 }, (_, i) => 0.15 + i * 0.1).map((y) => ({ y, points: pts([
      [0, 0, 1, 0], y < 1 ? [1, 0.18, 2, 0.18] : [1, 0, 2, 0], [2, 0, 3, 0], [3.9, 0, 4.2, 0], [4.7, 0, 5, 0],
      ...(y > 2.1 ? [[3, 0, 3.9, 0]] : []), ...(y < 1 || y > 2 ? [[4.2, 0, 4.7, 0]] : []),
    ] as [number, number, number, number][]).filter((_, i) => i % 4 < 2) }));
    const w = detectWall(above, { x: 2.5, y: 0 }, { square: 0 }, rows)!;
    expect(w.gaps).toHaveLength(1);
    expect(Math.abs(w.gaps[0]!.to - w.gaps[0]!.from - 0.9)).toBeLessThan(0.1);
    expect(w.gaps[0]!.top).toBeCloseTo(2.1, 1);
  });
  it('stops at an opening rather than taking in the edge of the wall past it', () => {
    expect(span(detectWall(pts([[0, 0, 3, 0], [3.8, 0, 3.9, 0]]), { x: 1, y: 0 }, { square: 0 })!)).toBeLessThan(3.1);
  });
});

describe('walls that stop short of the corner', () => {
  const trace = (plan: Plan, a: [number, number], b: [number, number]) => produce(plan, (d) => {
    const ends = meetRealWalls(d, { x: a[0], y: a[1] }, { x: b[0], y: b[1] }, 20);
    addWallBetween(d, ends.a, ends.b, { height: 94, thickness: 4, kind: 'existing' });
    nameNewRooms(d, plan);
  });
  it('are carried to it, and close the room', () => {
    let plan = trace(createEmptyPlan(), [10, 0], [110, 0]);
    plan = trace(plan, [120, 12], [120, 90]);
    plan = trace(plan, [108, 100], [9, 100]);
    expect(plan.rooms).toHaveLength(0);
    plan = trace(plan, [0, 88], [0, 14]);
    expect(plan.rooms.map((r) => r.name)).toEqual(['Room 1']);
    expect(findRoomFaces(plan)[0]!.areaSqFt).toBeCloseTo((116 * 96) / 144, 1);
  });
  it('never turn to reach a corner beside them, and the step between is added only if the scan has it', () => {
    // A fireplace wall, and an opening's wall set back 15 in from it that ends level with its corner.
    const breast = trace(createEmptyPlan(), [60, 0], [60, -120]);
    const both = (seen: boolean) => produce(breast, (d) => {
      const ends = meetRealWalls(d, { x: 45, y: 70 }, { x: 45, y: 0 }, 20);
      const id = addWallBetween(d, ends.a, ends.b, { height: 94, thickness: 4, kind: 'existing' })!;
      addReturnWall(d, id, 40, () => seen);
    });
    const lines = (p: Plan) => p.walls.map((w) => wallEnds(p, w)).map(({ a, b }) => [a.x, a.y, b.x, b.y]);
    expect(lines(both(false))).toEqual([[60, 0, 60, -120], [45, 70, 45, 0]]);
    expect(lines(both(true))[2]).toEqual([45, 0, 60, 0]);
    // One that ran on behind the step is cut back to it.
    const past = produce(breast, (d) => {
      const id = addWallBetween(d, { x: 45, y: 70 }, { x: 45, y: -12 }, { height: 94, thickness: 4, kind: 'existing' })!;
      addReturnWall(d, id, 40, (_, b) => b.y === 0);
    });
    expect(lines(past).slice(1)).toEqual([[45, 70, 45, 0], [45, 0, 60, 0]]);
  });
  it('are left alone with nothing near to meet, and a wall meeting one midway does not move its ends', () => {
    let plan = trace(createEmptyPlan(), [0, 0], [200, 0]);
    plan = trace(plan, [100, 12], [100, 90]);
    const ends = plan.walls.map((w) => wallEnds(plan, w));
    expect(ends.some((e) => e.a.y === 0 && e.b.y === 90)).toBe(true);
    expect(plan.nodes.map((n) => n.x).sort((a, b) => a - b)).toEqual([0, 100, 100, 200]);
  });
});

it('tells the sheets a scan is closed with from its walls', () => {
  const tris: number[] = [];
  const quad = (a: number[], u: number[], v: number[], n: number, bump: number) => {
    const at = (i: number, j: number) => a.map((c, k) => c + (u[k]! * i) / n + (v[k]! * j) / n + (k === 2 ? bump * ((i * 7 + j * 3) % 3) : 0));
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) tris.push(...at(i, j), ...at(i + 1, j), ...at(i + 1, j + 1), ...at(i, j), ...at(i + 1, j + 1), ...at(i, j + 1));
  };
  quad([0, 0, 0], [4, 0, 0], [0, 2.4, 0], 40, 0.02); // a wall, fine and bumpy
  quad([0, 0, 0.1], [4, 0, 3], [0, 2.4, 0], 3, 0); // the sheet
  expect(closingSheets(new Float32Array(tris))).toHaveLength(1);
});
