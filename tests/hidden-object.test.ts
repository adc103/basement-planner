import { describe, expect, it } from 'vitest';
import { CELL, findObject, type HintBox, type ScanPoints } from '../src/core/hidden-object';
import { findWalls } from '../src/core/scan-walls';
import { fillSurface } from '../src/core/surface-fill';

/** The outside of a box, as a scan sees it: x0..x1, z0..z1 across the floor, 0..top up. */
function shell(x0: number, x1: number, z0: number, z1: number, top: number): number[] {
  const out: number[] = [], step = 0.02;
  for (let x = x0; x <= x1; x += step) for (let z = z0; z <= z1; z += step) out.push(x, top, z);
  for (let y = 0.04; y <= top; y += step) {
    for (let x = x0; x <= x1; x += step) out.push(x, y, z0, x, y, z1);
    for (let z = z0; z <= z1; z += step) out.push(x0, y, z, x1, y, z);
  }
  return out;
}
function scan(...parts: number[][]): ScanPoints {
  const at = Float32Array.from(parts.flat()), count = at.length / 3;
  return { count, at, opacity: new Float32Array(count).fill(0.9), size: new Float32Array(count).fill(0.02) };
}
const TABLE = shell(-0.4, 0.4, -0.4, 0.4, 0.45), COUCH = shell(0.7, 1.6, -1.2, 1.2, 0.7);
const room = scan(TABLE, COUCH);
const box = (over: Partial<HintBox> = {}): HintBox => ({ x: 0, y: 0, z: 0, width: 0.8, depth: 0.8, height: 0.45, yaw: 0, ...over });
/** Whether a point across the floor is in the object's footprint. */
const under = (f: NonNullable<ReturnType<typeof findObject>>, x: number, z: number) =>
  f.foot[Math.floor((z - f.origin[2]) / CELL) * f.dims[0] + Math.floor((x - f.origin[0]) / CELL)] === 1;

describe('finding the thing a hidden area is meant for', () => {
  for (const [name, over] of [
    ['a box that fits', {}],
    ['a box twice too big, over the couch', { width: 1.8, depth: 1.8, height: 1.2 }],
    ['a box too small', { width: 0.55, depth: 0.55, height: 0.3 }],
    ['a box off to one side', { x: 0.2, y: -0.15 }],
    ['a crooked box', { yaw: 0.6 }],
  ] as [string, Partial<HintBox>][]) it(`takes the table and leaves the couch: ${name}`, () => {
    const f = findObject(room, box(over))!;
    expect(f).not.toBeNull();
    expect(under(f, 0.38, 0.38)).toBe(true);
    expect(under(f, -0.38, -0.38)).toBe(true);
    // The hollow middle counts as under it.
    expect(under(f, 0, 0)).toBe(true);
    expect(under(f, 0.75, 0)).toBe(false);
  });
  it('takes loose bits floating inside it', () => {
    const f = findObject(scan(TABLE, COUCH, shell(-0.05, 0.05, -0.05, 0.05, 0.2)), box())!;
    expect(f.others.reduce((a, b) => a + b, 0)).toBe(findObject(room, box())!.others.reduce((a, b) => a + b, 0));
  });
  it('counts a bit floating beside it as haze, not as a thing to keep', () => {
    const f = findObject(scan(TABLE, COUCH, shell(-0.6, -0.52, -0.04, 0.04, 0.5).filter((_, i, a) => a[i - (i % 3) + 1]! > 0.3)), box())!;
    expect(f.others.reduce((a, b) => a + b, 0)).toBe(findObject(room, box())!.others.reduce((a, b) => a + b, 0));
  });
  it('leaves a bin that only touches its corner', () => {
    const f = findObject(scan(TABLE, COUCH, shell(-0.74, -0.44, 0.34, 0.64, 0.35)), box())!;
    expect(under(f, -0.38, 0)).toBe(true);
    expect(under(f, -0.6, 0.5)).toBe(false);
  });
  it('finds nothing in an empty spot or in a piece of something much bigger', () => {
    expect(findObject(room, box({ x: -1.5 }))).toBeNull();
    expect(findObject(scan(shell(0.7, 1.6, -3, 3, 0.7)), box({ x: 1.1, width: 0.4, depth: 0.4 }))).toBeNull();
  });
});

