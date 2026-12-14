import { describe, expect, it } from 'vitest';
import { createEmptyPlan, parsePlan, rectFixture } from '../src/core/plan';
import { PlanStore } from '../src/core/store';
import { addWallBetween } from '../src/core/ops';
import { attachWallItems, isWallArtLabel } from '../src/core/wallItems';

function plan() {
  const store = new PlanStore(createEmptyPlan());
  store.edit('walls', (d) => {
    addWallBetween(d, { x: 0, y: 0 }, { x: 200, y: 0 }, { height: 96, thickness: 8, kind: 'existing' });
    addWallBetween(d, { x: 0, y: 100 }, { x: 200, y: 100 }, { height: 96, thickness: 4, kind: 'new' });
  });
  return store.plan;
}
const box = (x0: number, x1: number, y: number, z0: number, z1: number) => ({
  label: 'wall art',
  corners: [x0, x1].flatMap((x) => [z0, z1].map((z) => ({ p: { x, y }, z }))),
});

describe('wall art from Space Setup', () => {
  it('hangs a frame on the real wall face it is against', () => {
    const p = plan();
    const [item] = attachWallItems(p, [box(50, 80, 5, 40, 60)]);
    expect(item).toBeDefined();
    expect(item!.wallId).toBe(p.walls[0]!.id);
    expect([item!.u0, item!.u1, item!.v0, item!.v1]).toEqual([50, 80, 40, 60]);
    expect(item!.side).toBe(1); // the +y face is the wall's left
  });
  it('the other face, and nothing for planned walls or far away', () => {
    const p = plan();
    expect(attachWallItems(p, [box(50, 80, -5, 40, 60)])[0]!.side).toBe(-1);
    expect(attachWallItems(p, [box(50, 80, 100, 40, 60)])).toHaveLength(0);
    expect(attachWallItems(p, [box(50, 80, 40, 40, 60)])).toHaveLength(0);
  });
  it('labels', () => {
    expect(isWallArtLabel('WALL_ART')).toBe(true);
    expect(isWallArtLabel('wall art')).toBe(true);
    expect(isWallArtLabel('wall')).toBe(false);
  });
  it('items on a wall that is gone are dropped when a plan loads', () => {
    const raw = JSON.parse(JSON.stringify(plan()));
    raw.fixtures = [rectFixture({ id: 'x', wallId: 'missing', label: 'wall art', u0: 0, u1: 1, v0: 0, v1: 1, side: 1, source: 'scan' })];
    expect(parsePlan(raw).fixtures).toHaveLength(0);
  });
});
