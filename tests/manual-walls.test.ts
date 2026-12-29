import { describe, expect, it } from 'vitest';
import { apart, HandWalls } from '../src/lab/manual-walls';

const touch = (x: number, z: number, nx: number, nz: number) => ({ x, z, nx, nz, how: 'touch' as const });

describe('walls put in by hand', () => {
  it('makes a closed 4 by 3 room from one touch on each wall, going round', () => {
    const h = new HandWalls();
    h.add(touch(0.5, -1.5, 0, 1)); // back wall z = -1.5, facing +z
    h.add(touch(2, 0.2, -1, 0)); // right wall x = 2
    h.add(touch(-0.3, 1.5, 0, -1)); // front wall z = 1.5
    h.add(touch(-2, -0.4, 1, 0)); // left wall x = -2
    const s = h.segments();
    expect(s).toHaveLength(4);
    const len = s.map((g) => Math.hypot(g.b[0] - g.a[0], g.b[1] - g.a[1]));
    expect(len[0]).toBeCloseTo(4, 6);
    expect(len[1]).toBeCloseTo(3, 6);
    expect(len[2]).toBeCloseTo(4, 6);
    expect(len[3]).toBeCloseTo(3, 6);
    expect(s.every((g) => g.ends[0] && g.ends[1])).toBe(true);
  });

  it('squares a wall that is nearly square to the first, and leaves a slanted one', () => {
    const h = new HandWalls();
    h.add(touch(0, -1.5, 0, 1));
    const a = 4 * (Math.PI / 180);
    h.add(touch(2, 0, -Math.cos(a), Math.sin(a)));
    expect(h.walls[1]!.n[0]).toBeCloseTo(-1, 9);
    expect(h.walls[1]!.n[1]).toBeCloseTo(0, 9);
    const b = 30 * (Math.PI / 180);
    h.add(touch(-1, 1, Math.sin(b), -Math.cos(b)));
    expect(h.walls[2]!.n[0]).toBeCloseTo(Math.sin(b), 9);
  });

  it('averages touches on the same wall, and a touch beats a pinch there', () => {
    const h = new HandWalls();
    h.add({ x: 0, z: -1.45, nx: 0, nz: 1, how: 'point' });
    h.add(touch(1, -1.52, 0, 1));
    h.add(touch(-1, -1.5, 0, 1));
    expect(h.walls).toHaveLength(1);
    expect(-h.walls[0]!.off).toBeCloseTo(1.51, 9);
  });

  it('takes back the last touch, and the wall it made', () => {
    const h = new HandWalls();
    h.add(touch(0, -1.5, 0, 1));
    h.add(touch(2, 0, -1, 0));
    h.add(touch(2.1, 0.5, -1, 0));
    h.undo();
    expect(h.walls[1]!.off).toBeCloseTo(-2, 9);
    h.undo();
    expect(h.walls).toHaveLength(1);
    expect(h.count).toBe(1);
  });

  it('says how far a found wall stands out from the hand wall', () => {
    const h = new HandWalls();
    h.add(touch(0, -1.5, 0, 1));
    expect(apart(h.walls[0]!, [{ a: [-2, -1.46], n: [0, 1] }, { a: [2, 0], n: [-1, 0] }])).toBeCloseTo(0.04, 9);
    expect(apart(h.walls[0]!, [{ a: [2, 0], n: [-1, 0] }])).toBeNull();
  });
});
