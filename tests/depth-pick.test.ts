import { expect, it } from 'vitest';
import { rayHitDepth, type DepthView } from '../src/lab/depth-decode';
import { fitWallAt, LineFit } from '../src/lab/line-fit';
import { GlideLine } from '../src/lab/glide';

function frame(depth: number): DepthView {
  return { width:160, height:160, depth:new Float32Array(160*160).fill(depth),
    projection:[1,0,0,0, 0,1,0,0, 0,0,-1,-1, 0,0,-.2,0],
    pose:[1,0,0,0, 0,1,0,0, 0,0,1,0, 0,1.6,0,1] };
}

it('picks measured depth even if the drawn wall is several inches away', () => {
  const guide = new GlideLine();
  guide.aim({a:[2,-2],b:[-2,-2],n:[0,1]});
  const v=frame(1.837), o=[0,1.6,0], d=[0,0,-1];
  expect(guide.hit(o,d)?.t).toBe(2);
  expect(rayHitDepth(v,o,d)).toBeCloseTo(1.837,6);
  v.depth.fill(2.143);
  expect(rayHitDepth(v,o,d)).toBeCloseTo(2.143,6);
  v.depth.fill(0);
  expect(rayHitDepth(v,o,d)).toBeNull();
});

it('returns no invented hit when a ray passes behind a foreground pixel', () => {
  const v={...frame(0),width:2,height:1,depth:new Float32Array([.5,0])};
  const o=[1,1.6,0], d=[-.5,0,-Math.sqrt(.75)];
  // The ray enters the left pixel at 2m, long after passing its .5m surface.
  expect(rayHitDepth(v,o,d)).toBeNull();
});

it('intersects the measured axial depth exactly from an offset controller', () => {
  const v=frame(2.137);
  const o=[.3,1.45,-.25], d=[.2,0,-Math.sqrt(.96)];
  const t=rayHitDepth(v,o,d)!;
  expect(o[2]+d[2]*t).toBeCloseTo(-2.137,6);
});

it('seeds a new fit from the current measured point and rejects missing data', () => {
  const v=frame(1.837), o=[0,1.6,0], d=[0,0,-1];
  const at:[number,number,number]=[0,1.6,-rayHitDepth(v,o,d)!];
  const guide=fitWallAt(v,at,o,2.4,true)!;
  expect(guide).not.toBeNull();
  const fit=new LineFit(at,guide.n,2.4,true,[],true);
  fit.add(v);
  expect(fit.line().a[1]).toBeCloseTo(at[2],5);
  expect(fit.line().b[1]).toBeCloseTo(at[2],5);
  v.depth.fill(0);
  expect(fitWallAt(v,at,o,2.4,true)).toBeNull();
});
