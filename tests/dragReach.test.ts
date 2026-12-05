import { describe, expect, it } from 'vitest';
import { planeDistance, REACH_MAX_M, REACH_MIN_M, smoothFactor, softReach, stickReach } from '../src/core/dragReach';

describe('drag reach from the thumbstick', () => {
  it('push away and pull in, faster with more deflection', () => {
    expect(stickReach(3, -1, 0.5)).toBeCloseTo(4, 6);
    expect(stickReach(3, 1, 0.5)).toBeCloseTo(2, 6);
    const light = 3 - stickReach(3, 0.3, 1 / 72);
    expect(light).toBeGreaterThan(0);
    expect(light * 0.0254 ** -1).toBeLessThan(0.1); // under a tenth of an inch a frame
  });
  it('a resting stick does nothing, and reach stays in range', () => {
    expect(stickReach(3, 0.1, 1)).toBe(3);
    expect(stickReach(0.3, 1, 10)).toBe(REACH_MIN_M);
    expect(stickReach(14, -1, 10)).toBe(REACH_MAX_M);
  });
  it('smoothing follows faster when the hand moves faster', () => {
    expect(smoothFactor(1 / 72, 0)).toBeLessThan(smoothFactor(1 / 72, 2));
    expect(smoothFactor(1 / 72, 5)).toBeGreaterThan(0.8);
  });
});

describe('held distance from the ray', () => {
  it('follows the handle level near by, eases far off, and never jumps at the horizon', () => {
    expect(softReach(3, 6)).toBe(3);
    expect(softReach(6, 6)).toBe(6);
    expect(softReach(7, 6)).toBeGreaterThan(6.8);
    expect(softReach(1e6, 6)).toBeCloseTo(12, 6);
    expect(softReach(Infinity, 6)).toBe(12);
    // Tilting the ray up through level: the distance only rises, smoothly, to the limit.
    let last = 0;
    for (const dy of [-0.3, -0.1, -0.03, -0.01, -0.001, 0, 0.01, 0.3]) {
      const r = softReach(planeDistance(1.2, dy, 0.9), 6);
      expect(r).toBeGreaterThanOrEqual(last);
      last = r;
    }
    expect(last).toBe(12);
  });
});
