import { describe, expect, it } from 'vitest';
import { insideOutline, snapFacePoint } from '../src/core/wallFace';

const wall = { length: 120, height: 96 };

describe('snapFacePoint', () => {
  it('snaps to the floor, the top and the ends of the wall', () => {
    expect(snapFacePoint({ u: 1.5, v: 1.2 }, wall, [], 2).p).toEqual({ u: 0, v: 0 });
    expect(snapFacePoint({ u: 118.7, v: 95 }, wall, [], 2).p).toEqual({ u: 120, v: 96 });
  });
  it('lines up with earlier corners, level and plumb, and says so', () => {
    const r = snapFacePoint({ u: 41.2, v: 79 }, wall, [{ u: 40, v: 30 }, { u: 70, v: 80 }], 2);
    expect(r.p).toEqual({ u: 40, v: 80 });
    expect(r.guides).toEqual([{ axis: 'u', at: 40 }, { axis: 'v', at: 80 }]);
  });
  it('rounds to whole inches away from anything, and stays on the wall', () => {
    expect(snapFacePoint({ u: 55.4, v: 50.6 }, wall, [], 2)).toEqual({ p: { u: 55, v: 51 }, guides: [] });
    expect(snapFacePoint({ u: -20, v: 140 }, wall, [], 2).p).toEqual({ u: 0, v: 96 });
  });
});

describe('insideOutline', () => {
  const tri = [{ u: 0, v: 0 }, { u: 40, v: 0 }, { u: 20, v: 40 }];
  it('tells inside from outside a triangle', () => {
    expect(insideOutline({ u: 20, v: 10 }, tri)).toBe(true);
    expect(insideOutline({ u: 5, v: 30 }, tri)).toBe(false);
  });
});
