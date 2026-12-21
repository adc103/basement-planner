import { expect, it } from 'vitest';
import { createEmptyPlan, FixtureSchema } from '../src/core/plan.js';
import { addOpening, addWallBetween } from '../src/core/ops.js';
import { WallMount } from '../src/core/wall-mount.js';

function scene() {
  const plan = createEmptyPlan();
  const wallId = addWallBetween(plan, { x: 0, y: 0 }, { x: 0, y: 200 }, { thickness: 4, height: 96 })!;
  for (const offset of [40, 120]) plan.fixtures.push(FixtureSchema.parse({
    shape: 'rect', id: String(offset), category: 'picture', kind: 'new', width: 20, height: 24, depth: 1,
    x: 0, y: 0, z: 42, attachment: { kind: 'wall', wallId, side: 1, offset },
  }));
  return { plan, wall: plan.walls[0]! };
}

it('aligns wall centers and spacing on one face of a rotated wall', () => {
  const { plan, wall } = scene();
  const m = new WallMount(plan, wall, 1, 20, 24, 1);
  m.aim(81, 43);
  expect(m.guides.label).toContain('Equal gaps');
  expect([m.offset, m.bottom, m.outline.length]).toEqual([80, 42, 16]);
  expect(m.sideAt({ x: -10, y: 30 })).toBe(1);
  const back = new WallMount(plan, wall, -1, 20, 24, 1);
  back.aim(81, 43);
  expect([back.offset, back.bottom, back.guides.label]).toEqual([81, 43, '']);
});

it('respects fixed mounting heights, bounds, and the grabbed item', () => {
  const { plan, wall } = scene();
  const m = new WallMount(plan, wall, 1, 20, 24, 1, '', '40');
  m.aim(41, 43, true);
  expect([m.offset, m.bottom, m.warning]).toEqual([41, 43, '']);
  m.aim(209, 99);
  expect([m.offset, m.bottom]).toEqual([190, 72]);
});

it('does not pull a clear frame into an opening and warns on direct overlap', () => {
  const { plan, wall } = scene();
  addOpening(plan, { wallId: wall.id, type: 'window', offset: 60, width: 21, height: 24, sill: 42, hinge: 'a', swing: 'left' });
  const m = new WallMount(plan, wall, 1, 20, 24, 1);
  m.aim(81, 42);
  expect(m.offset).toBe(81);
  expect(m.guides.label).toBe('');
  m.aim(60, 42);
  expect(m.warning).toBe('Overlaps opening');
  m.aim(120, 42);
  expect(m.warning).toBe('Overlaps object');
});
