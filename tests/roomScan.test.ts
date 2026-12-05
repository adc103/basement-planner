import { describe, expect, it } from 'vitest';
import { wallsFromScan, type P3, type ScanPlane } from '../src/core/roomScan';
import { dist } from '../src/core/geom2d';

// World meters -> plan inches, identity orientation.
const toPlan = (w: P3) => ({ p: { x: w.x / 0.0254, y: w.z / 0.0254 }, y: w.y });

/** A vertical wall plane from (x0,z0) to (x1,z1), 2.4 m tall, slightly short of the corners like real scans. */
function wall(x0: number, z0: number, x1: number, z1: number): ScanPlane {
  return {
    label: 'wall',
    points: [
      { x: x0, y: 0, z: z0 },
      { x: x1, y: 0, z: z1 },
      { x: x1, y: 2.4, z: z1 },
      { x: x0, y: 2.4, z: z0 },
    ],
  };
}

describe('wallsFromScan', () => {
  // A 4 m x 3 m room, each wall face trimmed 5 cm at both ends.
  const planes: ScanPlane[] = [
    wall(0.05, 0, 3.95, 0),
    wall(4, 0.05, 4, 2.95),
    wall(3.95, 3, 0.05, 3),
    wall(0, 2.95, 0, 0.05),
    { label: 'floor', points: [{ x: 0, y: 0.01, z: 0 }, { x: 4, y: 0.01, z: 0 }, { x: 4, y: 0.01, z: 3 }] },
    { label: 'ceiling', points: [{ x: 0, y: 2.4, z: 0 }, { x: 4, y: 2.4, z: 0 }, { x: 4, y: 2.4, z: 3 }] },
    { label: 'table', points: [{ x: 1, y: 0.7, z: 1 }] },
  ];
  const r = wallsFromScan(planes, toPlan, 8);

  it('finds four walls and the floor/ceiling heights', () => {
    expect(r.walls).toHaveLength(4);
    expect(r.floorY).toBeCloseTo(0.01);
    expect(r.ceilingY).toBeCloseTo(2.4);
  });

  it('moves centerlines outward by half the foundation thickness and closes the corners', () => {
    const inch = 1 / 0.0254;
    const corner = { x: -4, y: -4 }; // outward of (0,0) by 4" each way
    const ends = r.walls.flatMap((w) => [w.a, w.b]);
    expect(ends.filter((e) => dist(e, corner) < 1e-6)).toHaveLength(2);
    const far = { x: 4 * inch + 4, y: 3 * inch + 4 };
    expect(ends.filter((e) => dist(e, far) < 1e-6)).toHaveLength(2);
  });

  it('returns nothing when there are no walls', () => {
    expect(wallsFromScan([], toPlan, 8).walls).toHaveLength(0);
  });

  it('turns two rooms sharing a wall into one wall with its real thickness and door', () => {
    // Room A: x 0..3 m, room B: x 3.13..6 m (a 13 cm = ~5" wall between), both 0..3 m deep.
    const floor = (x0: number, x1: number): ScanPlane => ({ label: 'floor', points: [{ x: x0, y: 0, z: 0 }, { x: x1, y: 0, z: 0 }, { x: x1, y: 0, z: 3 }, { x: x0, y: 0, z: 3 }] });
    const two: ScanPlane[] = [
      wall(0, 0, 3, 0), wall(3, 0, 3, 3), wall(3, 3, 0, 3), wall(0, 3, 0, 0), floor(0, 3),
      wall(3.13, 0, 6, 0), wall(6, 0, 6, 3), wall(6, 3, 3.13, 3), wall(3.13, 3, 3.13, 0), floor(3.13, 6),
      // An 82 cm wide, 2.03 m tall door frame in the shared wall, seen from room A.
      { label: 'door frame', points: [{ x: 3, y: 0, z: 1.0 }, { x: 3, y: 0, z: 1.82 }, { x: 3, y: 2.03, z: 1.82 }, { x: 3, y: 2.03, z: 1.0 }] },
    ];
    const res = wallsFromScan(two, toPlan, 8);
    const inch = 1 / 0.0254;
    const shared = res.walls.filter((w) => Math.abs(w.a.x - w.b.x) < 1 && w.a.x > 2.9 * inch && w.a.x < 3.2 * inch);
    expect(shared).toHaveLength(1);
    expect(shared[0].thickness).toBeCloseTo(0.13 * inch, 0);
    expect(shared[0].a.x).toBeCloseTo(3.065 * inch, 0);
    expect(shared[0].openings).toHaveLength(1);
    const door = shared[0].openings![0];
    expect(door.type).toBe('door');
    expect(door.width).toBeCloseTo(0.82 * inch, 0);
    expect(door.height).toBeCloseTo(2.03 * inch, 0);
    // The outside walls are still single faces pushed out by half the foundation.
    expect(res.walls).toHaveLength(7);
  });
});

