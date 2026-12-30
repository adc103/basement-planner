import { describe, expect, it } from 'vitest';
import { GlideLine } from '../src/lab/glide';

const wall = (z: number, x0 = 1, x1 = -1) => ({ a: [x0, z] as [number, number], b: [x1, z] as [number, number], n: [0, 1] as [number, number] });

describe('the drawn line', () => {
  it('glides to a new measurement of the same wall instead of jumping', () => {
    const g = new GlideLine();
    expect(g.aim(wall(-2))).toBe(true);
    expect(g.aim(wall(-2.05, 1.5))).toBe(false);
    expect(g.a[1]).toBe(-2);
    g.step(1 / 72);
    expect(g.a[1]).toBeLessThan(-2); expect(g.a[1]).toBeGreaterThan(-2.02);
    for (let i = 0; i < 72; i++) g.step(1 / 72);
    expect(g.a[1]).toBeCloseTo(-2.05, 4); expect(g.a[0]).toBeCloseTo(1.5, 4);
  });

  it('goes straight to another wall', () => {
    const g = new GlideLine();
    g.aim(wall(-2));
    expect(g.aim({ a: [2, 1], b: [2, -1], n: [-1, 0] })).toBe(true);
    expect(g.a).toEqual([2, 1]);
    expect(g.aim(wall(-2))).toBe(true);
    expect(g.aim(wall(-2.6))).toBe(true);
  });

  it('says where a ray lands on it, and when that is past its ends', () => {
    const g = new GlideLine();
    g.aim(wall(-2));
    expect(g.hit([0, 1.5, 0], [0, 0, -1])).toMatchObject({ t: 2 });
    expect(g.hit([0, 1.5, 0], [0, 0, -1])!.past).toBeCloseTo(-1, 9);
    expect(g.hit([1.5, 1.5, 0], [0, 0, -1])!.past).toBeCloseTo(0.5, 9);
    expect(g.hit([0, 1.5, 0], [0, 0, 1])).toBeNull();
  });

  it('opens out from the spot where it was started', () => {
    const g = new GlideLine();
    g.openFrom([0.2, -2], wall(-2));
    expect(g.length).toBe(0);
    for (let i = 0; i < 72; i++) g.step(1 / 72);
    expect(g.length).toBeCloseTo(2, 3);
  });
});
