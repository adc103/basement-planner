import { describe, expect, it } from 'vitest';
import { detectWall, doorwayAt, snapWallEnds } from '../src/core/wallDetect';

/** Points every 4 cm along segments, with a little noise, normals across. */
function pts(segs: [number, number, number, number][], noise = 0.005): Float32Array {
  const out: number[] = [];
  let seed = 1;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2 * noise;
  for (const [x0, y0, x1, y1] of segs) {
    const len = Math.hypot(x1 - x0, y1 - y0);
    const ux = (x1 - x0) / len, uy = (y1 - y0) / len;
    for (let t = 0; t <= len; t += 0.04) out.push(x0 + ux * t - uy * rnd(), y0 + uy * t + ux * rnd(), -uy, ux);
  }
  return new Float32Array(out);
}

describe('detectWall', () => {
  // A 6 m wall along y = 0 with a 0.9 m doorway from x = 2 to 2.9, a wall meeting it at x = 6,
  // and a parallel wall 1 m away (must not be confused with it).
  const scan = pts([[0, 0, 2, 0], [2.9, 0, 6, 0], [6, 0, 6, 4], [0, 1, 4, 1]]);

  it('finds the whole wall from one point, across the doorway', () => {
    const w = detectWall(scan, { x: 4.5, y: 0.02 })!;
    expect(w).not.toBeNull();
    const xs = [w.a.x, w.b.x].sort((p, q) => p - q);
    expect(xs[0]).toBeCloseTo(0, 1);
    expect(xs[1]).toBeCloseTo(6, 1);
    expect(Math.abs(w.a.y)).toBeLessThan(0.01);
    expect(Math.abs(w.n.y)).toBeCloseTo(1, 3);
    expect(w.rms).toBeLessThan(0.01);
  });

  it('reports the doorway as a gap, found from a spot in it', () => {
    const w = detectWall(scan, { x: 1.5, y: 0 })!;
    const start = Math.min(w.a.x, w.b.x);
    const along = 2.45 - start;
    const g = doorwayAt(w, w.a.x < w.b.x ? along : 6 - 2.45)!;
    expect(g).not.toBeNull();
    expect(g.to - g.from).toBeCloseTo(0.9, 1);
  });

  it('stops at a gap too wide to be a doorway', () => {
    const w = detectWall(pts([[0, 0, 2, 0], [4, 0, 6, 0]]), { x: 1, y: 0 })!;
    expect(Math.max(w.a.x, w.b.x)).toBeCloseTo(2, 1);
  });

  it('finds nothing where there is no wall', () => {
    expect(detectWall(scan, { x: 3, y: 0.5 })).toBeNull();
  });
});

describe('snapWallEnds', () => {
  const walls = [{ a: { x: 0, y: 0 }, b: { x: 0, y: 120 } }];
  it('joins a corner, meets a wall line, leaves a free end alone', () => {
    // End near the corner at (0, 120); other end 8 in short of the wall at x = 0.
    const r = snapWallEnds(walls, [{ x: 0, y: 120 }], { x: 4, y: 118 }, { x: 200, y: 118 }, 10);
    expect(r.a).toEqual({ x: 0, y: 120 });
    expect(r.b).toEqual({ x: 200, y: 118 });
    const m = snapWallEnds(walls, [], { x: 8, y: 60 }, { x: 150, y: 60 }, 10);
    expect(m.a.x).toBeCloseTo(0, 6);
    expect(m.a.y).toBeCloseTo(60, 6);
  });
});
