import { describe, expect, it } from 'vitest';
import { IDENTITY } from '../src/core/alignment';
import { addOpening, addWallBetween } from '../src/core/ops';
import { pickNode, pickWall, type Ray3 } from '../src/core/pick';
import { createEmptyPlan } from '../src/core/plan';
import { PlanStore } from '../src/core/store';
import { INCH_M } from '../src/core/units';

/** One 10 ft wall along +x at plan y = 60 in (world z = 1.524 m), 8 ft tall, with a door at 5 ft. */
function setup() {
  const store = new PlanStore(createEmptyPlan());
  store.edit('wall', (d) => void addWallBetween(d, { x: 0, y: 60 }, { x: 120, y: 60 }, { height: 96, thickness: 4 }));
  const wallId = store.plan.walls[0].id;
  store.edit('door', (d) => void addOpening(d, { wallId, type: 'door', offset: 60, width: 32, height: 80 }));
  return store;
}

const look = (x: number, y: number, z: number, tx: number, ty: number, tz: number): Ray3 => {
  const d = { x: tx - x, y: ty - y, z: tz - z };
  const l = Math.hypot(d.x, d.y, d.z);
  return { origin: { x, y, z }, dir: { x: d.x / l, y: d.y / l, z: d.z / l } };
};

describe('pickWall', () => {
  it('hits the near face of a wall and reports position along it', () => {
    const plan = setup().plan;
    const hit = pickWall(plan, IDENTITY, look(30 * INCH_M, 1.5, 0, 30 * INCH_M, 1.5, 2))!;
    expect(hit).not.toBeNull();
    expect(hit.along).toBeCloseTo(30, 1);
    expect(hit.distance).toBeCloseTo(58 * INCH_M, 3); // near face is 2 in in front of center
    expect(hit.opening).toBeUndefined();
  });

  it('reports the door when the ray lands inside it', () => {
    const plan = setup().plan;
    const hit = pickWall(plan, IDENTITY, look(60 * INCH_M, 1.0, 0, 60 * INCH_M, 1.0, 2))!;
    expect(hit.opening?.type).toBe('door');
  });

  it('misses above the wall and past its ends', () => {
    const plan = setup().plan;
    expect(pickWall(plan, IDENTITY, look(30 * INCH_M, 3, 0, 30 * INCH_M, 3, 2))).toBeNull();
    expect(pickWall(plan, IDENTITY, look(200 * INCH_M, 1, 0, 200 * INCH_M, 1, 2))).toBeNull();
  });

  it('ignores walls behind the ray', () => {
    const plan = setup().plan;
    expect(pickWall(plan, IDENTITY, look(30 * INCH_M, 1, 0, 30 * INCH_M, 1, -2))).toBeNull();
  });
});

describe('pickNode', () => {
  it('finds the corner post the ray passes close to', () => {
    const plan = setup().plan;
    const near = pickNode(plan, IDENTITY, look(-0.5, 1.6, 0, 0.02, 1.0, 60 * INCH_M));
    expect(near).not.toBeNull();
    const node = plan.nodes.find((n) => n.id === near!.nodeId)!;
    expect(node.x).toBe(0);
  });

  it('returns nothing when no corner is within tolerance', () => {
    const plan = setup().plan;
    expect(pickNode(plan, IDENTITY, look(1.5, 1.6, 0, 1.5, 1.0, 60 * INCH_M))).toBeNull();
  });
});

import { raySegmentMiss } from '../src/core/pick';
describe('raySegmentMiss', () => {
  const ray = { origin: { x: 0, y: 1, z: 0 }, dir: { x: 0, y: 0, z: -1 } };
  it('hits a crossing segment', () => {
    const r = raySegmentMiss(ray, { x: -1, y: 1, z: -2 }, { x: 1, y: 1, z: -2 });
    expect(r.miss).toBeCloseTo(0);
    expect(r.distance).toBeCloseTo(2);
  });
  it('reports the miss past a segment end', () => {
    const r = raySegmentMiss(ray, { x: 0.5, y: 1, z: -2 }, { x: 1, y: 1, z: -2 });
    expect(r.miss).toBeCloseTo(0.5);
  });
  it('ignores segments behind the ray', () => {
    const r = raySegmentMiss(ray, { x: -1, y: 1, z: 2 }, { x: 1, y: 1, z: 2 });
    expect(r.miss).toBeCloseTo(2);
  });
});

describe('pickFixture', () => {
  it('hits a soffit from below and misses beside it', async () => {
    const { pickFixture } = await import('../src/core/pick');
    const { addSoffitAlong, setJoistHeight } = await import('../src/core/ops');
    const { createEmptyPlan } = await import('../src/core/plan');
    const { PlanStore } = await import('../src/core/store');
    const s = new PlanStore(createEmptyPlan());
    // Duct along x from 0 to 100 in at y = -60 in (1.52 m ahead), 16 in wide, bottom 84 in.
    s.edit('d', (d) => {
      setJoistHeight(d, 94);
      addSoffitAlong(d, { x: 0, y: -60 }, { x: 100, y: -60 }, 16, 84);
    });
    const t = { theta: 0, tx: 0, tz: 0 };
    const up = (x: number, z: number) => ({ origin: { x, y: 1.2, z: 0 }, dir: (() => { const v = { x: 0, y: 2.2 - 1.2, z }; const l = Math.hypot(v.y, v.z); return { x: 0, y: v.y / l, z: v.z / l }; })() });
    const hit = pickFixture(s.plan, t, up(1.0, -1.52));
    expect(hit?.fixture.id).toBe(s.plan.fixtures[0].id);
    expect(pickFixture(s.plan, t, up(-1.0, -1.52))).toBeNull();
  });
});
