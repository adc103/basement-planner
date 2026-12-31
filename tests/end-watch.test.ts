import { expect, it } from 'vitest';
import { EndWatch } from '../src/lab/end-watch';
import type { P2 } from '../src/lab/line-room';

const ends: [P2, P2] = [[2, -2], [-2, -2]];
const head = (angle: number) => {
  const m = new Float32Array(16);
  m[8] = -Math.sin(angle * Math.PI / 180);
  m[10] = Math.cos(angle * Math.PI / 180);
  return m;
};

it('cannot lock from stable history while looking between both ends', () => {
  const w = new EndWatch();
  for (let t = 0; t < 2000; t += 100) w.observe(ends, [true, true], t, head(5));
  expect(w.held).toEqual([0, 0]);
  expect(w.both).toBe(false);
});

it('requires a deliberate look at each end after starting, in either order', () => {
  for (const angle of [30, -30]) {
    const w = new EndWatch();
    for (let t = 0; t < 500; t += 100) w.observe(ends, [true, true], t, head(angle));
    expect(w.both).toBe(false);
    w.observe(ends, [true, true], 500, head(-angle));
    expect(w.both).toBe(false);
    w.observe(ends, [true, true], 600, head(-angle));
    expect(w.observe(ends, [true, true], 700, head(-angle))).toBe(true);
    expect(w.both).toBe(true);
    expect(w.observe(ends, [true, true], 800, head(-angle))).toBe(false);
  }
});

it('rejects duplicate frames, stale partial looks and a pass across an end', () => {
  const w = new EndWatch();
  for (let i = 0; i < 10; i++) w.observe(ends, [true, true], 100, head(45));
  w.observe(ends, [true, true], 800, head(45));
  expect(w.held[0]).toBeCloseTo(1 / 3);
  w.observe(ends, [true, true], 900, head(0));
  expect(w.held).toEqual([0, 0]);
});

it('requires current measured support and a new look if an end moves substantially', () => {
  const w = new EndWatch();
  for (let t = 0; t < 800; t += 100) w.observe(ends, [true, false], t, head(t < 400 ? 45 : -45));
  expect(w.both).toBe(false);
  for (let t = 800; t < 1200; t += 100) w.observe(ends, [true, true], t, head(0));
  expect(w.both).toBe(true);
  w.observe([[2.25, -2], ends[1]], [true, true], 1200, head(0));
  expect(w.held).toEqual([0, 1]);
  expect(w.both).toBe(false);
});

it('does not count a single direction for both ends of a narrow wall', () => {
  const w = new EndWatch(), narrow: [P2, P2] = [[0.4, -3], [-0.4, -3]];
  for (let t = 0; t < 800; t += 100) w.observe(narrow, [true, true], t, head(4));
  expect(w.held).toEqual([1, 0]);
  expect(w.both).toBe(false);
});

it('looks only at the unknown end when a locked wall establishes its neighbor', () => {
  const w = new EndWatch();
  for (let t=0;t<400;t+=100) w.observe(ends,[true,true],t,head(-45),[true,false]);
  expect(w.held).toEqual([1,1]);
  expect(w.both).toBe(true);
});

it('locks after four stable frames when both intersections are known', () => {
  const w = new EndWatch();
  for (let t=0;t<300;t+=100) w.observe(ends,[true,true],t,head(0),[true,true]);
  expect(w.held).toEqual([1,1]);
  expect(w.both).toBe(false);
  w.observe(ends,[true,true],300,head(0),[true,true]);
  expect(w.both).toBe(true);
  w.observe(ends,[true,true],400,head(0),[false,true]);
  expect(w.held).toEqual([0,1]);
  expect(w.both).toBe(false);
});
