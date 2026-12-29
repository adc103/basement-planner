import { describe, expect, it } from 'vitest';
import { rayHitDepth } from '../src/lab/depth-decode';

describe('rayHitDepth', () => {
  // A camera 1.6 m up looking down -z at a wall 2 m away, with an off-centre lens like the headset's.
  const w = 64, h = 64;
  const projection = [0.9, 0, 0, 0, 0, 0.84, 0, 0, -0.24, -0.19, -1, -1, 0, 0, -0.2, 0];
  const pose = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1.6, 0, 1];
  const view = { width: w, height: h, depth: new Float32Array(w * h).fill(2), projection, pose };

  it('meets the wall where it is, from a hand off to the side', () => {
    const o = [0.2, 1.2, 0.3], d = [0, 0.1, -1];
    const l = Math.hypot(...d);
    const t = rayHitDepth(view, o, d.map((x) => x / l))!;
    // The wall is at z = -2: 2.3 m ahead of the hand along z.
    expect(o[2] + (-1 / l) * t).toBeCloseTo(-2, 1);
  });

  it('finds nothing where the picture has no depth', () => {
    const empty = { ...view, depth: new Float32Array(w * h) };
    expect(rayHitDepth(empty, [0, 1.6, 0], [0, 0, -1])).toBeNull();
  });
});

describe('wallAt', () => {
  const w = 64, h = 64;
  const projection = [0.9, 0, 0, 0, 0, 0.84, 0, 0, -0.24, -0.19, -1, -1, 0, 0, -0.2, 0];
  // Turned 30 degrees and looking up, so the wall at z = -2 meets a ceiling at 2.4 m in the picture.
  const a = Math.PI / 6, c = Math.cos(a), s = Math.sin(a), up = 0.4, cu = Math.cos(up), su = Math.sin(up);
  const pose = [c, 0, -s, 0, s * su, cu, c * su, 0, s * cu, -su, c * cu, 0, 0, 1.6, 0, 1];
  const depth = new Float32Array(w * h);
  for (let r = 0; r < h; r++) for (let k = 0; k < w; k++) {
    const dx = (((k + 0.5) / w) * 2 - 1 + projection[8]) / projection[0], dy = (1 - ((r + 0.5) / h) * 2 + projection[9]) / projection[5];
    const wy = pose[1] * dx + pose[5] * dy - pose[9], wz = pose[2] * dx + pose[6] * dy - pose[10];
    // along the view axis: the nearer of the wall (z = -2) and the ceiling (y = 2.4)
    const tw = wz < -0.05 ? -2 / wz : Infinity, tc = wy > 0.05 ? 0.8 / wy : Infinity;
    depth[r * w + k] = Math.min(tw, tc) < 50 ? Math.min(tw, tc) : 0;
  }
  const v = { width: w, height: h, depth, projection, pose };
  it('reads the wall right up at the ceiling corner, not tipped by the ceiling', async () => {
    const { wallAt } = await import('../src/lab/depth-decode');
    const f = wallAt(v, [-0.6, 2.35, -2], [0, 1.6, 0])!;
    expect(f.n[1]).toBeGreaterThan(0.999);
    expect(Math.abs(f.at[2] + 2)).toBeLessThan(0.01);
  });
});
