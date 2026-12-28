import { describe, expect, it } from 'vitest';
import { produce } from 'immer';
import { addWallBetween, nameNewRooms } from '../src/core/ops';
import { createEmptyPlan, type Plan } from '../src/core/plan';
import { faceAt, findRoomFaces, resolveRooms } from '../src/core/rooms';
import { TOAST_SLOPE, toastSlope } from '../src/ui/toast-place';

const wall = { height: 96, thickness: 4.5 };
/** Draws walls corner to corner the way the Walls tool does. */
const draw = (plan: Plan, points: [number, number][], name = true): Plan => points.slice(1).reduce((p, [x, y], i) => produce(p, (d) => {
  addWallBetween(d, { x: points[i]![0], y: points[i]![1] }, { x, y }, wall);
  if (name) nameNewRooms(d, p);
}), plan);
const box: [number, number][] = [[0, 0], [120, 0], [120, 120], [0, 120], [0, 0]];

describe('walls that close off a space', () => {
  it('make it a room, only once they meet', () => {
    expect(draw(createEmptyPlan(), box.slice(0, 4)).rooms).toHaveLength(0);
    expect(draw(createEmptyPlan(), box).rooms.map((r) => r.name)).toEqual(['Room 1']);
  });
  it('split a named room into it and one new room', () => {
    const plan = draw(draw(createEmptyPlan(), box), [[40, 0], [40, 120]]);
    expect(plan.rooms).toHaveLength(2);
    expect(new Set(resolveRooms(plan).map((r) => r.face?.key)).size).toBe(2);
  });
  it('leave a space alone that was closed and unnamed before', () => {
    const plan = draw(draw(createEmptyPlan(), box, false), [[300, 0], [400, 0]]);
    expect(plan.rooms).toHaveLength(0);
  });
  it('put the room inside a U, whose middle is outside it', () => {
    const plan = draw(createEmptyPlan(), [[0, 0], [240, 0], [240, 240], [200, 240], [200, 40], [40, 40], [40, 240], [0, 240], [0, 0]]);
    expect(plan.rooms).toHaveLength(1);
    expect(faceAt(findRoomFaces(plan), plan.rooms[0]!.seed)).toBeDefined();
  });
});

describe('where a message goes', () => {
  const panel = (bottom: number, top: number, left = -0.3, right = 0.3) => ({ left, right, bottom, top, near: 0.6 });
  it('stays put with nothing in the way', () => {
    expect(toastSlope([])).toBe(TOAST_SLOPE);
    expect(toastSlope([panel(-0.5, 0.2, 0.5, 0.9)])).toBe(TOAST_SLOPE);
  });
  it('moves under a panel it would cover, or over one that reaches too low', () => {
    expect(toastSlope([panel(-0.4, 0.2)])).toBeLessThan(-0.4);
    expect(toastSlope([panel(-0.9, 0.1)])).toBeGreaterThan(0.1);
  });
});
