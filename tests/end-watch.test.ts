import { describe, expect, it } from 'vitest';
import { EndWatch } from '../src/lab/end-watch';
import type { P2 } from '../src/lab/line-room';

const ends: [P2, P2] = [[2, -2], [-2, -2]], to = (p: P2, off = 0): P2 => { const a = Math.atan2(p[1], p[0]) + (off * Math.PI) / 180; return [Math.cos(a), Math.sin(a)]; };
const run = (w: EndWatch, forward: P2, s: number, e = ends, c: [boolean, boolean] = [true, true]) => { let n = 0; for (let t = 0; t < s; t += 1 / 72) if (w.look([0, 0], forward, e, c, 1 / 72)) n++; return n; };

describe('looking to the ends of a wall', () => {
  it('does not finish ends that are only seen from the middle', () => {
    const w = new EndWatch();
    run(w, [0, -1], 10);
    expect(w.held).toEqual([0, 0]);
  });
  it('finishes each end after it is held for a moment, head up to 15 degrees short of it', () => {
    const w = new EndWatch();
    run(w, to(ends[0], -15), 0.2);
    expect(w.done(0)).toBe(false);
    expect(run(w, to(ends[0], -15), 0.4)).toBe(1);
    expect(w.done(0)).toBe(true); expect(w.both).toBe(false);
    run(w, [0, -1], 1);
    run(w, to(ends[1]), 0.6);
    expect(w.both).toBe(true);
  });
  it('starts over when the look passes by, and needs a corner there', () => {
    const w = new EndWatch();
    run(w, to(ends[0]), 0.2); run(w, [0, -1], 0.1);
    expect(w.held[0]).toBe(0);
    run(w, to(ends[0]), 2, ends, [false, true]);
    expect(w.done(0)).toBe(false);
  });
  it('asks again when a finished end turns out to be further on', () => {
    const w = new EndWatch();
    run(w, to(ends[0]), 1);
    run(w, [0, -1], 0.1, [[2.5, -2], [-2, -2]]);
    expect(w.done(0)).toBe(false);
  });
});

it('cannot complete on stale depth or retain a corner that disappeared', () => {
  const w = new EndWatch();
  run(w, to(ends[0]), 0.2);
  w.look([0, 0], to(ends[0]), ends, [true, true], 0.2, false);
  expect(w.held[0]).toBe(0);
  run(w, to(ends[0]), 0.5);
  expect(w.done(0)).toBe(true);
  run(w, to(ends[1]), 0.5, ends, [false, true]);
  expect(w.both).toBe(false);
});
