/**
 * Keep Quest from asking for a room-scale or stationary boundary.
 *
 * IWSDK always offers the 'bounded-floor' reference space (a boundary you walk
 * inside) with every session, and Quest Browser answers that by asking which
 * boundary to use. This app is passthrough AR on 'local-floor' and never uses
 * a boundary, so the offer is taken out of every session request (Enter AR and
 * the browser's own Enter pill alike) before it reaches the browser.
 */
const DROP = new Set(['bounded-floor']);

type SessionInit = { requiredFeatures?: string[]; optionalFeatures?: string[] } & Record<string, unknown>;

/**
 * Diagnostics: features named in the page's `?xroff=` parameter (comma
 * separated, e.g. `?xroff=layers,depth-sensing`) are left out of the session
 * too, to find which one a headset problem comes from.
 */
export function xrOffFeatures(search = typeof location === 'undefined' ? '' : location.search): Set<string> {
  const v = new URLSearchParams(search).get('xroff');
  return new Set((v ?? '').split(',').map((f) => f.trim()).filter(Boolean));
}

export function withoutBoundary(init: SessionInit | undefined, off: Set<string> = new Set()): SessionInit | undefined {
  if (!init) return init;
  const keep = (list?: string[]) => list?.filter((f) => !DROP.has(f) && !off.has(f));
  const out: SessionInit = { ...init, requiredFeatures: keep(init.requiredFeatures), optionalFeatures: keep(init.optionalFeatures) };
  if (off.has('depth-sensing')) delete out.depthSensing;
  return out;
}

export function dropBoundaryRequests(): void {
  const xr = (navigator as unknown as { xr?: Record<string, unknown> }).xr;
  if (!xr || (xr as { __noBoundary?: boolean }).__noBoundary) return;
  for (const name of ['requestSession', 'offerSession'] as const) {
    const original = xr[name] as ((mode: string, init?: SessionInit) => Promise<unknown>) | undefined;
    if (typeof original !== 'function') continue;
    xr[name] = (mode: string, init?: SessionInit) => original.call(xr, mode, withoutBoundary(init, xrOffFeatures()));
  }
  (xr as { __noBoundary?: boolean }).__noBoundary = true;
}
