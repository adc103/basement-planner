import { resizeReadout } from '../src/core/handles.js';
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
  p.aim({ x: 16, y: 0 }); // a little over the edge closes up to it
  expect([p.pose.x, p.warning]).toEqual([17, '']);
  p.aim({ x: 12, y: 0 });
  expect(p.warning).toBe('Overlaps object');
  plan.fixtures[0].z = 24;
  const below = new FloorPlacement(plan, preset());
  below.aim({ x: 0, y: 0 });
  expect(below.warning).toBe('');
});

it('turns a long piece without losing contact and keeps the chosen heading off the wall', () => {
  const plan = createEmptyPlan();
  addWallBetween(plan, { x: 0, y: 0 }, { x: 160, y: 0 }, { height: 96, thickness: 4 });
  const p = new FloorPlacement(plan, { ...preset(), dimensions: { width: 72, depth: 24, height: 30 } });
  const aim = { x: 80, y: 14 };
  p.aim(aim);
  for (let step = 1; step <= 6; step++) {
    p.aim(aim, 1);
    const a = step * Math.PI / 12;
    expect(p.snapped).toBe(true);
    expect(p.pose.y).toBeCloseTo(2 + 36 * Math.sin(a) + 12 * Math.cos(a));
    expect(p.guide.y).toBeCloseTo(2);
    expect(p.guide.width).toBeCloseTo(72 * Math.cos(a) + 24 * Math.sin(a));
    expect(p.warning).toBe('');
  }
  p.aim({ x: 80, y: 70 });
  expect(p.snapped).toBe(false);
  expect(p.pose.yaw).toBeCloseTo(Math.PI / 2);
  expect(p.heading).toBe('90°');
  p.aim({ x: 80, y: -38 });
  expect(p.pose.y).toBeCloseTo(-38);
  expect(p.guide.y).toBeCloseTo(-2);
  expect(p.pose.yaw).toBeCloseTo(Math.PI / 2);
  expect(plan.fixtures).toHaveLength(0);
});

it('labels only dimensions affected by a resize handle', () => {
  const v = { x: 0, y: 0, z: 0, width: 24, depth: 36, height: 48, yaw: 0 };
  expect(resizeReadout(v, { sx: 1, sy: 0, top: false })).toBe(`Width 2' 0"`);
  expect(resizeReadout(v, { sx: 0, sy: -1, top: false })).toBe(`Depth 3' 0"`);
  expect(resizeReadout(v, { sx: 0, sy: 0, top: true })).toBe(`Height 4' 0"`);
  expect(resizeReadout(v, { sx: -1, sy: 1, top: false })).toBe(`W 2' 0" · D 3' 0"`);
});
