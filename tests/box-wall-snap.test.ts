import { describe, expect, it } from 'vitest';
import { createEmptyPlan, WallSchema } from '../src/core/plan';
import { detentYaw, snapBoxToWall } from '../src/core/surfaceSnap';

describe('magnetic box wall alignment', () => {
  it.each([0, Math.PI / 3])('is flush on both sides of a wall at angle %f, with hysteresis', (angle) => {
    const plan = createEmptyPlan();
    const dx = Math.cos(angle), dy = Math.sin(angle);
    plan.nodes = [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 120 * dx, y: 120 * dy }];
    plan.walls = [WallSchema.parse({ id: 'w', a: 'a', b: 'b', height: 96, thickness: 6 })];
    const box = { width: 32, depth: 24 };
    for (const side of [1, -1] as const) {
      const point = (distance: number) => ({ x: dx * 60 - dy * side * distance, y: dy * 60 + dx * side * distance });
      const snap = snapBoxToWall(plan, point(21), box)!;
      expect(snap.side).toBe(side);
      expect(snap.x).toBeCloseTo(point(15).x);
      expect(snap.y).toBeCloseTo(point(15).y);
      expect(Math.cos(snap.yaw)).toBeCloseTo(dx * side);
      expect(Math.sin(snap.yaw)).toBeCloseTo(dy * side);
      expect(snapBoxToWall(plan, point(24), box)).toBeNull();
      expect(snapBoxToWall(plan, point(24), box, snap)?.wallId).toBe('w');
      expect(snapBoxToWall(plan, point(26), box, snap)).toBeNull();
    }
    plan.walls[0].demolish = true;
    expect(snapBoxToWall(plan, { x: dx * 60 - dy * 15, y: dy * 60 + dx * 15 }, box)).toBeNull();
  });
  it('attracts angles near every 15-degree heading without discontinuities', () => {
    const heading = Math.PI / 12;
    expect(detentYaw(heading)).toBeCloseTo(heading);
    expect(detentYaw(heading + 0.01)).toBeLessThan(heading + 0.01);
    expect(detentYaw(heading + Math.PI / 24)).toBeCloseTo(heading + Math.PI / 24);
  });
});
