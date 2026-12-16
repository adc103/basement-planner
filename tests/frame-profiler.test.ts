import { describe, expect, it } from 'vitest';
import { FrameProfiler, formatProfile, slowestFrames } from '../src/app/frame-profiler';

/** A profiler on a clock the test moves by hand. */
function setup() {
  let t = 0;
  const p = new FrameProfiler(() => t);
  return { p, tick: (ms: number) => (t += ms), at: () => t };
}

describe('frame profiler', () => {
  it('nests sections and adds up the frame', () => {
    const { p, tick } = setup();
    for (let f = 0; f < 10; f++) {
      p.frameStart();
      tick(1); // the callback's own work
      const ecs = p.begin('ecs');
      p.time('Input', () => tick(2));
      p.time('PanelUI', () => tick(1));
      tick(0.5); // ECS overhead
      p.end(ecs);
      p.time('render', () => {
        p.time('draw: walls', () => tick(1));
        p.time('draw: walls', () => tick(1));
      });
      p.frameEnd();
      tick(4.5); // between callbacks
    }
    const s = p.summary(-Infinity, Infinity)!;
    expect(s.frames).toBe(10);
    expect(s.interval.avg).toBeCloseTo(11, 5);
    expect(s.between.avg).toBeCloseTo(4.5, 5);
    const row = (label: string) => s.rows.find((r) => r.label === label)!;
    expect(row('frame callback').avg).toBeCloseTo(6.5, 5);
    expect(row('ecs').avg).toBeCloseTo(3.5, 5);
    expect(row('Input').avg).toBeCloseTo(2, 5);
    expect(row('draw: walls').calls).toBeCloseTo(2, 5);
    expect(row('draw: walls').avg).toBeCloseTo(2, 5);
    // Children sorted by time; the parent's own time shown.
    const ecsAt = s.rows.indexOf(row('ecs'));
    expect(s.rows[ecsAt + 1]!.label).toBe('Input');
    expect(s.rows.some((r) => r.label.startsWith('(self') && Math.abs(r.avg - 0.5) < 1e-6 && r.depth === 2)).toBe(true);
    expect(formatProfile(s).join('\n')).toContain('frame interval');
  });

  it('closes sections left open and ignores work outside a frame', () => {
    const { p, tick } = setup();
    p.time('outside', () => tick(5));
    p.frameStart();
    p.begin('never closed');
    tick(3);
    p.frameEnd();
    const s = p.summary(-Infinity, Infinity)!;
    expect(s.rows.find((r) => r.label === 'outside')).toBeUndefined();
    expect(s.rows.find((r) => r.label === 'never closed')!.avg).toBeCloseTo(3, 5);
  });

  it('reports over a time window, with p95 and worst', () => {
    const { p, tick, at } = setup();
    for (let f = 0; f < 100; f++) {
      p.frameStart();
      p.time('work', () => tick(f === 50 ? 20 : 1));
      p.frameEnd();
      tick(10);
    }
    const s = p.summary(-Infinity, Infinity)!;
    const work = s.rows.find((r) => r.label === 'work')!;
    expect(work.max).toBe(20);
    expect(work.p95).toBe(1);
    // Only the last 20 frames.
    const recent = p.summary(at() - 20 * 11, Infinity)!;
    expect(recent.frames).toBe(20);
    expect(recent.rows.find((r) => r.label === 'work')!.max).toBe(1);
  });

  it('folds small sections', () => {
    const { p, tick } = setup();
    p.frameStart();
    p.time('big', () => tick(1));
    p.time('tiny a', () => tick(0.001));
    p.time('tiny b', () => tick(0.001));
    p.frameEnd();
    const labels = p.summary(-Infinity, Infinity)!.rows.map((r) => r.label);
    expect(labels).toContain('(2 smaller)');
    expect(labels).not.toContain('tiny a');
  });

  it('names what the longest frame was spent on', () => {
    const { p, tick } = setup();
    for (let f = 0; f < 6; f++) {
      p.frameStart();
      const ecs = p.begin('ecs');
      p.time('PanelUI', () => p.time('panel: Menu', () => tick(f === 3 ? 17 : 0.2)));
      tick(f === 3 ? 3 : 0.1); // the ECS's own time
      p.end(ecs);
      p.time('render', () => tick(2));
      p.frameEnd();
      tick(f === 3 ? 9 : 5); // the gap after the frame
    }
    const [worst] = slowestFrames(p, -Infinity, Infinity, 1);
    expect(worst!.callback).toBeCloseTo(22);
    expect(worst!.between).toBeCloseTo(9);
    expect(worst!.interval).toBeCloseTo(31);
    expect(worst!.sections.map((x) => x.path)).toEqual(['ecs > PanelUI > panel: Menu', 'ecs (self)', 'render']);
  });
});
