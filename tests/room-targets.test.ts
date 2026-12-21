import { expect, it } from 'vitest';
import { createEmptyPlan, type Plan } from '../src/core/plan';
import { addWallBetween, upsertRoom } from '../src/core/ops';
import { RoomTargets, faceAt } from '../src/core/rooms';

function square(plan: Plan, lo: number, hi: number) {
  const corners = [{ x: lo, y: lo }, { x: hi, y: lo }, { x: hi, y: hi }, { x: lo, y: hi }];
  corners.forEach((a, i) => addWallBetween(plan, a, corners[(i + 1) % 4], { height: 96, thickness: 4 }));
}

it('keeps nested rooms separate and previews the next neutral name without saving it', () => {
  const plan = createEmptyPlan();
  square(plan, 0, 240);
  square(plan, 60, 180);
  const id = upsertRoom(plan, { x: 100, y: 100 }, { name: 'Room 2' });
  const targets = new RoomTargets(plan);
  const inner = faceAt(targets.faces, { x: 100, y: 100 })!;
  const outer = faceAt(targets.faces, { x: 24, y: 24 })!;
  expect(targets.byId.get(id)).toBe(inner);
  expect(outer.holes).toHaveLength(1);
  expect(targets.byFace.get(outer)).toMatchObject({ id: '', name: 'Room 1' });
  expect(targets.byFace.get(outer)?.hint).toContain('280 sq ft');
  expect(faceAt(targets.faces, { x: 300, y: 300 })).toBeUndefined();
  expect(plan.rooms).toHaveLength(1);
});

it('selects the same primary room as the floor renderer after a partition disappears', () => {
  const plan = createEmptyPlan();
  square(plan, 0, 144);
  const id = upsertRoom(plan, { x: 24, y: 24 }, { name: 'Office' });
  upsertRoom(plan, { x: 100, y: 100 }, { name: 'Gym' });
  const targets = new RoomTargets(plan);
  expect(targets.byFace.get(targets.faces[0]!)).toMatchObject({ name: 'Office', id });
  expect(targets.byId.size).toBe(1);
  plan.walls.pop();
  expect(new RoomTargets(plan).faces).toHaveLength(0);
});
