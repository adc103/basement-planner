import { describe, expect, it } from 'vitest';
import { produce } from 'immer';
import { addWallBetween, wallEnds } from '../src/core/ops';
import { createEmptyPlan } from '../src/core/plan';
import { defaultSnapOptions, slideSnap, snap } from '../src/core/snapping';

const W = { height: 96, thickness: 4 };

describe('slideSnap', () => {
  // Wall to slide: along x at y=0. A parallel wall at y=100 (4 in thick), a corner at y=48.
  const plan = produce(createEmptyPlan(), (d) => {
    addWallBetween(d, { x: 0, y: 0 }, { x: 120, y: 0 }, W);
    addWallBetween(d, { x: 200, y: 100 }, { x: 300, y: 100 }, W);
    addWallBetween(d, { x: 400, y: 48 }, { x: 400, y: 0.5 }, W);
  });
  const id = plan.walls[0]!.id;
  const start = { ...wallEnds(plan, plan.walls[0]!), thickness: 4 };

  it('lines the centre up with another corner', () => {
    const r = slideSnap(plan, id, start, 46.5, 3);
    expect(r.across).toBe(48);
    expect(r.guide?.p).toEqual({ x: 400, y: 48 });
  });

  it('puts a face flush with a parallel wall face', () => {
    // Faces meet when centres are 4 in apart: 96 (below) or 104.
    expect(slideSnap(plan, id, start, 95, 2).across).toBe(96);
    expect(slideSnap(plan, id, start, 103.2, 2).across).toBe(104);
  });

  it('falls back to whole inches away from anything', () => {
    expect(slideSnap(plan, id, start, 70.4, 2)).toEqual({ across: 70, guide: null });
  });
});

describe('snap with more anchors', () => {
  it('measures along each guide from its own anchor (a corner with three walls stays put)', () => {
    // Regression: lengths on another anchor's guide were measured from the first anchor, jumping the corner 10 ft.
    const plan = createEmptyPlan();
    const r = snap(plan, { x: 4, y: -40 }, { ...defaultSnapOptions, tolerance: 2, from: { x: 0, y: -160 }, alsoFrom: [{ x: -120, y: -40 }, { x: 120, y: -40 }] });
    expect(Math.hypot(r.point.x - 4, r.point.y + 40)).toBeLessThan(2.5);
  });

  it('gives 90 degree guides from every neighbour of a dragged corner', () => {
    // A corner dragged near (100, 52): 90 degrees from the neighbour at (0, 50) gives y=50; from (100, 150) gives x=100.
    const plan = createEmptyPlan();
    const r = snap(plan, { x: 101.5, y: 51.5 }, { ...defaultSnapOptions, tolerance: 3, from: { x: 0, y: 50 }, alsoFrom: [{ x: 100, y: 150 }] });
    expect(r.point.x).toBeCloseTo(100, 3);
    expect(r.point.y).toBeCloseTo(50, 3);
  });
});
