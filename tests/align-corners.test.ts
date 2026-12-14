import { describe, expect, it } from 'vitest';
import { CORNER_SNAP_M, MAX_SPAN_ERROR_IN, snapToCorner, solveTwoPoint } from '../src/core/alignment';

describe('aligning to real corners', () => {
  const corners = [{ x: 1, z: 1 }, { x: 4, z: 1 }];
  it('snaps a pick to the nearest real corner within reach', () => {
    expect(snapToCorner({ x: 1.1, z: 0.95 }, corners)).toEqual({ x: 1, z: 1, snapped: true });
    expect(snapToCorner({ x: 3.9, z: 1.05 }, corners)).toEqual({ x: 4, z: 1, snapped: true });
  });
  it('keeps the pick where it is when no corner is close', () => {
    expect(snapToCorner({ x: 2.5, z: 1 }, corners)).toEqual({ x: 2.5, z: 1, snapped: false });
    expect(snapToCorner({ x: 1 + CORNER_SNAP_M + 0.01, z: 1 }, corners).snapped).toBe(false);
    expect(snapToCorner({ x: 1, z: 1 }, []).snapped).toBe(false);
  });
  it('a pair that disagrees with the recorded spacing by more than the limit is detectable', () => {
    const r1 = { x: 0, y: 0 }, r2 = { x: 120, y: 0 };
    const close = solveTwoPoint(r1, r2, { x: 0, z: 0 }, { x: 120 * 0.0254 + 0.05, z: 0 })!;
    expect(Math.abs(close.spanError)).toBeLessThan(MAX_SPAN_ERROR_IN);
    const wrong = solveTwoPoint(r1, r2, { x: 0, z: 0 }, { x: 150 * 0.0254, z: 0 })!;
    expect(Math.abs(wrong.spanError)).toBeGreaterThan(MAX_SPAN_ERROR_IN);
  });
});
