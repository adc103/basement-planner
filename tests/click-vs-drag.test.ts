import { describe, expect, it } from 'vitest';
import { DRAG_START_DEG, dragStartIn, RayHistory } from '../src/core/dragReach';

describe('click versus drag', () => {
  it('needs at least an inch up close and the same angle far away', () => {
    expect(dragStartIn(0.3)).toBe(1);
    const at4m = dragStartIn(4);
    // 1.5 degrees at 4 m is about 4.1 in: a pinch wobble there stays a click.
    expect(at4m).toBeGreaterThan(4);
    expect(at4m).toBeLessThan(4.2);
    expect(dragStartIn(8) / at4m).toBeCloseTo(2, 5);
    expect(Math.atan((dragStartIn(4) * 0.0254) / 4) * (180 / Math.PI)).toBeCloseTo(DRAG_START_DEG, 5);
  });

  it('finds the ray from before the release, and nothing older than it holds', () => {
    const h = new RayHistory(4);
    const out = { origin: { x: 0, y: 0, z: 0 }, dir: { x: 0, y: 0, z: -1 } };
    expect(h.at(100, out)).toBe(false);
    for (let i = 0; i < 6; i++) h.push(i * 10, { x: i, y: 0, z: 0 }, { x: 0, y: 0, z: -1 });
    // Holds the last four (times 20..50).
    expect(h.at(35, out)).toBe(true);
    expect(out.origin.x).toBe(3);
    expect(h.at(50, out)).toBe(true);
    expect(out.origin.x).toBe(5);
    expect(h.at(15, out)).toBe(false);
    h.clear();
    expect(h.at(1000, out)).toBe(false);
  });
});
