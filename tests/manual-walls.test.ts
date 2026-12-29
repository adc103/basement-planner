import { describe, expect, it } from 'vitest';
import { apart, HandWalls } from '../src/lab/manual-walls';

const touch = (x: number, z: number, nx: number, nz: number) => ({ x, z, nx, nz, how: 'touch' as const });
const point = (x: number, z: number, nx: number, nz: number) => ({ x, z, nx, nz, how: 'point' as const });

describe('walls put in by hand', () => {
  it('makes a wall from two touches, the second one finishing it', () => {
    const h = new HandWalls();
    expect(h.add(touch(-1, -1.5, 0, 1))).toBe(-1);
    expect(h.pending).not.toBeNull();
    expect(h.add(touch(1, -1.52, 0.3, 0.95))).toBe(0);
    expect(h.pending).toBeNull();
    // Facing from the line between the touches, not from their own rough facings.
    expect(Math.atan2(h.walls[0]!.n[0], h.walls[0]!.n[1])).toBeCloseTo(Math.atan2(0.02, 2), 6);
  });

  it('makes the 4 walls of the room from the 8 touches of the Dec 29 session', () => {
    // Touches 2 by 2 along each wall, going round, with the facings the depth gave (the first one 25 degrees off).
    const t = [
      [2.841, -1.392, -0.903, -0.43], [2.42, 1.286, -0.994, -0.112],
      [2.219, 1.499, 0.025, -1.0], [-1.372, 0.907, 0.536, -0.844],
      [-1.756, 0.602, 0.987, 0.161], [-1.404, -1.558, 0.994, 0.113],
      [0.55, -1.983, -0.038, 0.999], [2.504, -1.673, -0.143, 0.99],
    ];
    const h = new HandWalls();
    for (const [x, z, nx, nz] of t) h.add(touch(x!, z!, nx!, nz!));
    expect(h.walls).toHaveLength(4);
    const s = h.segments();
    expect(s.every((g) => g.ends[0] && g.ends[1])).toBe(true);
    const len = s.map((g) => Math.hypot(g.b[0] - g.a[0], g.b[1] - g.a[1]));
    // About 4.2 by 3.2, opposite walls the same length.
    expect(len[0]).toBeCloseTo(len[2]!, 6);
    expect(len[1]).toBeCloseTo(len[3]!, 6);
    expect(Math.min(len[0]!, len[1]!)).toBeGreaterThan(3.1);
    expect(Math.max(len[0]!, len[1]!)).toBeLessThan(4.3);
  });

  it('squares a wall that is nearly square to the first, and leaves a slanted one', () => {
    const h = new HandWalls();
    h.add(point(0, -1.5, 0, 1));
    const a = 4 * (Math.PI / 180);
    h.add(point(2, 0, -Math.cos(a), Math.sin(a)));
    expect(h.walls[1]!.n[0]).toBeCloseTo(-1, 9);
    expect(h.walls[1]!.n[1]).toBeCloseTo(0, 9);
    const b = 30 * (Math.PI / 180);
    h.add(point(-1, 1, Math.sin(b), -Math.cos(b)));
    expect(h.walls[2]!.n[0]).toBeCloseTo(Math.sin(b), 9);
  });

  it('puts a later touch on a wall already made toward that wall, and a touch beats a pinch there', () => {
    const h = new HandWalls();
    h.add(point(0, -1.45, 0, 1));
    h.add(touch(1, -1.52, 0, 1));
    h.add(touch(-1, -1.5, 0, 1));
    expect(h.walls).toHaveLength(1);
    expect(-h.walls[0]!.off).toBeCloseTo(1.51, 9);
  });

  it('takes back the touch that finished a wall, and its first touch waits again', () => {
    const h = new HandWalls();
    h.add(touch(-1, -1.5, 0, 1));
    h.add(touch(1, -1.5, 0, 1));
    h.undo();
    expect(h.walls).toHaveLength(0);
    expect(h.pending?.x).toBe(-1);
    h.add(touch(1.2, -1.5, 0, 1));
    expect(h.walls).toHaveLength(1);
    h.undo();
    h.undo();
    expect(h.pending).toBeNull();
    expect(h.count).toBe(0);
  });

  it('makes a closed room from one pinch on each wall, going round', () => {
    const h = new HandWalls();
    h.add(point(0.5, -1.5, 0, 1));
    h.add(point(2, 0.2, -1, 0));
    h.add(point(-0.3, 1.5, 0, -1));
    h.add(point(-2, -0.4, 1, 0));
    const len = h.segments().map((g) => Math.hypot(g.b[0] - g.a[0], g.b[1] - g.a[1]));
    expect(len.map((l) => +l.toFixed(6))).toEqual([4, 3, 4, 3]);
  });

  it('says how far a found wall stands out from the hand wall', () => {
    const h = new HandWalls();
    h.add(point(0, -1.5, 0, 1));
    expect(apart(h.walls[0]!, [{ a: [-2, -1.46], n: [0, 1] }, { a: [2, 0], n: [-1, 0] }])).toBeCloseTo(0.04, 9);
    expect(apart(h.walls[0]!, [{ a: [2, 0], n: [-1, 0] }])).toBeNull();
  });
});
