import { describe, expect, it } from 'vitest';
import { shBasis } from '../src/core/shBake';
import { buildCutData, FLOATS_PER_SPLAT } from '../src/core/cutSplatData';
import type { DecodedSplats } from '../src/core/hyperscapeSpz';
import type { VisRegion, VisWindow } from '../src/core/splatVisibility';

describe('baked view-dependent colour', () => {
  it('matches Spark\'s SH evaluation, term by term', () => {
    const [x, y, z] = [0.3, -0.5, 0.812403840463596];
    const xx = x * x, yy = y * y, zz = z * z, xy = x * y;
    const spark = [
      -0.4886025 * y, 0.4886025 * z, -0.4886025 * x,
      1.0925484 * x * y, -1.0925484 * y * z, 0.3153915 * (2 * zz - xx - yy), -1.0925484 * x * z, 0.5462742 * (xx - yy),
      -0.5900436 * y * (3 * xx - yy), 2.8906114 * xy * z, -0.4570458 * y * (4 * zz - xx - yy), 0.3731763 * z * (2 * zz - 3 * xx - 3 * yy),
      -0.4570458 * x * (4 * zz - xx - yy), 1.4453057 * z * (xx - yy), -0.5900436 * x * (xx - 3 * yy),
    ];
    const ours = shBasis(x, y, z);
    spark.forEach((v, i) => expect(ours[i]).toBeCloseTo(v, 5));
  });
});

// A 1 m hole in a wall along x at z = 0; eyes in front (z 0.2..5); splats behind.
const hole: VisWindow = { ox: 0, oz: 0, dx: 1, dz: 0, b0: -0.1, b1: 0.1, outline: [{ u: 0, v: 1 }, { u: 1, v: 1 }, { u: 1, v: 2 }, { u: 0, v: 2 }], eyeSide: 1 };
const region: VisRegion = { minX: -3, maxX: 3, minY: 0.7, maxY: 2.1, minZ: 0.2, maxZ: 5 };
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function splats(centers: number[][], sh1?: number[]): DecodedSplats {
  const n = centers.length;
  return {
    count: n,
    degree: sh1 ? 1 : 0,
    centers: new Float32Array(centers.flat()),
    scales: new Float32Array(n * 3).fill(0.01),
    quats: new Float32Array(Array.from({ length: n }, () => [0, 0, 0, 1]).flat()),
    opacity: new Float32Array(n).fill(0.9),
    rgb: new Float32Array(n * 3).fill(0.5),
    sh: sh1 ? [new Float32Array(Array.from({ length: n }, () => sh1).flat())] : [],
    shMax: sh1 ? [1] : [],
  };
}

describe('cut-out data', () => {
  it('keeps what shows through the hole, farthest from it first', () => {
    // 0: just behind the hole, 1: in front (your side), 2: far behind the hole.
    const s = splats([[0.5, 1.5, -1], [0.5, 1.5, 2], [0.5, 1.5, -6]]);
    const out = buildCutData(s, identity, [hole], region);
    expect(out.length / FLOATS_PER_SPLAT).toBe(2);
    expect(out[2]).toBeCloseTo(-6); // first: the far one
    expect(out[FLOATS_PER_SPLAT + 2]).toBeCloseTo(-1);
    // Centre, opacity, rotation, scale carried over.
    expect([...out.slice(3, 11)].map((v) => +v.toFixed(3))).toEqual([0.9, 0, 0, 0, 1, 0.01, 0.01, 0.01]);
  });

  it('bakes the colour for the direction through the hole, never below zero', () => {
    // Straight behind the hole centre: seen along -z (eye to splat), so only the z band-1 term counts.
    const s = splats([[0.5, 1.5, -3]], [0, 0, 0, 0.4, -0.8, 0.2, 0, 0, 0]);
    const out = buildCutData(s, identity, [hole], region);
    const zTerm = 0.4886025 * -1; // C1 * z, z = -1
    expect(out[12]).toBeCloseTo(0.5 + zTerm * 0.4, 4);
    expect(out[13]).toBeCloseTo(Math.max(0, 0.5 + zTerm * -0.8), 4);
    expect(out[14]).toBeCloseTo(0.5 + zTerm * 0.2, 4);
  });
});
