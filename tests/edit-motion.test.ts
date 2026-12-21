import { expect, it } from 'vitest';
import { PanelReveal, hoverScale, revealScale, SnapMotion } from '../src/core/edit-motion';

it('reveals handles promptly and reaches exact size without overshoot', () => {
  expect(revealScale(0)).toBeGreaterThan(0.5);
  expect(revealScale(0.07)).toBeGreaterThan(0.9);
  expect(revealScale(0.14)).toBe(1);
  expect(revealScale(8)).toBe(1);
  for (const hz of [72,90,120]) {
    let size = 1;
    for (let i=0;i<hz/3;i++) size = hoverScale(size,1.35,1/hz);
    expect(size).toBe(1.35);
    for (let i=0;i<hz/3;i++) size = hoverScale(size,1,1/hz);
    expect(size).toBe(1);
  }
});

it('gathers once per snap and suppresses rapid reacquisition', () => {
  const m = new SnapMotion();
  expect(m.step(null,0)).toBe(1);
  const start = m.step('a',1/90);
  expect(start).toBeGreaterThan(1);
  expect(m.step('a',0.05)).toBeLessThan(start);
  expect(m.step('a',0.1)).toBe(1);
  expect(m.step('b',0.01)).toBe(1);
  expect(m.step('b',0.5)).toBe(1);
  expect(m.step('c',0.01)).toBe(start);
  m.reset();
  expect(m.step(null,0)).toBe(1);
});

it('settles the dock, panels and inspector line on the same clock', () => {
  for (const hz of [72, 90, 120]) {
    const reveal = new PanelReveal();
    expect(reveal.finished).toBe(true);
    reveal.start();
    let previous = 0;
    for (let frame = 1; frame <= Math.ceil(.16 * hz); frame++) {
      const progress = reveal.step(1 / hz, false);
      expect(progress).toBeGreaterThanOrEqual(previous);
      expect(progress).toBeLessThanOrEqual(1);
      if (frame >= .08 * hz) expect(progress).toBeGreaterThan(.85);
      previous = progress;
    }
    expect(previous).toBe(1);
    expect(reveal.finished).toBe(true);
  }
});

it('responds immediately to grip and reduced motion without replaying on release', () => {
  const reveal = new PanelReveal();
  reveal.start();
  expect(reveal.step(.01, false)).toBeLessThan(1);
  expect(reveal.step(.01, true)).toBe(1);
  expect(reveal.step(.01, false)).toBe(1);
  for (const dt of [0, -1, .5]) {
    reveal.start();
    expect(reveal.step(dt, false)).toBe(1);
  }
});
