import { describe, expect, it } from 'vitest';
import { FLOATS_PER_SPLAT, PACKED_UINTS_PER_SPLAT, packSplats, toHalf } from '../src/core/cutSplatData';

/** Half-float bits back to a number (as the shader's unpackHalf2x16). */
function fromHalf(h: number): number {
  const sign = h & 0x8000 ? -1 : 1,
    e = (h >> 10) & 0x1f,
    m = h & 0x3ff;
  if (e === 0) return sign * m * 2 ** -24;
  if (e === 0x1f) return m ? NaN : sign * Infinity;
  return sign * (1 + m / 1024) * 2 ** (e - 15);
}

describe('half floats', () => {
  it('round-trips within half precision, including tiny and out-of-range values', () => {
    for (const x of [0, 1, -1, 0.5, 0.3333, 2.75, 1e-3, 3e-5, 1e-8, 65504, -0.0015, 1.7]) {
      const back = fromHalf(toHalf(x));
      if (Math.abs(x) < 6e-8) expect(back).toBe(0);
      else expect(Math.abs(back - x)).toBeLessThanOrEqual(Math.max(Math.abs(x) * 2 ** -11, 2 ** -25));
    }
    expect(fromHalf(toHalf(1e6))).toBe(Infinity);
  });
});

describe('packed splats', () => {
  it('keeps the centre exactly and the rest to half precision, in 8 uints a splat', () => {
    const data = new Float32Array(2 * FLOATS_PER_SPLAT);
    // centre, opacity | rotation xyzw | scales | colour
    data.set(
      [1.234567, -2.5, 4.75, 0.8, 0.1, 0.2, 0.3, Math.sqrt(1 - 0.14), 0.012, 0.004, 0.0015, 0, 0.6, 1.2, 0.05],
      0,
    );
    // A negative w: the same rotation as its negative, stored with w >= 0.
    data.set([0, 1, 2, 0.3, 0.5, -0.5, 0.5, -0.5, 0.02, 0.02, 0.001, 0, 0.2, 0.3, 0.4], FLOATS_PER_SPLAT);
    const out = packSplats(data);
    expect(out.length).toBe(2 * PACKED_UINTS_PER_SPLAT);
    const f = new Float32Array(out.buffer);
    expect([f[0], f[1], f[2]]).toEqual([data[0], data[1], data[2]]);
    const halves = (u: number) => [fromHalf(u & 0xffff), fromHalf(u >>> 16)];
    const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThanOrEqual(Math.abs(b) * 2 ** -10 + 1e-7);
    const [alpha, sx] = halves(out[3]!),
      [sy, sz] = halves(out[4]!),
      [r, g] = halves(out[5]!),
      [b, qx] = halves(out[6]!),
      [qy, qz] = halves(out[7]!);
    [alpha, sx, sy, sz, r, g, b, qx, qy, qz].forEach((v, i) =>
      near(v!, [0.8, 0.012, 0.004, 0.0015, 0.6, 1.2, 0.05, 0.1, 0.2, 0.3][i]!),
    );
    const [, qx2] = halves(out[14]!),
      [qy2, qz2] = halves(out[15]!);
    expect([qx2, qy2, qz2]).toEqual([-0.5, 0.5, -0.5]);
  });
});