describe('rebuilding the floor under it', () => {
  const N = 96, stripe = (x: number) => ((x >> 2) & 1 ? 0.55 : 0.45);
  const picture = (shadow: (i: number) => number = () => 1) => {
    const rgb = new Float32Array(N * N * 3), valid = new Uint8Array(N * N).fill(1), hole = new Uint8Array(N * N);
    for (let i = 0; i < N * N; i++) {
      const x = i % N, y = (i / N) | 0;
      for (let c = 0; c < 3; c++) rgb[i * 3 + c] = stripe(x) * shadow(i);
      if (x >= 36 && x < 60 && y >= 36 && y < 60) { hole[i] = 1; rgb.fill(0, i * 3, i * 3 + 3); valid[i] = 0; }
    }
    return { img: { width: N, height: N, rgb, valid }, hole };
  };
  it('carries on brightness and pattern, and leaves the rest alone', () => {
    const { img, hole } = picture(), out = fillSurface(img, hole);
    let sum = 0, spread = 0, n = 0;
    for (let i = 0; i < N * N; i++) {
      if (!hole[i]) { expect(out[i * 3]).toBe(img.rgb[i * 3]); continue; }
      sum += out[i * 3]!; spread += Math.abs(out[i * 3]! - 0.5); n++;
    }
    expect(sum / n).toBeCloseTo(0.5, 1);
    expect(spread / n).toBeGreaterThan(0.025);
  });
  it('lifts the shadow off the floor beside it', () => {
    const away = Float32Array.from({ length: N * N }, (_, i) => Math.max(0, Math.max(36 - (i % N), (i % N) - 59, 36 - ((i / N) | 0), ((i / N) | 0) - 59)) / 16);
    const { img, hole } = picture((i) => (away[i]! < 0.7 ? 0.6 : 1)), out = fillSurface(img, hole, { away });
    let before = 0, after = 0, n = 0;
    for (let i = 0; i < N * N; i++) if (!hole[i] && away[i]! < 0.4) { before += img.rgb[i * 3]!; after += out[i * 3]!; n++; }
    expect(before / n).toBeLessThan(0.32);
    expect(after / n).toBeGreaterThan(0.42);
  });
});

describe('things against a wall', () => {
  /** A wall at z = -0.5 facing +z, with another room's face of it 0.12 m behind, and a cabinet touching it. */
  const wall: number[] = [];
  for (let x = -2; x <= 2; x += 0.08) for (let y = 0.1; y <= 2.3; y += 0.08) wall.push(x, y, -0.5, x, y, -0.62);
  const cabinet = shell(-0.5, 0.5, -0.48, -0.1, 0.8), tv = shell(-0.4, 0.4, -0.44, -0.38, 1.4).filter((_, i, a) => a[i - (i % 3) + 1]! > 0.84);
  const build = (...parts: number[][]): ScanPoints => {
    const p = scan(wall, ...parts), n = wall.length / 3;
    p.facing = new Float32Array(p.count * 3);
    for (let i = 0; i < n; i++) { p.facing[i * 3 + 2] = i % 2 ? -1 : 1; p.size[i] = 0.06; }
    return p;
  };
  const put = (over: Partial<HintBox> = {}) => box({ y: -0.29, width: 1, depth: 0.4, height: 0.8, ...over });
  it('finds the near face of the wall', () => {
    const [w, ...more] = findWalls(build(cabinet), put());
    expect(more).toEqual([]);
    expect(w!.nz).toBeCloseTo(1, 2);
    expect(w!.d).toBeCloseTo(-0.5, 1);
  });
  it('takes the cabinet off the wall it touches', () => {
    const p = build(cabinet), f = findObject(p, put(), findWalls(p, put()))!;
    expect(under(f, 0, -0.3)).toBe(true);
    expect(under(f, 1, -0.5)).toBe(false);
  });
  it('takes what stands on the cabinet and leaves the cabinet, when the box starts there', () => {
    const at = put({ y: -0.41, z: 0.84, width: 0.85, depth: 0.12, height: 0.6 }), p = build(cabinet, tv), f = findObject(p, at, findWalls(p, at))!;
    const [nx, , nz] = f.dims, lowest = f.cells.indexOf(1) / (nx * nz);
    expect(f.origin[1] + lowest * CELL).toBeGreaterThan(0.75);
  });
  it('carries a baseboard straight through', () => {
    const N = 96, rgb = new Float32Array(N * N * 3), valid = new Uint8Array(N * N).fill(1), hole = new Uint8Array(N * N);
    for (let i = 0; i < N * N; i++) { const x = i % N, y = (i / N) | 0; rgb.fill(y >= 80 ? 0.2 : 0.7, i * 3, i * 3 + 3); if (x > 30 && x < 66 && y > 40) { hole[i] = 1; valid[i] = 0; rgb.fill(0, i * 3, i * 3 + 3); } }
    const out = fillSurface({ width: N, height: N, rgb, valid }, hole, { level: true });
    expect(out[(60 * N + 48) * 3]).toBeCloseTo(0.7, 1);
    expect(out[(90 * N + 48) * 3]).toBeCloseTo(0.2, 1);
  });
});

it('settles a wall the plan knows onto the scan, even where little of it shows', () => {
  const p = scan(shell(-0.4, 0.4, -0.4, 0.4, 0.45), Array.from({ length: 385 }, (_, i) => [-0.7 + (i % 35) * 0.04, 1 + Math.floor(i / 35) * 0.05, -0.55]).flat());
  p.facing = new Float32Array(p.count * 3).map((_, i) => (i % 3 === 2 && i / 3 >= p.count - 385 ? 1 : 0));
  p.size.fill(0.05);
  expect(findWalls(p, box())).toEqual([]);
  const [w] = findWalls(p, box(), [{ nx: 0, nz: 1, d: -0.6 }]);
  expect(w!.d).toBeCloseTo(-0.55, 2);
});
