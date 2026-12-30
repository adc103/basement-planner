import { expect, it } from 'vitest';
import { LineFit } from '../src/lab/line-fit';
import { LineRoom } from '../src/lab/line-room';

// View of a 4 m wall and two returns. A shelf obscures a strip on the right.
function scan(yaw: number, blocked: boolean, noise = 0) {
  const w = 160, h = 160, c = Math.cos(yaw), s = Math.sin(yaw);
  const pose = [c,0,-s,0, 0,1,0,0, s,0,c,0, 0,1.6,0,1];
  const projection = [1,0,0,0, 0,1,0,0, 0,0,-1,-1, 0,0,-0.2,0];
  const depth = new Float32Array(w*h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const u = 2*(i+0.5)/w-1, v = 1-2*(j+0.5)/h;
    const x = c*u-s, z = -s*u-c;
    let d = Math.min(z < 0 ? -2/z : Infinity, 2/Math.abs(x));
    if (blocked && x*d > 0.72 && x*d < 1.42 && Math.abs(v*d) < 0.15) d *= 0.73;
    depth[j*w+i] = d + noise*Math.sin(i*7+j*3+yaw);
  }
  return { width: w, height: h, pose, projection, depth };
}

it('follows the same plane past a shelf without moving the measured wall', () => {
  for (const noise of [0, 0.02]) {
    const f = new LineFit([0, 1.6, -2], [0, 1], 2.4);
    for (const yaw of [0, -0.3, -0.6, -0.8, 0, 0.3, 0.6, 0.8]) f.add(scan(yaw, true, noise));
    expect(f.confirmed()).toEqual([true, true]);
    const { a, b } = f.line();
    expect(Math.hypot(a[0] - 2, a[1] + 2)).toBeLessThan(0.015);
    expect(Math.hypot(b[0] + 2, b[1] + 2)).toBeLessThan(0.015);
    const empty = scan(0, false);
    empty.depth.fill(0);
    f.add(empty);
    expect(f.line().a).toEqual(a);
  }
});

it('matches a shared endpoint only once when two returns compete', () => {
  const r = new LineRoom();
  r.add({ a: [2, 0], b: [-2, 0], n: [0, 1] });
  r.add({ a: [2, 2], b: [2, 0.05], n: [-1, 0] });
  r.add({ a: [1.5, 2], b: [1.5, 0.05], n: [-1, 0] });
  const [back, near, other] = r.walls();
  expect(back.a).toEqual(near.b);
  expect(other.corners).toEqual([false, false]);
});

it('does not rotate long measured faces several inches to square the room', () => {
  const r = new LineRoom(), d = Math.PI / 90;
  r.add({ a: [4, 0], b: [-4, 0], n: [0, 1] });
  r.add({ a: [-4, 4], b: [4, 4 + 8 * Math.tan(d)], n: [Math.sin(d), -Math.cos(d)] });
  expect(Math.abs(r.walls()[0].a[1])).toBeLessThan(0.035);
});

it('keeps a measured corner when another wall is too far away', () => {
  const r = new LineRoom();
  r.add({ a: [2, 0], b: [-2, 0], n: [0, 1], next: [[2, 1], null] });
  r.add({ a: [2.5, 2], b: [2.5, 0], n: [-1, 0] });
  expect(r.walls()[0].a[0]).toBeCloseTo(2);
  expect(r.walls()[1].corners).toEqual([false, false]);
});