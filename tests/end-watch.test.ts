import { expect, it } from 'vitest';
import { EndWatch } from '../src/lab/end-watch';
import type { P2 } from '../src/lab/line-room';

const ends: [P2, P2] = [[2, -2], [-2, -2]];

it('lets previously seen ends settle together without a head turn, with one snap', () => {
  const w = new EndWatch();
  for (let t = 0; t < 300; t += 100) expect(w.observe(ends, [true, true], t)).toBe(false);
  expect(w.observe(ends, [true, true], 300)).toBe(true);
  expect(w.both).toBe(true);
  expect(w.observe(ends, [true, true], 400)).toBe(false);
});

it('does not count duplicate frames, stale holds or unverified ends', () => {
  const w = new EndWatch();
  for (let i = 0; i < 10; i++) w.observe(ends, [true, false], 100);
  expect(w.held).toEqual([0.25, 0]);
  w.observe(ends, [true, false], 800);
  expect(w.held).toEqual([0.25, 0]);
});

it('revokes only a corner that moved or lost support', () => {
  const w = new EndWatch();
  for (let t = 0; t <= 300; t += 100) w.observe(ends, [true, true], t);
  w.observe([[2.1, -2], ends[1]], [true, true], 400);
  expect(w.held).toEqual([0.25, 1]);
  w.observe(ends, [false, false], 500);
  expect(w.both).toBe(false);
  expect(w.held).toEqual([0, 0]);
});
