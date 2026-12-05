import { describe, expect, it } from 'vitest';
import { holedWallTriangles } from '../src/core/wallHoles';
import type { WallFootprint } from '../src/core/wallGeometry';

// A 100 in long, 4 in thick, 96 in tall wall along +x.
const fp: WallFootprint = {
  wallId: 'w', a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, dir: { x: 1, y: 0 }, normal: { x: 0, y: 1 }, length: 100, half: 2,
  leftA: { x: 0, y: 2 }, leftB: { x: 100, y: 2 }, rightB: { x: 100, y: -2 }, rightA: { x: 0, y: -2 },
};
/** Area of the left face (y = +2) that is solid, sq in. */
function leftFaceArea(tris: ReturnType<typeof holedWallTriangles>): number {
  let a = 0;
  for (let i = 0; i < tris.length; i += 3) {
    const [p, q, r] = [tris[i]!, tris[i + 1]!, tris[i + 2]!];
    if (![p, q, r].every((t) => Math.abs(t.p.y - 2) < 1e-9)) continue;
    a += Math.abs((q.p.x - p.p.x) * (r.h - p.h) - (r.p.x - p.p.x) * (q.h - p.h)) / 2;
  }
  return a;
}

describe('a wall with holes through it', () => {
  it('a triangle hole leaves the rest of the face', () => {
    const tris = holedWallTriangles(fp, 96, [[{ u: 20, v: 10 }, { u: 60, v: 10 }, { u: 40, v: 50 }]]);
    expect(leftFaceArea(tris)).toBeCloseTo(100 * 96 - 800, 4);
  });
  it('a concave hole and a door, together', () => {
    const L = [{ u: 10, v: 10 }, { u: 40, v: 10 }, { u: 40, v: 20 }, { u: 20, v: 20 }, { u: 20, v: 40 }, { u: 10, v: 40 }];
    const door = [{ u: 60, v: 0 }, { u: 92, v: 0 }, { u: 92, v: 80 }, { u: 60, v: 80 }];
    const tris = holedWallTriangles(fp, 96, [L, door]);
    expect(leftFaceArea(tris)).toBeCloseTo(100 * 96 - (30 * 10 + 10 * 20) - 32 * 80, 4);
  });
  it('overlapping holes count once', () => {
    const a = [{ u: 10, v: 10 }, { u: 50, v: 10 }, { u: 50, v: 50 }, { u: 10, v: 50 }];
    const b = [{ u: 30, v: 10 }, { u: 70, v: 10 }, { u: 70, v: 50 }, { u: 30, v: 50 }];
    expect(leftFaceArea(holedWallTriangles(fp, 96, [a, b]))).toBeCloseTo(100 * 96 - 60 * 40, 4);
  });
});
