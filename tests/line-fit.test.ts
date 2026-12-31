import { describe, expect, it } from 'vitest';
import { wallAt } from '../src/lab/depth-decode';
import { DepthHistory, LineFit, selectedBand } from '../src/lab/line-fit';

// A wall turned 1.5 degrees, about 2 m ahead (z = -2 at x = 0), with a couch whose front is at z = -1.3 up to 0.9 m.
const tilt = (1.5 * Math.PI) / 180, nx = Math.sin(tilt), nz = Math.cos(tilt), off = -2 * nz;
const w = 160, h = 160;
const projection = [0.9, 0, 0, 0, 0, 0.84, 0, 0, -0.24, -0.19, -1, -1, 0, 0, -0.2, 0];
const look = (yaw: number) => {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const pose = [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 1.6, 0, 1];
  const depth = new Float32Array(w * h);
  for (let r = 0; r < h; r++) for (let k = 0; k < w; k++) {
    const dx = (((k + 0.5) / w) * 2 - 1 + projection[8]) / projection[0], dy = (1 - ((r + 0.5) / h) * 2 + projection[9]) / projection[5];
    // World direction for one unit along the view axis.
    const X = pose[0] * dx + pose[4] * dy - pose[8], Y = dy, Z = pose[2] * dx + pose[6] * dy - pose[10];
    const toward = X * nx + Z * nz;
    let t = toward < -0.05 ? off / toward : Infinity;
    const tc = Z < -0.05 ? -1.3 / Z : Infinity, yc = 1.6 + Y * tc, xc = X * tc;
    if (yc < 0.9 && Math.abs(xc) < 1 && tc < t) t = tc;
    depth[r * w + k] = t < 8 ? t : 0;
  }
  return { width: w, height: h, depth, projection, pose };
};

