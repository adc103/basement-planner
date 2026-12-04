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

export function withoutBoundary(init: SessionInit | undefined): SessionInit | undefined {
  if (!init) return init;
  const keep = (list?: string[]) => list?.filter((f) => !DROP.has(f));
  return { ...init, requiredFeatures: keep(init.requiredFeatures), optionalFeatures: keep(init.optionalFeatures) };
}

export function dropBoundaryRequests(): void {
  const xr = (navigator as unknown as { xr?: Record<string, unknown> }).xr;
  if (!xr || (xr as { __noBoundary?: boolean }).__noBoundary) return;
  for (const name of ['requestSession', 'offerSession'] as const) {
    const original = xr[name] as ((mode: string, init?: SessionInit) => Promise<unknown>) | undefined;
    if (typeof original !== 'function') continue;
    xr[name] = (mode: string, init?: SessionInit) => original.call(xr, mode, withoutBoundary(init));
  }
  (xr as { __noBoundary?: boolean }).__noBoundary = true;
}
