import { expect, it } from 'vitest';
import { createEmptyPlan, FixtureSchema, OpeningSchema } from '../src/core/plan.js';
import { addWallBetween } from '../src/core/ops.js';
import { objectPreset } from '../src/core/fixtures.js';
import { FloorPlacement } from '../src/core/placement.js';

function preset(id = 'custom-box') {
  const p = objectPreset(id);
  if (p?.shape !== 'box') throw new Error('Missing box');
  return p;
}

it('previews a flush pose on both faces and releases beyond the snap band without editing', () => {
  const plan = createEmptyPlan();
  addWallBetween(plan, { x: 0, y: 0 }, { x: 144, y: 0 }, { height: 96, thickness: 4 });
  const before = JSON.stringify(plan);
  const p = new FloorPlacement(plan, preset());
  p.aim({ x: 48, y: 18 });
  expect(p.pose).toEqual({ x: 48, y: 14, yaw: 0 });
  expect(p.warning).toBe('');
  p.aim({ x: 48, y: 23 });
  expect(p.snapped).toBe(true);
  p.aim({ x: 48, y: 26 });
  expect(p.snapped).toBe(false);
  p.aim({ x: 48, y: -14 });
  expect(p.pose.yaw).toBeCloseTo(Math.PI);
  p.aim({ x: 48, y: 0 });
  expect(p.warning).toBe('Overlaps wall');
  expect(JSON.stringify(plan)).toBe(before);
});

it('warns about a door swing without treating the opening as solid', () => {
  const plan = createEmptyPlan();
  const wallId = addWallBetween(plan, { x: 0, y: 0 }, { x: 144, y: 0 }, { height: 96, thickness: 4 });
  plan.openings.push(OpeningSchema.parse({ id: 'o', type: 'door', width: 36, height: 80, wallId, offset: 72 }));
  const p = new FloorPlacement(plan, preset());
  p.aim({ x: 72, y: 14 });
  expect(p.warning).toBe('Blocks door swing');
  p.aim({ x: 72, y: -14 });
  expect(p.warning).toBe('');
});

it('checks oriented footprints and vertical separation, allowing edge contact', () => {
  const plan = createEmptyPlan();
  plan.fixtures.push(FixtureSchema.parse({ id: 'f', category: 'table', kind: 'new', shape: 'box',
    x: 0, y: 0, z: 0, width: 40, depth: 10, height: 20, yaw: Math.PI / 2, attachment: { kind: 'floor' } }));
  const p = new FloorPlacement(plan, preset());
  p.aim({ x: 17, y: 0 });
  expect(p.warning).toBe('');
  p.aim({ x: 16, y: 0 });
  expect(p.warning).toBe('Overlaps object');
  plan.fixtures[0].z = 24;
  const below = new FloorPlacement(plan, preset());
  below.aim({ x: 0, y: 0 });
  expect(below.warning).toBe('');
});
