/**
 * How the photo scan is drawn: the defaults below, and a `?splat=` override
 * on the page address to compare on a headset without a new build, e.g.
 *
 *   ?splat=hz:90                      don't drop to 72 Hz while the scan shows
 *   ?splat=prune:0                    cut-outs keep the splats that never show
 *   ?splat=early:0                    every splat does the full kernel, as before
 *   ?splat=packed:0                   64 bytes a splat on the GPU (floats) instead of 32
 *   ?splat=cutoff:2                   splats end where they fade to 2/255 (smaller quads)
 *   ?splat=lowres:0.7                 cut-out splats drawn at 70% resolution (about half the pixel work);
 *                                     otherwise the page's Scan resolution choice (scanResolution)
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
  /** 32 bytes a splat on the GPU (halves for all but the centre) instead of 64: 0 = off. */
  packed: number;
  /** Where a splat's quad ends: where it fades to this many 255ths (1 = the full footprint). */
  cutoff: number;
  /** Cut-out splats drawn at this share of each side of the eye's resolution, then laid over the frame (1 = full, off). */
  lowres: number;
}

/** Tuned for a Quest 3 looking through cut-outs: a steady 72 Hz, never-visible splats left out. */
export const DEFAULT_SPLAT_SETTINGS: SplatSettings = {
  hz: 72,
  prune: 1,
  early: 1,
  packed: 1,
  cutoff: 1,
  lowres: 1,
};

/** Nothing changed: the browser's frame rate, every splat kept. */
export const STOCK_SPLAT_SETTINGS: SplatSettings = {
  hz: 0,
  prune: 0,
  early: 0,
  packed: 0,
  cutoff: 1,
  lowres: 1,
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

const parsed = parseSplatSettings(typeof location === 'undefined' ? '' : location.search);
/** This page's settings (read once). */
export const splatSettings: SplatSettings = parsed.settings;

/** The resolutions offered for cut-out splats (share of each side of the eye's resolution). */
export const SCAN_RESOLUTIONS = [1, 0.85, 0.7, 0.5] as const;
const RESOLUTION_KEY = 'bp:scan-resolution:v1';
/** Whether ?splat=lowres set the resolution for this page (then the saved choice is ignored). */
export const scanResolutionFromAddress = /(^|,)\s*lowres:/.test(parsed.custom);
let saved: number | null = null;

/** The nearest offered resolution to v (full for anything invalid). */
export function snapScanResolution(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 1;
  return SCAN_RESOLUTIONS.reduce((best, r) => (Math.abs(r - v) < Math.abs(best - v) ? r : best), 1 as number);
}

/** Cut-out splat resolution now: ?splat=lowres when given, else the saved choice (full by default). */
export function scanResolution(): number {
  if (scanResolutionFromAddress) return Math.min(1, Math.max(0.25, splatSettings.lowres));
  if (saved === null) {
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(RESOLUTION_KEY);
    } catch {
      /* storage blocked: full */
    }
    saved = raw === null ? 1 : snapScanResolution(Number(raw));
  }
  return saved;
}

/** Save the cut-out splat resolution choice; it applies from the next frame. */
export function setScanResolution(v: number): void {
  saved = snapScanResolution(v);
  try {
    localStorage.setItem(RESOLUTION_KEY, String(saved));
  } catch {
    /* kept for this page only */
  }
}

/** One line for the debug report. */
export function describeSplatSettings(s: SplatSettings, resolution = s.lowres): string {
  return `${s.hz ? `${s.hz} Hz` : 'rate unchanged'} while the scan shows, ${s.prune ? 'pruned' : 'unpruned'}, ${s.early ? 'early skip' : 'full kernel for every splat'}, ${s.packed ? '32' : '64'} bytes a splat, cut-outs at ${Math.round(resolution * 100)}% resolution`;
}
