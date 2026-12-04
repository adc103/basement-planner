import { describe, expect, it } from 'vitest';
import { withoutBoundary } from '../src/app/no-boundary';

describe('withoutBoundary', () => {
  it('drops bounded-floor (required or optional) and keeps everything else', () => {
    const init = withoutBoundary({
      requiredFeatures: ['hit-test', 'bounded-floor'],
      optionalFeatures: ['local-floor', 'bounded-floor', 'layers', 'hand-tracking'],
      depthSensing: { usagePreference: ['gpu-optimized'] },
    })!;
    expect(init.requiredFeatures).toEqual(['hit-test']);
    expect(init.optionalFeatures).toEqual(['local-floor', 'layers', 'hand-tracking']);
    expect(init.depthSensing).toEqual({ usagePreference: ['gpu-optimized'] });
  });
});
