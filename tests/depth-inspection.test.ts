import { expect, it } from 'vitest';
import { Scene } from '@iwsdk/core';
import { DepthDots } from '../src/lab/depth-dots.js';
import { difference, Inspection, unproject, wallGap } from '../src/lab/depth-inspection.js';
import type { DepthView } from '../src/lab/depth-decode.js';

function frame(x=0): DepthView {
  return { width:3, height:1, depth:new Float32Array([0,2,3]),
    projection:[1,0,0,0, 0,1,0,0, 0,0,-1,-1, 0,0,-.2,0],
    pose:[1,0,0,0, 0,1,0,0, 0,0,1,0, x,0,0,1] };
}

it('uses pixel centers, asymmetric projection and room pose, skipping missing depth', () => {
  const v = {width:2,height:2, depth:new Float32Array([2,0,NaN,Infinity]),
    projection:[1,0,0,0, 0,1,0,0, .25,-.25,-1,-1, 0,0,-.2,0],
    pose:[0,0,-1,0, 0,1,0,0, 1,0,0,0, 3,1,4,1]};
  const xyz = new Float32Array(12);
  expect(unproject(v,xyz)).toBe(1);
  expect([...xyz.slice(0,3)]).toEqual([1,1.5,4.5]);
  expect(difference(v,1,1.5,4.5)).toBe(0);
});

it('matches a translated camera against the correct saved ray', () => {
  const ref=frame(), live=frame(-4/3), xyz=new Float32Array(9);
  live.depth[2]=2;
  expect(unproject(live,xyz)).toBe(2);
  expect(difference(ref,xyz[3],xyz[4],xyz[5])).toBe(0);
  expect(difference(ref,0,0,-2.08)).toBeCloseTo(.08);
  expect(difference(ref,-1.4,0,-2)).toBeNaN();
  expect(difference(ref,3,0,-2)).toBeNaN();
  expect(difference(ref,0,0,2)).toBeNaN();
});

it('limits fit colors to the measured span and nearby returns', () => {
  const gap = (x:number,z:number) => wallGap({a:[0,0],b:[2,0],n:[0,1]},x,z);
  expect(gap(1,-.04)).toBe(.04);
  expect(gap(2.01,0)).toBeNaN();
  expect(gap(1,.4)).toBeNaN();
});

it('keeps the frozen cloud stationary, hides stale live depth and releases both clouds', () => {
  const scene = new Scene(), dots = new DepthDots(scene,3), state = new Inspection('raw');
  expect(state.advance(null)).toBe(false);
  state.advance(frame());
  dots.refresh(state,frame(),null);
  dots.show(state,true,true);
  expect(dots.live.mesh.visible).toBe(false);
  expect(dots.saved.mesh.visible).toBe(true);
  state.advance(frame(1));
  dots.refresh(state,frame(1),null);
  dots.show(state,true,true);
  expect(dots.live.mesh.visible).toBe(true);
  expect(dots.live.xyz[0]).toBe(1);
  expect(dots.saved.xyz[0]).toBe(0);
  dots.show(state,true,false);
  expect(dots.live.mesh.visible).toBe(false);
  dots.show(state,false,true);
  expect(dots.saved.mesh.visible).toBe(false);
  state.advance(null);
  expect(state.reference).toBeNull();
  expect(state.action).toBe('Freeze');
  dots.dispose();
  expect(scene.children).toHaveLength(0);
});
