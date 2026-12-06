import type { ClipWindow } from './reveal-clip.js';

/**
 * The see-through cuts as the RevealSystem last built them, in plan-space
 * meters, for the SplatSystem to keep only the splats they can show. `key`
 * changes whenever a cut or the scan's placement does; `xray` is on while
 * the X-ray window (anywhere you point) needs the whole scan.
 */
export const cutWindows = { key: '', windows: [] as ClipWindow[], xray: false };
