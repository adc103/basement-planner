import { describe, expect, it } from 'vitest';
import { composePose, invertPose, type Pose2 } from '../src/core/pose2';

const apply = (p: Pose2, x: number, y: number) => [Math.cos(p.yaw) * x - Math.sin(p.yaw) * y + p.x, Math.sin(p.yaw) * x + Math.cos(p.yaw) * y + p.y];

describe('2D rigid moves', () => {
  const a = { x: 0.3, y: -1.2, yaw: 0.4 };
  const b = { x: -2, y: 0.5, yaw: -1.1 };
  it('compose applies b then a', () => {
    const [bx, by] = apply(b, 1.5, 2);
    const [ex, ey] = apply(a, bx!, by!);
    const [cx, cy] = apply(composePose(a, b), 1.5, 2);
    expect(cx).toBeCloseTo(ex!, 9);
    expect(cy).toBeCloseTo(ey!, 9);
  });
  it('a move after its inverse is no move', () => {
    const z = composePose(a, invertPose(a));
    expect(Math.hypot(z.x, z.y)).toBeCloseTo(0, 9);
    expect(z.yaw).toBeCloseTo(0, 9);
  });
  it('the drift correction: undoing a change in offset from the room', () => {
    // Recorded: the plan sat f0 from Space Setup's fit. Now the anchor came back with drift d, so the fit is f = d^-1 after f0 ... the correction c = f after f0^-1 equals d^-1.
    const f0 = { x: 0.05, y: -0.02, yaw: 0.01 };
    const drift = { x: 0.4, y: 0.1, yaw: 0.2 };
    const f = composePose(invertPose(drift), f0);
    const c = composePose(f, invertPose(f0));
    const d = invertPose(drift);
    expect(c.x).toBeCloseTo(d.x, 9);
    expect(c.y).toBeCloseTo(d.y, 9);
    expect(c.yaw).toBeCloseTo(d.yaw, 9);
  });
});
