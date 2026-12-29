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
