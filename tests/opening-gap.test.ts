import { expect, it } from 'vitest';
import { addOpening, addWallBetween, openingLeftIsA, setOpeningGap } from '../src/core/ops';
import { createEmptyPlan } from '../src/core/plan';
import { PlanStore } from '../src/core/store';
import { doorClearances } from '../src/core/handles';

it('maps left to the visible side of a diagonal wall without flipping on the axis', () => {
  const a = { x: 0, y: 0 }, b = { x: 96, y: 96 };
  expect(openingLeftIsA(a, b, { x: 0, y: 48 })).toBe(true);
  expect(openingLeftIsA(a, b, { x: 48, y: 0 })).toBe(false);
  expect(openingLeftIsA(b, a, { x: 48, y: 0 })).toBe(true);
  expect(openingLeftIsA(a, b, { x: 48, y: 49 }, false)).toBe(false);
});

it.each(['door', 'window', 'opening'] as const)('positions a %s by either edge and supports exact undo', type => {
  const plan = createEmptyPlan();
  const wallId = addWallBetween(plan, { x: 0, y: 0 }, { x: 120, y: 0 }, { thickness: 4, height: 96 })!;
  const id = addOpening(plan, { wallId, type, width: 32, height: 48, offset: 60, sill: type === 'window' ? 30 : 0, hinge: 'a', swing: 'left' })!;
  const store = new PlanStore(plan);
  expect(store.edit('Move', d => setOpeningGap(d, id, true, 12.5))).toBe(true);
  expect(doorClearances(store.plan, id)).toEqual({ fromA: 12.5, fromB: 75.5 });
  expect(store.edit('Move', d => setOpeningGap(d, id, false, 24))).toBe(true);
  expect(doorClearances(store.plan, id)).toEqual({ fromA: 64, fromB: 24 });
  store.undo();
  store.undo();
  expect(store.plan.openings).toEqual(plan.openings);
});

it('rejects overlapping, locked and out-of-range positions without clamping', () => {
  const plan = createEmptyPlan();
  const wallId = addWallBetween(plan, { x: 0, y: 0 }, { x: 144, y: 0 }, { thickness: 4, height: 96 })!;
  const door = { wallId, type: 'door', width: 32, height: 80, sill: 0, hinge: 'a', swing: 'left' } as const;
  const id = addOpening(plan, { ...door, offset: 24 })!;
  addOpening(plan, { ...door, offset: 110 });
  for (const gap of [0, 96, 200, NaN]) expect(setOpeningGap(plan, id, true, gap)).toBe(false);
  plan.walls[0]!.locked = true;
  expect(setOpeningGap(plan, id, true, 30)).toBe(false);
  expect(plan.openings[0]!.offset).toBe(24);
});
