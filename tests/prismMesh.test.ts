import { describe, expect, it } from 'vitest';
import { IDENTITY } from '../src/core/alignment';
import { prismEdges, prismPositions, triangulate } from '../src/core/prismMesh';
import { INCH_M } from '../src/core/units';
import type { WallPrism } from '../src/core/wallGeometry';

const box: WallPrism = {
  wallId: 'w1',
  poly: [
    { x: 0, y: 0 },
    { x: 48, y: 0 },
    { x: 48, y: 4 },
    { x: 0, y: 4 },
  ],
  z0: 0,
  z1: 96,
};

/** Triangle normals and centroids from a flat position array. */
function faces(pos: Float32Array) {
  const out: { n: number[]; c: number[] }[] = [];
  for (let i = 0; i < pos.length; i += 9) {
    const a = [pos[i], pos[i + 1], pos[i + 2]];
    const b = [pos[i + 3], pos[i + 4], pos[i + 5]];
    const c = [pos[i + 6], pos[i + 7], pos[i + 8]];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    out.push({ n, c: [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3] });
  }
  return out;
}

describe('prism mesh', () => {
  it('triangulates a concave polygon without dropping area', () => {
    const l = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 4 },
      { x: 4, y: 4 },
      { x: 4, y: 10 },
      { x: 0, y: 10 },
    ];
    const tris = triangulate(l);
    expect(tris).toHaveLength(4);
    const area = tris.reduce((s, [a, b, c]) => {
      const p = l[a], q = l[b], r = l[c];
      return s + ((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x)) / 2;
    }, 0);
    expect(area).toBeCloseTo(64, 6);
  });

  it('builds a closed box: 2 caps x 2 triangles + 4 sides x 2 triangles', () => {
    const pos = prismPositions([box], IDENTITY);
    expect(pos.length / 9).toBe(12);
  });

  it('places the wall in meters with y up', () => {
    const pos = prismPositions([box], IDENTITY);
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < pos.length; i += 3) {
      maxX = Math.max(maxX, pos[i]);
      maxY = Math.max(maxY, pos[i + 1]);
      maxZ = Math.max(maxZ, pos[i + 2]);
    }
    expect(maxX).toBeCloseTo(48 * INCH_M, 5);
    expect(maxY).toBeCloseTo(96 * INCH_M, 5);
    expect(maxZ).toBeCloseTo(4 * INCH_M, 5);
  });

  it('points every face outward, whichever way the footprint is wound', () => {
    for (const poly of [box.poly, [...box.poly].reverse()]) {
      const pos = prismPositions([{ ...box, poly }], IDENTITY);
      const center = [24 * INCH_M, 48 * INCH_M, 2 * INCH_M];
      for (const f of faces(pos)) {
        const out = [f.c[0] - center[0], f.c[1] - center[1], f.c[2] - center[2]];
        expect(f.n[0] * out[0] + f.n[1] * out[1] + f.n[2] * out[2]).toBeGreaterThan(0);
      }
    }
  });

  it('outlines each prism with 3 segments per footprint edge', () => {
    expect(prismEdges([box], IDENTITY).length / 6).toBe(12);
    // A wall in three blocks round a window reads as one box with a hole: no lines up the wall beside it.
    const at = (x0: number, x1: number, z0: number, z1: number) =>
      ({ wallId: 'w', poly: [{ x: x0, y: 0 }, { x: x1, y: 0 }, { x: x1, y: 4 }, { x: x0, y: 4 }], z0, z1 });
    const edges = prismEdges([at(0, 40, 0, 96), at(40, 80, 0, 48), at(40, 80, 72, 96), at(80, 120, 0, 96)], IDENTITY);
    const beside: number[][] = [];
    for (let i = 0; i < edges.length; i += 6)
      if (Math.abs(edges[i]! - 40 * 0.0254) < 1e-4 && Math.abs(edges[i + 3]! - edges[i]!) < 1e-4 && edges[i + 1] !== edges[i + 4])
        beside.push([edges[i + 1]! / 0.0254, edges[i + 4]! / 0.0254].map(Math.round));
    expect(beside).toEqual([[48, 72], [48, 72]]);
  });
});
