import { describe, expect, it, vi } from 'vitest';
import { dropBoundaryRequests, installARResumeNudge, sessionMode, withoutBoundary, xrOffFeatures } from '../src/app/no-boundary';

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
    const off = xrOffFeatures('?xroff=layers,depth-sensing', '');
    const init = withoutBoundary(
      { requiredFeatures: ['hit-test'], optionalFeatures: ['layers', 'depth-sensing', 'anchors', 'bounded-floor'], depthSensing: { usagePreference: ['gpu-optimized'] } },
      off,
    )!;
    expect(init.optionalFeatures).toEqual(['anchors']);
    expect(init.depthSensing).toBeUndefined();
    expect(xrOffFeatures('?x=1', '').size).toBe(0);
    // Kept in the browser too (the emulator scenarios), merged with the address.
    expect([...xrOffFeatures('?xroff=layers', 'depth-sensing')].sort()).toEqual(['depth-sensing', 'layers']);
  });
});


class MockSession extends EventTarget {
  visibilityState: XRSession['visibilityState'] = 'visible';
  enabledFeatures: readonly string[] | undefined = ['unbounded'];
  requestReferenceSpace = vi.fn(async (_type: string) => ({} as XRReferenceSpace));
  end = vi.fn();
  asXRSession(): XRSession { return this as unknown as XRSession; }
  visibility(value: XRSession['visibilityState']): void {
    this.visibilityState = value;
    this.dispatchEvent(new Event('visibilitychange'));
  }
}

describe('AR resume boundary nudge', () => {
  it('requests unbounded exactly once per resumed suspension, without ending the session', () => {
    const mock = new MockSession(), session = mock.asXRSession();
    installARResumeNudge(session, 'immersive-ar');
    installARResumeNudge(session, 'immersive-ar');
    mock.visibility('visible');
    mock.visibility('hidden');
    mock.visibility('visible-blurred');
    expect(mock.requestReferenceSpace).not.toHaveBeenCalled();
    mock.visibility('visible');
    mock.visibility('visible');
    expect(mock.requestReferenceSpace).toHaveBeenCalledExactlyOnceWith('unbounded');
    mock.visibility('visible-blurred');
    mock.visibility('visible');
    expect(mock.requestReferenceSpace).toHaveBeenCalledTimes(2);
    expect(mock.end).not.toHaveBeenCalled();
    mock.dispatchEvent(new Event('end'));
    mock.visibility('hidden');
    mock.visibility('visible');
    expect(mock.requestReferenceSpace).toHaveBeenCalledTimes(2);
  });

  it('ignores VR, inline sessions and known unsupported sessions', () => {
    for (const mode of ['immersive-vr', 'inline', undefined]) {
      const mock = new MockSession();
      installARResumeNudge(mock.asXRSession(), mode);
      mock.visibility('hidden');
      mock.visibility('visible');
      expect(mock.requestReferenceSpace).not.toHaveBeenCalled();
    }
    const mock = new MockSession();
    mock.enabledFeatures = ['local-floor'];
    installARResumeNudge(mock.asXRSession(), 'immersive-ar');
    mock.visibility('hidden');
    mock.visibility('visible');
    expect(mock.requestReferenceSpace).not.toHaveBeenCalled();
  });

  it('probes older runtimes on resume and safely ignores a rejected space request', async () => {
    const mock = new MockSession();
    mock.enabledFeatures = undefined;
    mock.visibility('hidden');
    mock.requestReferenceSpace.mockRejectedValueOnce(new Error('Unsupported'));
    installARResumeNudge(mock.asXRSession(), 'immersive-ar');
    mock.visibility('visible');
    expect(mock.requestReferenceSpace).toHaveBeenCalledExactlyOnceWith('unbounded');
    await Promise.resolve();
    expect(mock.end).not.toHaveBeenCalled();
    mock.dispatchEvent(new Event('end'));
  });

  it('records modes for both session requests and browser offers', async () => {
    const ar = new MockSession(), vr = new MockSession();
    const xr = {
      requestSession: vi.fn(async () => ar.asXRSession()),
      offerSession: vi.fn(async () => vr.asXRSession()),
    };
    vi.stubGlobal('navigator', { xr });
    try {
      const request = xr.requestSession;
      dropBoundaryRequests();
      dropBoundaryRequests();
      const requestSession = xr.requestSession as unknown as (mode: string, init: object) => Promise<XRSession>;
      const offerSession = xr.offerSession as unknown as (mode: string) => Promise<XRSession>;
      const requested = await requestSession('immersive-ar', { requiredFeatures: ['bounded-floor', 'unbounded'] });
      const offered = await offerSession('immersive-vr');
      expect(requested).toBe(ar);
      expect(sessionMode(requested)).toBe('immersive-ar');
      expect(sessionMode(offered)).toBe('immersive-vr');
      expect(request).toHaveBeenCalledExactlyOnceWith('immersive-ar', { requiredFeatures: ['unbounded'], optionalFeatures: ['light-estimation'] });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
