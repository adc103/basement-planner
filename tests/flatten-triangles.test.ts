import { describe, expect, it } from 'vitest';
import { flattenTriangles } from '../src/core/capture';

describe('flattening mesh parts to world triangles', () => {
  // A unit square as two triangles, indexed, and the same unindexed.
  const verts = new Float32Array([0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1]);
  const index = new Uint16Array([0, 1, 2, 0, 2, 3]);
  const flat = new Float32Array([...index].flatMap((i) => [verts[i * 3]!, verts[i * 3 + 1]!, verts[i * 3 + 2]!]));
  // Turned a quarter about Y and moved up 2 m (column-major, as three's Matrix4.toArray).
  const m = [0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 2, 0, 1];
  const world = (x: number, y: number, z: number) => [m[0]! * x + m[4]! * y + m[8]! * z + m[12]!, m[1]! * x + m[5]! * y + m[9]! * z + m[13]!, m[2]! * x + m[6]! * y + m[10]! * z + m[14]!];
  it('applies the index and the world matrix', () => {
    const out = flattenTriangles([{ positions: verts, index, matrix: m }]);
    expect(out.length).toBe(18);
    const expected = [...index].flatMap((i) => world(verts[i * 3]!, verts[i * 3 + 1]!, verts[i * 3 + 2]!));
    expect(Array.from(out)).toEqual(expected.map((v) => Math.fround(v)));
  });
  it('indexed and unindexed parts give the same triangles, one after another', () => {
    const id = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const out = flattenTriangles([
      { positions: verts, index, matrix: id },
      { positions: flat, index: null, matrix: id },
    ]);
    expect(Array.from(out.subarray(0, 18))).toEqual(Array.from(out.subarray(18)));
  });
});
