import { addPin, addMeasure, addOpening, addWallBetween, upsertRoom } from '../core/ops.js';
import { createEmptyPlan, type Plan } from '../core/plan.js';
import { PlanStore } from '../core/store.js';

/**
 * A busy test basement for scenario tests: a 4 x 3 grid of 10 ft rooms
 * (31 walls), each named with a door, plus pins and measurements. Placed
 * 1 m ahead of the default standing spot.
 */
export function demoPlan(): Plan {
  const store = new PlanStore(createEmptyPlan());
  const cell = 120;
  const ox = -240;
  const oy = -40 - 3 * cell;
  store.edit('demo', (d) => {
    const opts = { height: 96, thickness: 4.5 };
    for (let i = 0; i <= 4; i++)
      for (let j = 0; j < 3; j++)
        addWallBetween(d, { x: ox + i * cell, y: oy + j * cell }, { x: ox + i * cell, y: oy + (j + 1) * cell }, opts);
    for (let j = 0; j <= 3; j++)
      for (let i = 0; i < 4; i++)
        addWallBetween(d, { x: ox + i * cell, y: oy + j * cell }, { x: ox + (i + 1) * cell, y: oy + j * cell }, opts);
    for (const w of [...d.walls]) {
      const a = d.nodes.find((n) => n.id === w.a)!;
      const b = d.nodes.find((n) => n.id === w.b)!;
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      for (let s = cell / 2; s < len; s += cell)
        addOpening(d, { wallId: w.id, type: 'door', offset: s, width: 32, height: 80 });
    }
    const names = ['Family room', 'Bedroom', 'Bathroom', 'Office', 'Gym', 'Laundry', 'Storage', 'Utility'];
    let k = 0;
    for (let i = 0; i < 4; i++)
      for (let j = 0; j < 3; j++) {
        upsertRoom(
          d,
          { x: ox + i * cell + cell / 2, y: oy + j * cell + cell / 2 },
          { name: names[k % names.length], finish: k % 2 ? 'carpet' : 'lvp' },
        );
        addPin(d, { category: 'outlet', x: ox + i * cell + 10, y: oy + j * cell + 3, z: 12, wallId: null });
        k++;
      }
    addMeasure(d, { x: ox, y: oy, z: 0 }, { x: ox + 4 * cell, y: oy, z: 0 });
    addMeasure(d, { x: ox, y: oy, z: 0 }, { x: ox, y: oy + 3 * cell, z: 0 });
  });
  return store.plan;
}

/**
 * Real walls traced along three sides of the synthetic capture's room (the
 * L-shaped 8 x 6 m room in test/capture-fixture.zip), placed so the room
 * spans x -4..4 m and y -8..-2 m of the plan. For capture alignment tests.
 */
export function fixtureWallsPlan(): Plan {
  const store = new PlanStore(createEmptyPlan());
  const m = 1 / 0.0254;
  const ox = -4 * m;
  const oy = -8 * m;
  const t = 8;
  const h = t / 2;
  store.edit('fixture walls', (d) => {
    const o = { height: 96, thickness: t, kind: 'existing' as const };
    addWallBetween(d, { x: ox, y: oy - h }, { x: ox + 8 * m, y: oy - h }, o);
    addWallBetween(d, { x: ox + 8 * m + h, y: oy }, { x: ox + 8 * m + h, y: oy + 4 * m }, o);
    addWallBetween(d, { x: ox - h, y: oy }, { x: ox - h, y: oy + 6 * m }, o);
  });
  return store.plan;
}