describe('T-junctions from Space Setup', () => {
  const inch = 1 / 0.0254;
  // Two rooms side by side (0..3 m and 3..6 m by 3 m deep). The partition
  // between them is traced from both rooms (faces 10 cm apart) and stops
  // 25 cm short of the long walls at both ends, as Space Setup often does;
  // the long walls run the whole 6 m, so the partition's ends are nowhere
  // near any wall's end.
  const planes: ScanPlane[] = [
    wall(0, 0, 6, 0),
    wall(6, 3, 0, 3),
    wall(0, 3, 0, 0),
    wall(6, 0, 6, 3),
    wall(2.95, 0.25, 2.95, 2.75),
    wall(3.05, 2.75, 3.05, 0.25),
    // Each room's floor reaches its own face of the partition.
    { label: 'floor', points: [{ x: 0, y: 0, z: 0 }, { x: 2.95, y: 0, z: 0 }, { x: 2.95, y: 0, z: 3 }, { x: 0, y: 0, z: 3 }] },
    { label: 'floor', points: [{ x: 3.05, y: 0, z: 0 }, { x: 6, y: 0, z: 0 }, { x: 6, y: 0, z: 3 }, { x: 3.05, y: 0, z: 3 }] },
  ];
  const r = wallsFromScan(planes, toPlan, 8);
  const partition = r.walls.find((w) => Math.abs(w.a.x - w.b.x) < 1e-6 && Math.abs(w.a.x - 3 * inch) < 1)!;

  it('the partition reaches the centre line of both long walls', () => {
    expect(partition).toBeDefined();
    expect(partition.thickness).toBe(4); // 10 cm, to the quarter inch
    const ys = [partition.a.y, partition.b.y].sort((p, q) => p - q);
    expect(ys[0]).toBeCloseTo(-4, 6); // south wall centre line, 4 in outside its face
    expect(ys[1]).toBeCloseTo(3 * inch + 4, 6);
  });

  it('the long walls are split there, so all three share the joint', () => {
    expect(r.walls).toHaveLength(7);
    for (const end of [partition.a, partition.b]) {
      const sharing = r.walls.flatMap((w) => [w.a, w.b]).filter((e) => dist(e, end) < 1e-6);
      expect(sharing).toHaveLength(3);
    }
  });

  it('a wall that runs a little past the through-wall is trimmed back to it too', () => {
    const over = wallsFromScan(
      [wall(0, 0, 6, 0), wall(3, 1.5, 3, -0.15), { label: 'floor', points: [{ x: 0, y: 0, z: 0 }, { x: 6, y: 0, z: 0 }, { x: 6, y: 0, z: 3 }] }],
      toPlan,
      8,
    );
    const branch = over.walls.find((w) => Math.abs(w.a.x - w.b.x) < 1e-6)!;
    expect(Math.min(branch.a.y, branch.b.y)).toBeCloseTo(-4, 6);
    expect(over.walls).toHaveLength(3);
  });
});

describe('a Space Setup T-junction in the plan', () => {
  it('shares one node, and the branch ends flush on the through-wall face', async () => {
    const { createEmptyPlan } = await import('../src/core/plan');
    const { PlanStore } = await import('../src/core/store');
    const { replaceExistingWalls } = await import('../src/core/ops');
    const { computeFootprints, footprintPoly } = await import('../src/core/wallGeometry');
    const r = wallsFromScan(
      [
        wall(0, 0, 6, 0),
        wall(3, 1.5, 3, 0.25),
        wall(3.1, 0.25, 3.1, 1.5),
        { label: 'floor', points: [{ x: 0, y: 0, z: 0 }, { x: 3, y: 0, z: 0 }, { x: 3, y: 0, z: 2 }, { x: 0, y: 0, z: 2 }] },
        { label: 'floor', points: [{ x: 3.1, y: 0, z: 0 }, { x: 6, y: 0, z: 0 }, { x: 6, y: 0, z: 2 }, { x: 3.1, y: 0, z: 2 }] },
      ],
      toPlan,
      8,
    );
    const store = new PlanStore(createEmptyPlan());
    store.edit('import', (d) => void replaceExistingWalls(d, r.walls, 96));
    const plan = store.plan;
    expect(plan.walls).toHaveLength(3);
    const degree = new Map<string, number>();
    for (const w of plan.walls) for (const n of [w.a, w.b]) degree.set(n, (degree.get(n) ?? 0) + 1);
    expect([...degree.values()].filter((k) => k === 3)).toHaveLength(1);
    // The branch (the wall running along y) stops at the through-wall's face, y = 0.
    const branch = plan.walls.find((w) => {
      const a = plan.nodes.find((n) => n.id === w.a)!;
      const b = plan.nodes.find((n) => n.id === w.b)!;
      return Math.abs(a.x - b.x) < 1e-6;
    })!;
    // Its two face corners at the joint sit on the through-wall's face (the hub
    // point that fills the joint lies inside the through-wall, out of sight).
    const fp = computeFootprints(plan).get(branch.id)!;
    const atJoint = fp.a.y < fp.b.y ? [fp.leftA, fp.rightA] : [fp.leftB, fp.rightB];
    for (const c of atJoint) expect(c.y).toBeCloseTo(0, 3);
    void footprintPoly;
  });
});
