import type { ClipWindow } from './reveal-clip.js';

/**
 * The see-through cuts as the RevealSystem last built them, in plan-space
 * meters, for the SplatSystem to keep only the splats they can show. `key`
 * changes whenever a cut or the scan's placement does.
 */
export const cutWindows = { key: '', windows: [] as ClipWindow[] };

/** The corners of the openings in sight, on both faces of their walls: x, y, z in room meters. */
export const openCorners: number[] = [];
