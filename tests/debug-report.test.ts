import { describe, expect, it } from 'vitest';
import { buildReport, clearDebugReply, debugLog, recordDebugReply } from '../src/app/debug-report';

describe('buildReport', () => {
  it('lists what was loaded, live numbers and recent errors', () => {
    debugLog.errors.push({ at: '12:00:00', text: 'SplatSystem: boom' });
    debugLog.live.fps = 71;
    const text = buildReport(
      { plan: { walls: 5, real: 3, removed: 1, openings: 2, rooms: 1, updatedAt: 'x' }, capture: 'none', xr: 'hit-test' },
      { userAgent: 'Quest', url: 'https://x/next/', version: '0.1.0 abc' },
    );
    expect(text).toContain('5 walls (3 real, 1 to remove)');
    expect(text).toContain('fps=71');
    expect(text).toContain('12:00:00 SplatSystem: boom');
    expect(text).toContain('App 0.1.0 abc');
  });
});

it('includes only the last displayed reply, redacts secrets and clears it with chat', () => {
  const report = () => buildReport(
    { plan: { walls: 0, real: 0, removed: 0, openings: 0, rooms: 0, updatedAt: 'x' }, capture: 'none', xr: '' },
    { userAgent: 'Quest', url: 'https://x/', version: 'test' },
  );
  try {
    recordDebugReply('Previous answer', 0, []);
    recordDebugReply('Height ≈ 17″\nhttps://x/?token=privateValue data:image/png;base64,YWJj', 1, ['probeSurface']);
    const text = report();
    expect(text).toContain('photos=1, measurement calls=probeSurface');
    expect(text).toContain('Height ≈ 17″');
    expect(text).not.toMatch(/Previous answer|privateValue|YWJj/);
    recordDebugReply('x'.repeat(8100), 0, []);
    expect(report()).toContain('[truncated]');
  } finally {
    clearDebugReply();
  }
  expect(report()).not.toContain('Latest AI reply');
});
