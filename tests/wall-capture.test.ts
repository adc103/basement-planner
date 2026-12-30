import { expect, it } from 'vitest';
import { LineFit } from '../src/lab/line-fit';
import { LineRoom } from '../src/lab/line-room';
import { EndWatch } from '../src/lab/end-watch';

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
    expect(f.corners()).toEqual([true, true]);
    const { a, b } = f.line();
    expect(Math.hypot(a[0] - 2, a[1] + 2)).toBeLessThan(0.015);
    expect(Math.hypot(b[0] + 2, b[1] + 2)).toBeLessThan(0.015);
    const empty = scan(0, false);
    empty.depth.fill(0);
    f.add(empty);
    expect(f.observed).toBe(false);
  }
});

it('does not collapse a short return onto a single corner', () => {
  const room = new LineRoom();
  room.add({ a: [0, 0], b: [-2, 0], n: [0, 1] });
  room.add({ a: [0, 0.7], b: [0, 0], n: [-1, 0] });
  const [base, side] = room.walls();
  expect(side!.a[1]).toBeCloseTo(0.7);
  expect(side!.b).toEqual(base!.a);
  expect(side!.corners).toEqual([false, true]);
});

it('does not count a pause as a hold or keep a lost corner', () => {
  const w = new EndWatch();
  const look = (dt: number, seen = true) => w.look([0,0], [1,0], [[1,0],[-1,0]], [seen,false], dt);
  look(0.1); look(0.1); look(1);
  expect(w.done(0)).toBe(false);
  look(0.11); look(0.11);
  expect(w.done(0)).toBe(true);
  look(0.1, false);
  expect(w.done(0)).toBe(false);
});
