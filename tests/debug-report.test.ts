import { describe, expect, it } from 'vitest';
import { buildReport, debugLog } from '../src/app/debug-report';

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
