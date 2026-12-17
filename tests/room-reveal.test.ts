import { expect, it } from 'vitest';
import { RoomReveal, MAX_EDGES, REVEAL_SECONDS } from '../src/core/room-reveal';
import type { ScanWall } from '../src/core/roomScan';
import { INCH_M } from '../src/core/units';
import { shadowOpacity, shadowSpan, SHADOW_LIMIT } from '../src/core/shadow-profile';

const wall: ScanWall = {
  a:{x:0,y:0}, b:{x:168,y:0}, thickness:6, seenSide:{x:84,y:-5},
  openings:[{type:'door',offset:60,width:32,height:80,sill:0},
            {type:'window',offset:115,width:36,height:36,sill:36}],
};

it('rises up the measured face and leaves doors and windows clear', () => {
  const wire = new RoomReveal();
  expect(wire.build([wall],96)).toBe(true);
  expect(wire.frame(0)).toBe(0);
  const p = wire.positions, colors = wire.colors;
  const first = wire.frame(0.15);
  expect(first).toBeGreaterThan(0);
  for (let k=1;k<first*12;k+=3) expect(p[k]/INCH_M).toBeLessThan(17);
  const full = wire.frame(0.89);
  expect(full).toBeGreaterThan(first);
  for (let i=0;i<full;i++) {
    for (let j=0;j<4;j++) {
      const k=i*12+j*3, x=p[k]/INCH_M, y=p[k+1]/INCH_M;
      expect(p[k+2]/INCH_M).toBeCloseTo(-3.4);
      expect(x>44.2 && x<75.8 && y<79.8).toBe(false);
      expect(x>97.2 && x<132.8 && y>36.2 && y<71.8).toBe(false);
    }
  }
  expect(wire.frame(1.22)).toBeLessThan(full);
  expect(wire.positions).toBe(p);
  expect(wire.colors).toBe(colors);
  expect(wire.frame(REVEAL_SECONDS)).toBe(0);
});

it('uses both measured faces on shared walls and never leaves a partial room', () => {
  const wire = new RoomReveal();
  const shared = {...wall,bothFaces:true,seenSide:undefined};
  expect(wire.build([shared],96)).toBe(true);
  const n = wire.frame(0.5);
  const points = wire.positions.subarray(0,n*12);
  expect(points.some((z,i) => i%3===2 && z>0)).toBe(true);
  expect(points.some((z,i) => i%3===2 && z<0)).toBe(true);
  expect(wire.build(Array(16).fill(wall),96)).toBe(true);
  expect(wire.count).toBeLessThanOrEqual(MAX_EDGES);
  expect(wire.build(Array(64).fill(shared),96)).toBe(false);
  expect(wire.frame(0.35)).toBe(0);
  expect(wire.build([],96)).toBe(false);
});

it('widens and lightens floor shadows continuously through the old two-inch cutoff', () => {
  expect(shadowOpacity(0)).toBe(0.55);
  expect(shadowOpacity(2)).toBeGreaterThan(0.3);
  expect(shadowOpacity(1.999)).toBeCloseTo(shadowOpacity(2.001),3);
  for (let z=1; z<=SHADOW_LIMIT; z++) {
    expect(shadowOpacity(z)).toBeLessThan(shadowOpacity(z-1));
    expect(shadowSpan(1,z)).toBeGreaterThan(shadowSpan(1,z-1));
  }
  expect(shadowOpacity(SHADOW_LIMIT)).toBe(0);
  expect(shadowSpan(1,0)).toBeCloseTo(1.15);
  expect(shadowSpan(1,20)).toBeCloseTo(1.23);
});
