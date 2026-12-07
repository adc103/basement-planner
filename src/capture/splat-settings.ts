/**
 * How the photo scan is drawn, tuned for Quest: the defaults below, and a
 * `?splat=` override on the page address to compare settings on a headset
 * without a new build, e.g.
 *
 *   ?splat=stock                      Spark's own defaults (no LoD, no caps, 90 Hz)
 *   ?splat=lod:150000,px:96           a smaller budget, smaller splats
 *   ?splat=lod:0                      everything else as default, LoD off
 *   ?splat=hz:90                      don't drop to 72 Hz while the scan shows
 *   ?splat=scale:0.7,aa:0             diagnostics: render resolution, anti-aliasing off
 *
 * Keys: lod (splat budget, 0 = off), px (max splat radius, pixels) and std
 * (max standard deviations drawn), which only shape standard Gaussian scans:
 * Hyperscape's RayQuadratic kernel sizes its splats itself and ignores both,
 * alpha (min opacity drawn), sort (min ms between
 * sorts), fov0 / fov (full-detail and foveation cones, degrees), fovea (detail
 * at the cone's edge, 0..1), hz (frame rate while the scan shows, 0 = leave),
 * tri, prune, scale and aa (below).
 */
export interface SplatSettings {
  lod: number;
  px: number;
  std: number;
  alpha: number;
  sort: number;
  fov0: number;
  fov: number;
  fovea: number;
  behind: number;
  hz: number;
  /** Cut-out renderer: one triangle per splat (3 corners) instead of a quad (4): 1 = triangle. */
  tri: number;
  /** Cut-out sets leave out splats never visible from where you can stand: 0 = off. */
  prune: number;
  /** The whole app's render resolution in AR (framebuffer scale), 1 = full. Set before entering AR. */
  scale: number;
  /** 4x anti-aliasing in AR: 0 = off (edges jaggier). Set before entering AR. */
  aa: number;
}

/** Tuned for a Quest 3 looking through cut-outs: a bounded splat count, no huge faint splats, a steady 72 Hz. */
export const DEFAULT_SPLAT_SETTINGS: SplatSettings = {
  lod: 200_000,
  px: 128,
  std: 2.5,
  alpha: 0.02,
  sort: 0,
  fov0: 40,
  fov: 90,
  fovea: 0.4,
  behind: 0.1,
  hz: 72,
  tri: 0,
  prune: 1,
  scale: 1,
  aa: 1,
};

/** Spark as it comes: everything off, all splats, its own size limits. */
export const STOCK_SPLAT_SETTINGS: SplatSettings = {
  lod: 0,
  px: 512,
  std: Math.sqrt(8),
  alpha: 0.5 / 255,
  sort: 0,
  fov0: 0,
  fov: 0,
  fovea: 1,
  behind: 1,
  hz: 0,
  tri: 0,
  prune: 0,
  scale: 1,
  aa: 1,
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
  return `lod ${s.lod ? s.lod.toLocaleString() : 'off'}, px ${s.px} / std ${s.std.toFixed(2)} (standard scans only), alpha ${s.alpha.toFixed(3)}, fovea ${s.fov0}/${s.fov} deg at ${s.fovea}, ${s.hz ? `${s.hz} Hz` : 'rate unchanged'}, cut-outs ${s.tri ? 'triangles' : 'quads'}${s.prune ? ', pruned' : ', unpruned'}, scale ${s.scale}, aa ${s.aa ? 'on' : 'off'}`;
}