describe('a wall followed along one height', () => {
  it('grows as you look left and right, and fits the wall above the couch', () => {
    const start = (2 - 0.3 * nx) / nz; // where the wall is at x = 0.3
    const f = new LineFit([0.3, 1.9, -start], [0, 1]);
    f.add(look(0));
    const first = f.span();
    f.add(look(0.6));
    f.add(look(-0.6));
    expect(f.span()).toBeGreaterThan(first + 0.5);
    const l = f.line();
    // Facing the turned wall, and on it all along.
    expect(Math.abs(Math.atan2(l.n[0], l.n[1]) - tilt)).toBeLessThan((0.3 * Math.PI) / 180);
    for (const p of [l.a, l.b, l.at]) expect(Math.abs(p[0] * nx + p[1] * nz - off)).toBeLessThan(0.01);
  });

  it('fits the couch when pointed at the couch', () => {
    const f = new LineFit([0, 0.6, -1.3], [0, 1]);
    f.add(look(0));
    expect(Math.abs(f.line().at[1] + 1.3)).toBeLessThan(0.01);
  });

  it('sees an end reach its corner only once the side wall there is in view', () => {
    // The same camera in a square corner: wall ahead at z = -2, side wall at x = 1.5.
    const inCorner = (yaw: number) => {
      const v = look(yaw), depth = new Float32Array(w * h), p = v.pose;
      for (let r = 0; r < h; r++) for (let k = 0; k < w; k++) {
        const dx = (((k + 0.5) / w) * 2 - 1 + projection[8]!) / projection[0]!, dy = (1 - ((r + 0.5) / h) * 2 + projection[9]!) / projection[5]!;
        const X = p[0]! * dx + p[4]! * dy - p[8]!, Z = p[2]! * dx + p[6]! * dy - p[10]!;
        depth[r * w + k] = Math.min(Z < 0 ? -2 / Z : 8, X > 0 ? 1.5 / X : 8);
      }
      return { ...v, depth };
    };
    const f = new LineFit([-0.5, 1.9, -2], [0, 1]);
    f.add(inCorner(0.5));
    expect(f.corners()).toEqual([false, false]);
    f.add(inCorner(-0.7));
    // Seen from the room, facing the wall, end a is the one on the right.
    expect(f.corners()).toEqual([true, false]);
    // The corner is where the two walls cross, good to 2 cm, and the wall across is followed from there.
    const l = f.line();
    expect(Math.abs(l.a[0] - 1.5)).toBeLessThan(0.02);
    expect(Math.abs(l.next[0]![0] - 1.5)).toBeLessThan(0.03);
    expect(l.next[0]![1]).toBeGreaterThan(-1.5);
    expect(l.next[1]).toBeNull();
  });

  it('does not call something short standing out from the wall a corner', () => {
    // The wall stops at x = 0.8, with only a 30 cm fold there, like a curtain's; beyond it, nothing.
    const fold = (yaw: number) => {
      const v = look(yaw), depth = new Float32Array(w * h), p = v.pose;
      for (let r = 0; r < h; r++) for (let k = 0; k < w; k++) {
        const dx = (((k + 0.5) / w) * 2 - 1 + projection[8]!) / projection[0]!, dy = (1 - ((r + 0.5) / h) * 2 + projection[9]!) / projection[5]!;
        const X = p[0]! * dx + p[4]! * dy - p[8]!, Z = p[2]! * dx + p[6]! * dy - p[10]!;
        const wall = Z < 0 && X * (-2 / Z) < 0.8 ? -2 / Z : 0, side = X > 0 ? 0.8 / X : 0;
        depth[r * w + k] = side && Z * side > -2 && Z * side < -1.7 ? side : wall;
      }
      return { ...v, depth };
    };
    const f = new LineFit([0, 1.9, -2], [0, 1]);
    for (const y of [0, -0.4, 0.3]) f.add(fold(y));
    expect(f.corners()).toEqual([false, false]);
  });

  it('does not take the ceiling for wall when aimed right under it', () => {
    // A wall at z = -2 that stops at x = 0.6 and opens to more room behind, all under one ceiling at 2.4 m.
    const roofed = (yaw: number) => {
      const v = look(yaw), depth = new Float32Array(w * h), p = v.pose;
      for (let r = 0; r < h; r++) for (let k = 0; k < w; k++) {
        const dx = (((k + 0.5) / w) * 2 - 1 + projection[8]!) / projection[0]!, dy = (1 - ((r + 0.5) / h) * 2 + projection[9]!) / projection[5]!;
        const X = p[0]! * dx + p[4]! * dy - p[8]!, Y = p[1]! * dx + p[5]! * dy - p[9]!, Z = p[2]! * dx + p[6]! * dy - p[10]!;
        const wall = Z < 0 ? (X * (-2 / Z) < 0.6 ? -2 / Z : -4 / Z) : 8;
        depth[r * w + k] = Math.min(wall, Y > 0.01 ? 0.8 / Y : 8);
      }
      return { ...v, depth };
    };
    const at: [number, number, number] = [0, 2.36, -2], careless = new LineFit(at, [0, 1]), f = new LineFit(at, [0, 1], 2.4);
    for (const y of [0, 0.2, -0.2]) { careless.add(roofed(y)); f.add(roofed(y)); }
    // End a is the open one, on the right; with the ceiling counted, the line runs on past it.
    expect(careless.line().a[0]).toBeGreaterThan(0.8);
    expect(Math.abs(f.line().a[0] - 0.6)).toBeLessThan(0.1);
    expect(f.corners()[0]).toBe(false);
    expect(f.h).toBe(2.36);
  });
});

it('keeps a genuinely angled return when the seam itself has no depth', () => {
  const f = new LineFit([0, 1.9, -2], [0, 1]);
  for (const yaw of [0, -0.45, -0.7]) {
    const v = look(yaw);
    for (let col = 0; col < w; col++) {
      const dx = ((col + 0.5) / 80 - 1 + projection[8]) / projection[0];
      const x = v.pose[0] * dx - v.pose[8], z = v.pose[2] * dx - v.pose[10];
      // Front z = -2, side x = 1.5 + 0.25 (z + 2). Mask 10 cm at the joint.
      const d = Math.min(z < 0 ? -2 / z : Infinity, x > 0.25 * z ? 2 / (x - 0.25 * z) : Infinity);
      for (let row = 0; row < h; row++) v.depth[row * w + col] = Math.hypot(x * d - 1.5, z * d + 2) < 0.1 ? 0 : d;
    }
    f.add(v);
  }
  expect(f.corners()).toEqual([true, false]);
  expect(Math.abs(f.line().a[0] - 1.5)).toBeLessThan(0.03);
  expect(f.line().next[0]![0]).toBeGreaterThan(1.7);
});

// A flat wall at z=-2. The right side can turn, end at a doorway, or disappear behind clutter.
function surface(side: boolean, clutter = false, stripOnly = false) {
  const v = look(0);
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
    const x = ((c + 0.5) / 80 - 1 + projection[8]) / projection[0];
    const y = (1 - (r + 0.5) / 80 + projection[9]) / projection[5];
    let d = x <= 0.5 ? 2 : side ? 1 / x : 4;
    if (clutter && 1.6 + 1.5 * y < 1.82) d = 1.5;
    if (stripOnly && Math.abs(1.6 + d * y - 2) > 0.08) d = 0;
    v.depth[r * w + c] = d;
  }
  return v;
}

