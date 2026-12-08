import { fixtureSoffits } from '../src/core/fixtures';
import { describe, expect, it } from 'vitest';
import { ceilingFor, dropHeight, soffitPoly } from '../src/core/ceiling';
import { addSoffitAlong, addWallBetween, setJoistHeight, setSoffitWidth, upsertRoom } from '../src/core/ops';
import { createEmptyPlan, type Plan } from '../src/core/plan';
import { findRoomFaces, faceAt } from '../src/core/rooms';
import { PlanStore } from '../src/core/store';

function room(joists: number | null, duct: number | null) {
  const s = new PlanStore(createEmptyPlan());
  s.edit('room', (d) => {
    const o = { height: 96, thickness: 4.5 };
    addWallBetween(d, { x: 0, y: 0 }, { x: 144, y: 0 }, o);
    addWallBetween(d, { x: 144, y: 0 }, { x: 144, y: 120 }, o);
    addWallBetween(d, { x: 144, y: 120 }, { x: 0, y: 120 }, o);
    addWallBetween(d, { x: 0, y: 120 }, { x: 0, y: 0 }, o);
    upsertRoom(d, { x: 72, y: 60 }, { name: 'Bedroom' });
    if (joists !== null) setJoistHeight(d, joists);
    if (duct !== null) addSoffitAlong(d, { x: 10, y: 60 }, { x: 130, y: 60 }, 16, duct);
  });
  return s;
}
const info = (plan: Plan, type?: 'open' | 'drywall' | 'drop', height?: number) => {
  const r = { ...plan.rooms[0], ceilingType: type ?? null, ceilingHeight: height ?? null };
  return ceilingFor(plan, r, faceAt(findRoomFaces(plan), r.seed)!.outline);
};

describe('ceilingFor', () => {
  it('open joists: the ceiling is the real joists, lowest point the duct', () => {
    const c = info(room(92, 80).plan, 'open');
    expect(c).toMatchObject({ height: 92, lowest: 80, lowWarning: true, ductsHidden: false });
    expect(c.soffits).toHaveLength(1);
  });
  it('drywall hangs on the joists; the duct gets a soffit', () => {
    const c = info(room(92, 86).plan, 'drywall');
    expect(c.height).toBe(91.5);
    expect(c.lowest).toBe(85.5);
    expect(c.lowWarning).toBe(false);
  });
  it('a drop ceiling goes under the duct and hides it', () => {
    const c = info(room(92, 86).plan, 'drop');
    expect(c.height).toBe(84);
    expect(c.ductsHidden).toBe(true);
    expect(c.lowest).toBe(84);
  });
  it('a drop ceiling set above the duct leaves it showing', () => {
    const c = info(room(96, 86).plan, 'drop', 90);
    expect(c.ductsHidden).toBe(false);
    expect(c.lowest).toBe(86);
  });
  it('unknown until the joists are measured', () => {
    const c = info(room(null, null).plan, 'drywall');
    expect(c.height).toBeNull();
    expect(c.lowWarning).toBe(false);
  });
  it('drop height defaults', () => {
    expect(dropHeight(96, null)).toBe(92);
    expect(dropHeight(96, 88)).toBe(86);
    expect(dropHeight(null, null)).toBeNull();
  });
});

describe('ceiling ops', () => {
  it('measuring the joists moves planned walls at the default height with it', () => {
    const s = room(null, null);
    s.edit('j', (d) => setJoistHeight(d, 91.6));
    expect(s.plan.settings.joistHeight).toBeCloseTo(91.6);
    expect(s.plan.walls.every((w) => w.height === 92)).toBe(true);
  });
  it('soffit width rebuilds its footprint', () => {
    const s = room(92, 84);
    const id = fixtureSoffits(s.plan)[0].id;
    s.edit('w', (d) => void setSoffitWidth(d, id, 24));
    const p = fixtureSoffits(s.plan)[0].poly;
    expect(Math.abs(p[0].y - p[3].y)).toBeCloseTo(24);
    expect(soffitPoly({ x: 0, y: 0 }, { x: 10, y: 0 }, 4)).toHaveLength(4);
  });
});

describe('gridSegments', () => {
  it('tiles a 10 x 8 ft room in 2 x 4 ft, centred', async () => {
    const { gridSegments } = await import('../src/core/ceiling');
    const segs = gridSegments([{ x: 0, y: 0 }, { x: 120, y: 0 }, { x: 120, y: 96 }, { x: 0, y: 96 }], 0);
    // 120 / 24 and 96 / 48 divide evenly: whole tiles, no border strips.
    const vertical = segs.filter(([a, b]) => Math.abs(a.x - b.x) < 1e-6);
    const horizontal = segs.filter(([a, b]) => Math.abs(a.y - b.y) < 1e-6);
    expect(vertical.map(([a]) => Math.round(a.x))).toEqual([24, 48, 72, 96]);
    expect(horizontal.map(([a]) => Math.round(a.y))).toEqual([48]);
  });
});
