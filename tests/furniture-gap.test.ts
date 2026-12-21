import { expect, it } from 'vitest';
import { nearestWallGap } from '../src/core/surfaceSnap.js';

const face = { wallId: 'a', side: 1 as const, a: { x: -60, y: 0 }, d: { x: 1, y: 0 },
  n: { x: 0, y: 1 }, len: 120, height: 96 };
const box = { x: 0, y: 30, z: 0, width: 40, depth: 20, yaw: 0 };

it('measures from the rotated footprint, including fractional inches', () => {
  expect(nearestWallGap([face], box)).toBe(20);
  expect(nearestWallGap([face], { ...box, yaw: Math.PI / 2 })).toBeCloseTo(10);
  expect(nearestWallGap([face], { ...box, yaw: Math.PI / 4 })).toBeCloseTo(30 - 30 / Math.sqrt(2));
  expect(nearestWallGap([face], { ...box, y: 10.25 })).toBeCloseTo(0.25);
});

it('uses finite endpoints and never measures through a crossing or above a low wall', () => {
  expect(nearestWallGap([face], { ...box, x: 83, y: 14 })).toBeCloseTo(5);
  expect(nearestWallGap([face], { ...box, y: 0 })).toBe(0);
  expect(nearestWallGap([face], { ...box, z: 96 })).toBe(Infinity);
  expect(nearestWallGap([], box)).toBe(Infinity);
});
