import { describe, expect, it } from 'vitest';
import { wallGroups } from '../src/capture/cut-splats';

const w = (ox: number, oz: number, dx: number, dz: number, b0 = -0.06, b1 = 0.06) => ({ ox, oz, dx, dz, b0, b1 });

describe('cuts grouped by wall', () => {
  it('two cuts in one wall go together; a cut in another wall is its own group', () => {
    expect(wallGroups([w(0, -8, 1, 0), w(3, -8, 1, 0), w(5, 0, 0, 1)])).toEqual([[0, 1], [2]]);
  });
  it('the same wall seen from its other end (direction reversed) is still one wall', () => {
    expect(wallGroups([w(0, -8, 1, 0), w(6, -8, -1, 0, -0.06, 0.06)])).toEqual([[0, 1]]);
  });
  it('a parallel wall a room away is not the same wall', () => {
    expect(wallGroups([w(0, -8, 1, 0), w(0, -5, 1, 0)])).toEqual([[0], [1]]);
  });
});

describe('the set to have ready next', () => {
  it('two cuts in one wall: the set behind both, not behind just one', async () => {
    const { nextSetToPrepare } = await import('../src/capture/cut-splats');
    const two = [w(-1, -8, 1, 0), w(2, -8, 1, 0)];
    expect(nextSetToPrepare('++', two, (c) => c === '++')).toBe('--');
    expect(nextSetToPrepare('++', two, (c) => c === '++' || c === '--')).toBeNull();
  });
  it('cuts in two walls: each wall crossed alone', async () => {
    const { nextSetToPrepare } = await import('../src/capture/cut-splats');
    const walls = [w(0, -8, 1, 0), w(5, 0, 0, 1)];
    expect(nextSetToPrepare('++', walls, (c) => c === '++')).toBe('-+');
    expect(nextSetToPrepare('++', walls, (c) => c === '++' || c === '-+')).toBe('+-');
  });
});
