import { describe, expect, it } from 'vitest';
import { doorClearances, handlesFor } from '../src/core/handles';
import { addOpening, addWallBetween } from '../src/core/ops';
import { createEmptyPlan } from '../src/core/plan';
import { PlanStore } from '../src/core/store';

describe('handles', () => {
  const s = new PlanStore(createEmptyPlan());
  let wallId = '';
  let doorId = '';
  s.edit('w', (d) => {
    wallId = addWallBetween(d, { x: 0, y: 0 }, { x: 120, y: 0 }, { height: 96, thickness: 4.5 })!;
    doorId = addOpening(d, { wallId, type: 'door', offset: 40, width: 32, height: 80 })!;
  });
  it('gives a wall two corner handles and a slide handle', () => {
    const h = handlesFor(s.plan, 'wall', wallId);
    expect(h.map((x) => x.kind)).toEqual(['node', 'node', 'wall']);
    expect(h[2].x).toBeCloseTo(60);
  });
  it('gives a door a center move handle and resize handles', () => {
    const h = handlesFor(s.plan, 'door', doorId);
    expect(h).toHaveLength(4);
    expect(h[0].x).toBeCloseTo(40);
  });
  it('nothing for missing or other selections', () => {
    expect(handlesFor(s.plan, 'wall', 'nope')).toEqual([]);
    expect(handlesFor(s.plan, 'room', wallId)).toEqual([]);
  });
  it('door clearances to the wall ends', () => {
    expect(doorClearances(s.plan, doorId)).toEqual({ fromA: 24, fromB: 64 });
  });
});
