import { describe, expect, it } from 'vitest';
import { wallBand } from '../src/core/reveal';

// A wall along +x through the origin; left normal is +z.
const o = { x: 0, z: 0 };
const d = { x: 1, z: 0 };
const outline = [{ u: 40, v: 30 }, { u: 80, v: 30 }, { u: 80, v: 70 }, { u: 40, v: 70 }]; // inches
const pts = (list: number[][]) => new Float32Array(list.flat());
/** One big quad (two triangles) parallel to the wall at z, from x0 to x1, y 0 to 2.4. */
const sheet = (z: number, x0 = 0, x1 = 8, y0 = 0, y1 = 2.4) => [
  [x0, y0, z, x1, y0, z, x1, y1, z],
  [x0, y0, z, x1, y1, z, x0, y1, z],
];
/** A side wall across the wall (facing along it): must not count. */
const side = [[1.5, 0, -3, 1.5, 0, 3, 1.5, 2.4, 3]];

describe('the slab a cut takes out of the scan', () => {
  it('a wall thicker than modelled, with a frame on it, sets the slab', () => {
    const b = wallBand(pts([...sheet(0.05), ...sheet(-0.25), ...sheet(0.09, 1.3, 1.6, 1.1, 1.5), ...sheet(-1.5), ...side]), o, d, outline, 0.1);
    expect(b.measured).toBe(true);
    expect(b.b0).toBeCloseTo(-0.29, 5); // back face plus the margin
    expect(b.b1).toBeCloseTo(0.13, 5); // the frame at 0.09 plus the margin
    expect(b.behindNeg).toBe(true);
    expect(b.behindPos).toBe(false);
  });
  it('no scan there: the modelled thickness plus 2 in each side', () => {
    const b = wallBand(null, o, d, outline, 0.1);
    expect(b.measured).toBe(false);
    expect(b.b0).toBeCloseTo(-0.1 - 0.0508, 6);
    expect(b.b1).toBeCloseTo(0.1 + 0.0508, 6);
  });
  it('the allowance widens both sides', () => {
    const b = wallBand(null, o, d, outline, 0.1, 0.05);
    expect(b.b1 - b.b0).toBeCloseTo(0.2 + 2 * 0.0508 + 0.1, 6);
  });
  it('surfaces far along the wall do not count', () => {
    const b = wallBand(pts(sheet(-0.3, 5, 6)), o, d, outline, 0.1);
    expect(b.measured).toBe(false);
  });
});