it('does not move to a cabinet below the selected strip or invent a corner across a doorway', () => {
  const f = new LineFit([0, 2, -2], [0, 1], 2.4);
  const v = surface(false, true);
  for (let i = 0; i < 12; i++) f.add(v);
  expect(f.line().at[1]).toBeCloseTo(-2, 2);
  expect(f.line().a[0]).toBeCloseTo(1, 1);
  expect(f.confirmed()).toEqual([false, false]);
});

it('requires a return at another height and in multiple pictures', () => {
  const f = new LineFit([0, 2, -2], [0, 1], 2.4);
  const strip = surface(true, false, true);
  for (let i = 0; i < 5; i++) f.add(strip);
  expect(f.confirmed()[0]).toBe(false);
  const full = new LineFit([0, 2, -2], [0, 1], 2.4);
  full.add(surface(true));
  expect(full.confirmed()[0]).toBe(false);
  full.add(surface(true));
  expect(full.confirmed()).toEqual([true, false]);
  expect(full.line().a[0]).toBeCloseTo(1, 1);
});

it('bounds history, excludes the current frame, and reuses a previously visible corner', () => {
  const history = new DepthHistory(), now = surface(true);
  for (let c = 0; c < w; c++) if (c >= 128) {
    for (let r = 0; r < h; r++) now.depth[r * w + c] = 0;
  }
  for (let t = 0; t < 15000; t += 500) history.remember(surface(true), t);
  history.remember(now, 15000);
  const recent = history.recent(now, 15000);
  expect(recent).toHaveLength(23);
  expect(recent).not.toContain(now);
  expect(history.recent(now, 28000)).toHaveLength(0);
  const f = new LineFit([0, 2, -2], [0, 1], 2.4, true, recent);
  f.add(now);
  expect(f.corners()[0]).toBe(false);
  for (let i = 0; i < 6; i++) f.add(now);
  expect(f.confirmed()[0]).toBe(true);
  expect(f.pictures).toBe(7);
});

it('leaves a fully hidden end unconfirmed even with repeated views of the obstruction', () => {
  const v = surface(true);
  for (let row = 0; row < h; row++) for (let col = 120; col < w; col++) v.depth[row * w + col] = 1.3;
  const f = new LineFit([0, 2, -2], [0, 1], 2.4);
  for (let i = 0; i < 6; i++) f.add(v);
  expect(f.confirmed()).toEqual([false, false]);
  expect(f.line().a[0]).toBeLessThan(0.9);
  expect(f.line().at[1]).toBeCloseTo(-2, 2);
});

it('does not let one dense depth frame replace the selected face in a single-wall scan', () => {
  const plane = new LineFit([0,1.6,-2], [0,1], 2.4, true, [], true);
  const v = look(0);
  const face = (size: number, meters: number) => ({
    ...v, width:size, height:size, depth:new Float32Array(size*size).fill(meters),
    projection:[1,0,0,0, 0,1,0,0, 0,0,-1,-1, 0,0,-.2,0],
    pose:[1,0,0,0, 0,1,0,0, 0,0,1,0, 0,1.6,0,1],
  });
  const normal = face(160,2);
  for (let i=0;i<6;i++) plane.add(normal);
  plane.add(face(320,1.93));
  expect(plane.line().at[1]).toBeCloseTo(-2,2);
});

it('clips a near-ceiling pick and ignores a closer surface below it from aim through fit', () => {
  const at: [number,number,number] = [0,2.29,-2];
  const band = selectedBand(at[1],2.4);
  expect(band[0]).toBeCloseTo(2.21);
  expect(band[1]).toBeCloseTo(2.30);
  const v = look(0);
  const aim = () => wallAt(v,at,[0,1.6,0],.25,band);
  const fit = () => {
    const f = new LineFit(at,[0,1],2.4,true,[],true);
    f.add(v);
    return f.line();
  };
  const original = aim(), clear = fit();
  expect(original).toBeTruthy();
  for (let r=0; r<h; r++) for (let c=0; c<w; c++) {
    const dy = (1-2*(r+.5)/h+projection[9])/projection[5];
    if (1.6 + dy*v.depth[r*w+c] < 2.2) v.depth[r*w+c] = 1.98;
  }
  expect(aim()).toEqual(original);
  expect(fit()).toEqual(clear);
});
