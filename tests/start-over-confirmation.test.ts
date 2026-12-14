import { describe, expect, it } from 'vitest';
import { nextStartOverDeadline, START_OVER_CONFIRM_MS } from '../src/core/start-over-confirmation';

describe('Start over confirmation', () => {
  it('always arms the first press, including immediately after startup', () => {
    expect(nextStartOverDeadline(0, 0)).toBe(START_OVER_CONFIRM_MS);
    expect(nextStartOverDeadline(0, 100)).toBe(100 + START_OVER_CONFIRM_MS);
  });
  it('accepts a deliberate second press even on a slow device', () => {
    const deadline = nextStartOverDeadline(0, 100);
    expect(nextStartOverDeadline(deadline, 45100)).toBe(0);
  });
  it('requires a new confirmation after expiration or cancellation', () => {
    const deadline = nextStartOverDeadline(0, 100);
    expect(nextStartOverDeadline(deadline, deadline)).toBe(deadline + START_OVER_CONFIRM_MS);
    expect(nextStartOverDeadline(0, 1200)).toBe(1200 + START_OVER_CONFIRM_MS);
  });
});
