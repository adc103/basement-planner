import { describe, expect, it } from 'vitest';
import { withoutBoundary, xrOffFeatures } from '../src/app/no-boundary';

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

  it('also drops features named in ?xroff=, depth sensing with its options', () => {
    const off = xrOffFeatures('?xroff=layers,depth-sensing');
    const init = withoutBoundary(
      { requiredFeatures: ['hit-test'], optionalFeatures: ['layers', 'depth-sensing', 'anchors', 'bounded-floor'], depthSensing: { usagePreference: ['gpu-optimized'] } },
      off,
    )!;
    expect(init.optionalFeatures).toEqual(['anchors']);
    expect(init.depthSensing).toBeUndefined();
    expect(xrOffFeatures('?x=1').size).toBe(0);
  });
});
