/**
 * How the photo scan is drawn: the defaults below, and a `?splat=` override
 * on the page address to compare on a headset without a new build, e.g.
 *
 *   ?splat=hz:90                      don't drop to 72 Hz while the scan shows
 *   ?splat=prune:0                    cut-outs keep the splats that never show
 *   ?splat=early:0                    every splat does the full kernel, as before
 *   ?splat=stock                      none of these: the browser's rate, nothing pruned, no early skip
 *
 * Keys: hz (frame rate while the scan shows, 0 = leave), prune and early (below).
 */
export interface SplatSettings {
  hz: number;
  /** Cut-out sets leave out splats never visible from where you can stand: 0 = off. */
  prune: number;
  /** Skip the rest of a splat's data and its kernel once it is off screen or not seen through a cut: 0 = off. */
  early: number;
}

/** Tuned for a Quest 3 looking through cut-outs: a steady 72 Hz, never-visible splats left out. */
export const DEFAULT_SPLAT_SETTINGS: SplatSettings = {
  hz: 72,
  prune: 1,
  early: 1,
};

/** Nothing changed: the browser's frame rate, every splat kept. */
export const STOCK_SPLAT_SETTINGS: SplatSettings = {
  hz: 0,
  prune: 0,
  early: 0,
};

export function parseSplatSettings(search: string): { settings: SplatSettings; custom: string } {
  const raw = new URLSearchParams(search).get('splat') ?? '';
  const parts = raw.split(',').map((p) => p.trim()).filter(Boolean);
  const settings: SplatSettings = { ...(parts.includes('stock') ? STOCK_SPLAT_SETTINGS : DEFAULT_SPLAT_SETTINGS) };
  for (const part of parts) {
    const [key, value] = part.split(':');
    if (!key || value === undefined || !(key in settings)) continue;
    const n = Number(value);
    if (Number.isFinite(n) && n >= 0) settings[key as keyof SplatSettings] = n;
  }
  return { settings, custom: raw };
}

/** This page's settings (read once). */
export const splatSettings: SplatSettings = parseSplatSettings(typeof location === 'undefined' ? '' : location.search).settings;

/** One line for the debug report. */
export function describeSplatSettings(s: SplatSettings): string {
  return `${s.hz ? `${s.hz} Hz` : 'rate unchanged'} while the scan shows, ${s.prune ? 'pruned' : 'unpruned'}, ${s.early ? 'early skip' : 'full kernel for every splat'}`;
}
