import { expect, it } from 'vitest';
import { crossedHeading, EditRuler, turnDelta } from '../src/core/edit-ruler.js';
import { INCH_M } from '../src/core/units.js';

const rad = Math.PI / 180;
const v = { x: 10, y: 20, z: 6, width: 24, depth: 12, height: 30, yaw: Math.PI / 2 };

it('measures from the original center and clears on returning to it', () => {
  const r = new EditRuler();
  r.move(2, 4, 5, 8, 36);
  expect(r.points.length).toBe(18);
  expect(r.points.slice(0, 6)).toEqual([2,36,4,5,36,8].map(n => n * INCH_M));
  r.move(2, 4, 2, 4, 36);
  expect(r.points).toHaveLength(0);
});

it('measures both rotated edges meeting at a corner and only one on a side', () => {
  const r = new EditRuler();
  r.resize(v, { sx: 1, sy: -1, top: false });
  expect(r.points).toHaveLength(36);
  const inches = r.points.map(n => Math.round(n / INCH_M));
  expect(inches.slice(0, 6)).toEqual([16,36,8,16,36,32]);
  expect(inches.slice(18, 24)).toEqual([16,36,32,4,36,32]);
  r.resize(v, { sx: 1, sy: 0, top: false });
  expect(r.points).toHaveLength(18);
  r.resize(v, { sx: 0, sy: 0, top: true });
  expect(r.points.slice(0, 6)).toEqual([10,6,20,10,36,20].map(n => n * INCH_M));
});

it('uses a short arc across north and stays inside reserved capacity', () => {
  const r = new EditRuler();
  expect(turnDelta(359 * rad, rad)).toBeCloseTo(2 * rad);
  r.turn(0, 0, 36, 12, 359 * rad, rad);
  expect(r.points).toHaveLength(24);
  expect(r.points[9]).toBeCloseTo(-16 * Math.sin(rad) * INCH_M);
  for (let deg = -360; deg <= 360; deg++) {
    r.turn(0, 0, 36, 12, 0, deg * rad);
    expect(r.points.length).toBeLessThanOrEqual(EditRuler.capacity * 3);
  }
});

it('ticks on entering a heading in either direction, including fast passes', () => {
  expect(crossedHeading(7 * rad, 8 * rad)).toBe(false);
  expect(crossedHeading(14 * rad, 14.8 * rad)).toBe(true);
  expect(crossedHeading(14.8 * rad, 15.1 * rad)).toBe(false);
  expect(crossedHeading(18 * rad, 12 * rad)).toBe(true);
  expect(crossedHeading(359 * rad, rad)).toBe(true);
  expect(crossedHeading(0, -rad)).toBe(false);
});
