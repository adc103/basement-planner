import { expect, it } from 'vitest';
import { createEmptyPlan, FixtureSchema } from '../src/core/plan.js';
import { FloorFit, FloorPlacement } from '../src/core/placement.js';
import { objectPreset } from '../src/core/fixtures.js';
import { addWallBetween } from '../src/core/ops.js';

function box(x: number, y: number, width = 24, depth = 24, yaw = 0) {
  return FixtureSchema.parse({ id: x + '/' + y, kind: 'new', category: 'box', shape: 'box',
    x, y, z: 0, width, depth, height: 24, yaw, attachment: { kind: 'floor' } });
}
const size = { width: 24, depth: 24, height: 24 };

it('matches centers or corresponding edges and releases after a deliberate pull', () => {
  const plan = createEmptyPlan();
  plan.fixtures.push(box(0, 0, 40));
  const fit = new FloorFit(plan, size);
  const p = { x: 1, y: 50, yaw: 0 };
  fit.align(p);
  expect(p.x).toBe(0);
  expect(fit.guides.label).toBe('Centers aligned');
  p.x = 2;
  fit.align(p);
  expect(p.x).toBe(0);
  p.x = 3;
  fit.align(p);
  expect(p.x).toBe(3);
  expect(fit.guides.segments).toHaveLength(0);
  p.x = 7;
  fit.align(p);
  expect(p.x).toBe(8);
  expect(fit.guides.label).toBe('Edges aligned');
});

it('uses face gaps for unequal widths and repeats an existing gap in either direction', () => {
  const plan = createEmptyPlan();
  plan.fixtures.push(box(-50, 0, 20), box(60, 0, 40));
  const fit = new FloorFit(plan, size);
  const p = { x: 1, y: 1, yaw: 0 };
  fit.align(p);
  expect(p).toEqual({ x: 0, y: 0, yaw: 0 });
  expect(fit.guides.label).toContain('Equal gaps');
  expect(fit.guides.segments).toHaveLength(28);
  plan.fixtures.push(box(0, 0));
  for (const x of [-100, 120]) {
    p.x = x + 1;
    new FloorFit(plan, size).align(p);
    expect(p.x).toBe(x);
  }
});

it('works on rotated rows and ignores the piece being moved', () => {
  const plan = createEmptyPlan();
  const c = Math.SQRT1_2;
  const moving = box(0, 0);
  plan.fixtures.push(moving, box(-48*c,-48*c,24,24,Math.PI/4), box(48*c,48*c,24,24,Math.PI/4));
  const p = { x: .75, y: .75, yaw: Math.PI / 4 };
  const fit = new FloorFit(plan, size, moving.id);
  fit.align(p);
  expect(p.x).toBeCloseTo(0);
  expect(p.y).toBeCloseTo(0);
  expect(fit.guides.label).toContain('Equal gaps');
});

it('keeps wall contact while centering a placement and does not edit the plan', () => {
  const plan = createEmptyPlan();
  addWallBetween(plan, { x: -120, y: 0 }, { x: 120, y: 0 }, { height: 96, thickness: 4 });
  plan.fixtures.push(box(-48, 14), box(48, 14));
  const preset = objectPreset('custom-box');
  if (preset?.shape !== 'box') throw Error('missing preset');
  const before = JSON.stringify(plan);
  const placement = new FloorPlacement(plan, preset);
  placement.aim({ x: 1, y: 17 });
  expect(placement.pose).toEqual({ x: 0, y: 14, yaw: 0 });
  expect(placement.guide.x).toBe(0);
  expect(placement.snapped).toBe(true);
  expect(placement.fit.guides.label).toContain('Equal gaps');
  expect(JSON.stringify(plan)).toBe(before);
});

it('does not align across walls or with elevated objects', () => {
  const plan = createEmptyPlan();
  addWallBetween(plan, { x: -60, y: 0 }, { x: 60, y: 0 }, { height: 96, thickness: 4 });
  const high = box(0, 96);
  high.z = 60;
  plan.fixtures.push(box(0, -40), high);
  const p = { x: 1, y: 40, yaw: 0 };
  const fit = new FloorFit(plan, size);
  fit.align(p);
  expect(fit.guides.label).toBe('');
  expect(p.x).toBe(1);
});

it('rolls back a suggestion that would push a clear box into an obstacle', () => {
  const plan = createEmptyPlan();
  plan.fixtures.push(box(0, 60), box(-23.5, 0));
  const p = { x: 1, y: 0, yaw: 0 };
  const fit = new FloorFit(plan, size);
  expect(fit.align(p)).toBe('');
  expect(p.x).toBe(1);
  expect(fit.guides.label).toBe('');
});
