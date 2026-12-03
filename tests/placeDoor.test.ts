import { describe, expect, it } from 'vitest';
import { addWallBetween, placeDoorBetween, wallEnds } from '../src/core/ops';
import { createEmptyPlan } from '../src/core/plan';
import { PlanStore } from '../src/core/store';

const W = { height: 96, thickness: 4.5, kind: 'existing' as const };
const door = { type: 'door' as const, height: 80, kind: 'existing' as const };

describe('placeDoorBetween', () => {
  it('puts a door inside a wall that covers the doorway', () => {
    const s = new PlanStore(createEmptyPlan());
    s.edit('w', (d) => void addWallBetween(d, { x: 0, y: 0 }, { x: 120, y: 0 }, W));
    let r: unknown;
    s.edit('d', (d) => (r = placeDoorBetween(d, { x: 40, y: 2 }, { x: 72, y: 2 }, door)));
    expect(r).toHaveProperty('id');
    expect(s.plan.openings[0].offset).toBeCloseTo(56);
    expect(s.plan.openings[0].width).toBe(32);
  });
  it('extends a wall traced on one side of the doorway', () => {
    const s = new PlanStore(createEmptyPlan());
    s.edit('w', (d) => void addWallBetween(d, { x: 0, y: 0 }, { x: 50, y: 0 }, W));
    let r: unknown;
    s.edit('d', (d) => (r = placeDoorBetween(d, { x: 50, y: 1 }, { x: 82, y: 1 }, door)));
    expect(r).toHaveProperty('id');
    const w = s.plan.walls[0];
    expect(wallEnds(s.plan, w).b.x).toBeCloseTo(84);
  });
  it('bridges two pieces either side of the doorway', () => {
    const s = new PlanStore(createEmptyPlan());
    s.edit('w', (d) => {
      addWallBetween(d, { x: 0, y: 0 }, { x: 50, y: 0 }, W);
      addWallBetween(d, { x: 84, y: 0 }, { x: 150, y: 0 }, W);
    });
    let r: unknown;
    s.edit('d', (d) => (r = placeDoorBetween(d, { x: 51, y: 0 }, { x: 83, y: 0 }, door)));
    expect(r).toHaveProperty('id');
    expect(s.plan.walls).toHaveLength(2);
    const host = s.plan.walls.find((w) => w.id === s.plan.openings[0].wallId)!;
    expect(host.kind).toBe('existing');
  });
  it('explains when no wall is there', () => {
    const s = new PlanStore(createEmptyPlan());
    let r: unknown;
    s.edit('d', (d) => (r = placeDoorBetween(d, { x: 0, y: 0 }, { x: 32, y: 0 }, door)));
    expect(r).toHaveProperty('error');
  });
});
