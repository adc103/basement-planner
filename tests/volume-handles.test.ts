import { describe, expect, it } from 'vitest';
import { angleAround, handlesFor, resizeVolume, ROTATE_HANDLE_OFFSET_IN, rotatedYaw, volumeRotatePoint } from '../src/core/handles';
import { boxFixture, createEmptyPlan, FixtureSchema } from '../src/core/plan';

const box = () => {
  const plan = createEmptyPlan();
  plan.fixtures.push(boxFixture({ id: 'b', kind: 'new', label: 'Table', category: 'table', source: 'manual', locked: false },
    [{ x: -30, y: -15 }, { x: 30, y: -15 }, { x: 30, y: 15 }, { x: -30, y: 15 }], 0, 30));
  return plan;
};

describe('box handles that work by hand', () => {
  it('a box has four sides, four corners, a top and a turn handle', () => {
    const hs = handlesFor(box(), 'fixture', 'b');
    const resize = hs.filter((h) => h.kind === 'volume-resize');
    expect(resize).toHaveLength(9);
    expect(resize.filter((h) => h.kind === 'volume-resize' && h.sx !== 0 && h.sy !== 0)).toHaveLength(4);
    expect(hs.filter((h) => h.kind === 'volume-rotate')).toHaveLength(1);
  });
  it('a corner resizes both ways and keeps the opposite corner where it was', () => {
    const v = { x: 0, y: 0, z: 0, yaw: 0, width: 60, depth: 30, height: 30 };
    const next = resizeVolume(v, { sx: 1, sy: 1, top: false }, 10, 6, 0, false);
    expect([next.width, next.depth]).toEqual([70, 36]);
    expect(next.x - next.width / 2).toBeCloseTo(-30);
    expect(next.y - next.depth / 2).toBeCloseTo(-15);
  });
  it('the turn handle stands past the +depth side, level with the top, and turns with the box', () => {
    const v = { x: 0, y: 0, z: 0, yaw: 0, width: 60, depth: 30, height: 30 };
    const p = volumeRotatePoint(v);
    expect([p.x + 0, p.y, p.z]).toEqual([0, 15 + ROTATE_HANDLE_OFFSET_IN, 30]);
    const turned = volumeRotatePoint({ ...v, yaw: Math.PI / 2 });
    expect(turned.x).toBeCloseTo(-(15 + ROTATE_HANDLE_OFFSET_IN));
    expect(turned.y).toBeCloseTo(0);
  });
  it('moving the handle around the center turns the box the same amount, the short way', () => {
    const c = { x: 0, y: 0 };
    const start = angleAround(c, { x: 0, y: 25 });
    expect(rotatedYaw(0, start, angleAround(c, { x: -25, y: 0 }))).toBeCloseTo(Math.PI / 2);
    // Across +-180 degrees: a small turn, not nearly a full one.
    expect(rotatedYaw(1, Math.PI - 0.1, -Math.PI + 0.1)).toBeCloseTo(1.2);
  });
});

describe('select, then move by the orb', () => {
  it('every movable object has one move orb at its center, and a locked one has none', () => {
    const plan = box();
    expect(handlesFor(plan, 'fixture', 'b').filter((h) => h.kind === 'object-move')).toEqual([
      { kind: 'object-move', target: 'fixture', id: 'b', x: 0, y: 0, z: 15 },
    ]);
    plan.fixtures.push(FixtureSchema.parse({ id: 'pin', kind: 'new', shape: 'point', category: 'outlet', x: 5, y: 6, z: 12, width: 4, depth: 4, height: 4, attachment: { kind: 'floor' } }));
    expect(handlesFor(plan, 'fixture', 'pin')).toEqual([{ kind: 'object-move', target: 'pin', id: 'pin', x: 5, y: 6, z: 12 }]);
    plan.fixtures[1]!.locked = true;
    expect(handlesFor(plan, 'fixture', 'pin')).toEqual([]);
  });
});
