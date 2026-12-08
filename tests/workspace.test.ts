import { describe, expect, it } from 'vitest';
import { SpatialMarkSchema } from '../src/core/marks';
import { addOpening, addWallBetween, upsertRoom } from '../src/core/ops';
import { createEmptyPlan } from '../src/core/plan';
import { ProposalReview } from '../src/core/proposal';
import { PlanStore } from '../src/core/store';
import { materialTakeoff } from '../src/core/takeoff';

function sample() {
  const store = new PlanStore(createEmptyPlan());
  let wall = '';
  let room = '';
  store.edit('Draw room', (plan) => {
    const corners = [{ x: 0, y: 0 }, { x: 144, y: 0 }, { x: 144, y: 120 }, { x: 0, y: 120 }];
    corners.forEach((point, i) => {
      const id = addWallBetween(plan, point, corners[(i + 1) % corners.length]!, { height: 96, thickness: 4.5, kind: 'new' })!;
      if (i === 0) wall = id;
    });
    room = upsertRoom(plan, { x: 50, y: 50 }, { name: 'Office' });
  });
  return { store, wall, room };
}

describe('AI proposal review', () => {
  it('derives the preview without editing the base, then applies and undoes it in one step', () => {
    const { store, wall, room } = sample();
    const review = new ProposalReview();
    const base = store.plan;
    review.propose(base, {
      summary: 'Finish the office',
      changes: [{ kind: 'floorFinish', id: room, finish: 'lvp' }, { kind: 'wallHeight', id: wall, height: 90 }],
    });
    expect(review.effectivePlan(base).walls[0]!.height).toBe(90);
    expect(review.effectivePlan(base).rooms[0]!.finish).toBe('lvp');
    expect(store.plan).toBe(base);
    review.previewCompareMode = 'before';
    expect(review.effectivePlan(base)).toBe(base);
    expect(review.apply(store)).toBe(true);
    expect(store.plan.rooms[0]!.finish).toBe('lvp');
    expect(store.undo()).toBe('Apply design proposal');
    expect(store.plan).toEqual(base);
  });

  it('rejects proposals with invalid dimensions or targets and refuses stale apply', () => {
    const { store, wall } = sample();
    const review = new ProposalReview();
    store.edit('Door', (plan) => { addOpening(plan, { wallId: wall, type: 'door', offset: 60, width: 32, height: 80 }); });
    expect(() => review.propose(store.plan, { summary: 'Bad fit', changes: [{ kind: 'wallHeight', id: wall, height: 70 }] })).toThrow(/taller than/);
    expect(() => review.propose(store.plan, { summary: 'Missing target', changes: [{ kind: 'floorFinish', id: 'missing', finish: 'tile' }] })).toThrow(/no longer/);
    review.propose(store.plan, { summary: 'Lower wall', changes: [{ kind: 'wallHeight', id: wall, height: 90 }] });
    store.edit('Rename', (plan) => { plan.name = 'Updated'; });
    expect(review.apply(store)).toBe(false);
    expect(store.plan.walls[0]!.height).toBe(96);
    expect(review.activeProposal).toBeNull();
  });

  it('discards the preview without creating history', () => {
    const { store, room } = sample();
    const review = new ProposalReview();
    review.propose(store.plan, { summary: 'Tile', changes: [{ kind: 'floorFinish', id: room, finish: 'tile' }] });
    review.discard();
    expect(review.effectivePlan(store.plan)).toBe(store.plan);
    expect(store.undoLabel).toBe('Draw room');
  });
});

describe('spatial marks and takeoff', () => {
  it('validates world-independent wall marks with a normal and three coordinates per point', () => {
    const area = { id: 'a', surface: 'wall', kind: 'area', normal: [1, 0, 0], points: [[0, 0, 0], [0, 10, 0], [0, 10, 10]] };
    expect(SpatialMarkSchema.parse(area)).toEqual(area);
    expect(SpatialMarkSchema.safeParse({ ...area, points: [[0, 0], [0, 1]] }).success).toBe(false);
  });

  it('accounts for openings and buys 10% extra floor material', () => {
    const { store, wall } = sample();
    const before = materialTakeoff(store.plan);
    store.edit('Door and finish', (plan) => {
      addOpening(plan, { wallId: wall, type: 'door', offset: 60, width: 36, height: 80 });
      plan.rooms[0]!.finish = 'lvp';
    });
    const after = materialTakeoff(store.plan);
    expect(before.drywallSqFt - after.drywallSqFt).toBeCloseTo(40);
    expect(after.studs).toBeGreaterThan(0);
    expect(after.plateFeet).toBeGreaterThan(0);
    expect(after.flooring[0]!.buySqFt).toBe(Math.ceil(after.flooring[0]!.areaSqFt * 1.1));
  });
});
