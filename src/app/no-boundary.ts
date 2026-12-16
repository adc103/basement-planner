/**
 * Keep Quest from asking for a room-scale or stationary boundary.
 *
 * IWSDK always offers the 'bounded-floor' reference space (a boundary you walk
 * inside) with every session, and Quest Browser answers that by asking which
 * boundary to use. This app is passthrough AR on 'local-floor' and never uses
 * a boundary, so the offer is taken out of every session request (Enter AR and
 * the browser's own Enter pill alike) before it reaches the browser.
 */
import { xrLog } from './xr-session-log.js';

const DROP = new Set(['bounded-floor']);
// XRSession does not expose its request mode on every runtime. Remember it
// from the request/offer so only immersive AR gets the resume nudge.
const sessionModes = new WeakMap<object, string>();
const nudgedSessions = new WeakSet<XRSession>();

export function sessionMode(session: XRSession): string | undefined {
  return sessionModes.get(session);
}

/** Request (but do not adopt) an unbounded reference space on AR resume.
 * In particular, do not replace the floor-levelled tracking space or end
 * the session when the user switches to the companion browser. */
export function installARResumeNudge(session: XRSession, mode: string | undefined): void {
  if (mode !== 'immersive-ar' || nudgedSessions.has(session)) return;
  nudgedSessions.add(session);
  let suspended = session.visibilityState !== 'visible';
  const onVisibility = () => {
    if (session.visibilityState !== 'visible') {
      suspended = true;
      return;
    }
    if (!suspended) return;
    suspended = false;
    // Older implementations don't expose enabledFeatures. Probe safely then.
    const features = (session as XRSession & { enabledFeatures?: readonly string[] }).enabledFeatures;
    if (features && !features.includes('unbounded')) return;
    xrLog('visible again: asking for unbounded to keep the boundary hidden');
    void session.requestReferenceSpace('unbounded').catch(() => {});
  };
  const onEnd = () => {
    session.removeEventListener('visibilitychange', onVisibility);
    session.removeEventListener('end', onEnd);
    nudgedSessions.delete(session);
  };
  session.addEventListener('visibilitychange', onVisibility);
  session.addEventListener('end', onEnd);
}

type SessionInit = { requiredFeatures?: string[]; optionalFeatures?: string[] } & Record<string, unknown>;

/**
 * Diagnostics: features named in the page's `?xroff=` parameter (comma
 * separated, e.g. `?xroff=layers,depth-sensing`, or in `localStorage['bp:xroff']`) are left out of the session
 * too, to find which one a headset problem comes from.
 */
export function xrOffFeatures(
  search = typeof location === 'undefined' ? '' : location.search,
  stored = storedXrOff(),
): Set<string> {
  const v = [new URLSearchParams(search).get('xroff') ?? '', stored].join(',');
  return new Set(v.split(',').map((f) => f.trim()).filter(Boolean));
}

/**
 * The same list kept in this browser (`localStorage['bp:xroff']`), for runs
 * that can't change the page address: the emulator scenarios turn emulated
 * depth sensing off this way, since it costs IWER most of each frame.
 */
export const XROFF_KEY = 'bp:xroff';
function storedXrOff(): string {
  try {
    return globalThis.localStorage?.getItem(XROFF_KEY) ?? '';
  } catch {
    return '';
  }
}

export function withoutBoundary(init: SessionInit | undefined, off: Set<string> = new Set()): SessionInit | undefined {
  if (!init) return init;
  const keep = (list?: string[]) => list?.filter((f) => !DROP.has(f) && !off.has(f));
  const out: SessionInit = { ...init, requiredFeatures: keep(init.requiredFeatures), optionalFeatures: keep(init.optionalFeatures) };
  if (off.has('depth-sensing')) delete out.depthSensing;
  return out;
}

/** IWSDK's session offer and manual entry use the same optional feature path.
 * Keep the existing diagnostic opt-out and never require light estimation. */
export function withOptionalLightEstimation(mode: string, init: SessionInit | undefined, off: Set<string>): SessionInit | undefined {
  const out=withoutBoundary(init,off);
  if(mode!=='immersive-ar'||off.has('light-estimation'))return out;
  const next=out??{};
  if(!next.requiredFeatures?.includes('light-estimation')&&!next.optionalFeatures?.includes('light-estimation'))
    next.optionalFeatures=[...(next.optionalFeatures??[]),'light-estimation'];
  return next;
}
export function dropBoundaryRequests(): void {
  const xr = (navigator as unknown as { xr?: Record<string, unknown> }).xr;
  if (!xr || (xr as { __noBoundary?: boolean }).__noBoundary) return;
  for (const name of ['requestSession', 'offerSession'] as const) {
    const original = xr[name] as ((mode: string, init?: SessionInit) => Promise<unknown>) | undefined;
    if (typeof original !== 'function') continue;
    xr[name] = (mode: string, init?: SessionInit) => {
      const sent = withOptionalLightEstimation(mode, init, xrOffFeatures());
      xrLog(`${name}(${mode}) required [${sent?.requiredFeatures?.join(',') ?? ''}] optional [${sent?.optionalFeatures?.join(',') ?? ''}]`);
      return original.call(xr, mode, sent).then(session => {
      if (session && typeof session === 'object') sessionModes.set(session, mode);
      return session;
    });
    };
  }
  (xr as { __noBoundary?: boolean }).__noBoundary = true;
}
