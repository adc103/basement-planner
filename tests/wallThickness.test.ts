import { describe, expect, it } from 'vitest';
import { createEmptyPlan } from '../src/core/plan';
import { PlanStore } from '../src/core/store';
import { replaceExistingWalls, setWallThickness, wallEnds } from '../src/core/ops';
import { wallsFromScan, type P3, type ScanPlane } from '../src/core/roomScan';
import { computeFootprints } from '../src/core/wallGeometry';

const toPlan = (w: P3) => ({ p: { x: w.x / 0.0254, y: w.z / 0.0254 }, y: w.y });
const wall = (x0: number, z0: number, x1: number, z1: number): ScanPlane => ({
  label: 'wall',
  points: [{ x: x0, y: 0, z: z0 }, { x: x1, y: 0, z: z1 }, { x: x1, y: 2.4, z: z1 }, { x: x0, y: 2.4, z: z0 }],
});
const floor = (x0: number, z0: number, x1: number, z1: number): ScanPlane => ({
  label: 'floor',
  points: [{ x: x0, y: 0, z: z0 }, { x: x1, y: 0, z: z0 }, { x: x1, y: 0, z: z1 }, { x: x0, y: 0, z: z1 }],
});

function imported(planes: ScanPlane[]) {
  const store = new PlanStore(createEmptyPlan());
  const r = wallsFromScan(planes, toPlan, 8);
  store.edit('import', (d) => void replaceExistingWalls(d, r.walls, 96));
  return store;
}

describe('where a wall thickness came from', () => {
  it('two faces seen (one room each side): measured', () => {
    const store = imported([wall(0, 0, 4, 0), floor(0, 0, 4, 3), wall(4, -0.15, 0, -0.15), floor(0, -3, 4, -0.15)]);
    const w = store.plan.walls[0]!;
    expect(w.thicknessFrom).toBe('faces');
    expect(w.thickness).toBeCloseTo(6, 0);
  });
  it('one face seen: assumed, and the seen face is recorded', () => {
    const store = imported([wall(0, 0, 4, 0), floor(0, 0, 4, 3)]);
    const w = store.plan.walls[0]!;
    expect(w.thicknessFrom).toBe('default');
    expect(w.knownFace).not.toBeNull();
    // The seen face is the room side (+z, plan +y): that side of the wall's footprint is at y = 0.
    const fp = computeFootprints(store.plan).get(w.id)!;
    const face = w.knownFace === 1 ? [fp.leftA, fp.leftB] : [fp.rightA, fp.rightB];
    for (const p of face) expect(p.y).toBeCloseTo(0, 6);
  });
});

describe('setting thickness exactly', () => {
  it('keeps the seen face still and grows away from it', () => {
    const store = imported([wall(0, 0, 4, 0), floor(0, 0, 4, 3)]);
    const id = store.plan.walls[0]!.id;
    store.edit('thickness', (d) => setWallThickness(d, id, 11.5));
    const w = store.plan.walls[0]!;
    expect(w.thickness).toBe(11.5);
    expect(w.thicknessFrom).toBe('manual');
    const fp = computeFootprints(store.plan).get(id)!;
    const face = w.knownFace === 1 ? [fp.leftA, fp.leftB] : [fp.rightA, fp.rightB];
    for (const p of face) expect(p.y).toBeCloseTo(0, 6);
    const { a } = wallEnds(store.plan, w);
    expect(a.y).toBeCloseTo(-11.5 / 2, 6);
  });
  it('a wall with no known face grows evenly', () => {
    const store = imported([wall(0, 0, 4, 0), floor(0, 0, 4, 3), wall(4, -0.15, 0, -0.15), floor(0, -3, 4, -0.15)]);
    const before = wallEnds(store.plan, store.plan.walls[0]!).a.y;
    store.edit('thickness', (d) => setWallThickness(d, store.plan.walls[0]!.id, 10));
    expect(wallEnds(store.plan, store.plan.walls[0]!).a.y).toBeCloseTo(before, 6);
  });
  it('a re-import keeps a thickness you set', () => {
    const planes = [wall(0, 0, 4, 0), floor(0, 0, 4, 3)];
    const store = imported(planes);
    const id = store.plan.walls[0]!.id;
    store.edit('thickness', (d) => setWallThickness(d, id, 11.5));
    // Same face again (the centre line now sits further back, within the match distance).
    store.edit('again', (d) => void replaceExistingWalls(d, wallsFromScan(planes, toPlan, 8).walls, 96));
    const w = store.plan.walls.find((x) => x.id === id)!;
    expect(w.thickness).toBe(11.5);
    // And the seen face is still where the scan saw it.
    const fp = computeFootprints(store.plan).get(id)!;
    for (const p of w.knownFace === 1 ? [fp.leftA, fp.leftB] : [fp.rightA, fp.rightB]) expect(p.y).toBeCloseTo(0, 6);
  });
});
