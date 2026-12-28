import { roomState } from '../app/plan-space.js';
import { captureService } from './capture-service.js';

/**
 * What a cut in a real wall shows, and if nothing yet, what to do about it:
 * the see-through preview needs a capture with a photo scan, lined up, the
 * room's place known, and the scan loaded. Filled by the reveal system (per
 * cut) and the splat system (loading); read by the cut tool and the inspector.
 */
export const previewState = {
  /** The photo scan for cut-outs: not needed yet, loading, ready, or failed. */
  splat: 'none' as 'none' | 'loading' | 'ready' | 'failed',
  /** Per cut (wall, opening or cut-out id): nothing was scanned on either side of it. */
  noView: new Set<string>(),
  /** Cuts the reveal system has a window for. */
  built: new Set<string>(),
  /** Per cut: which of the wall's faces the scan showed there (the others come from the wall's thickness). */
  faces: new Map<string, 'both' | 'neg' | 'pos' | 'none'>(),
};

/** The preview for the cut `id` (a removed wall, an opening in a real wall, or a cut-out), in a sentence. */
export function previewStatus(id: string): string {
  const capture = captureService.current;
  if (!capture) return 'To see what is behind it, import a photo scan on the web page, under Layouts & files.';
  if (!capture.meta.hasSplat) return 'Your capture has no photo scan (.spz), so cuts cannot show what is behind.';
  if (!capture.meta.pose) {
    return captureService.candidate
      ? 'To see what is behind it, accept the scan fit: Setup > Line up plan, Line up photo scan, Use this fit.'
      : 'To see what is behind it, line up the scan: Setup > Line up plan, then Line up photo scan.';
  }
  if (!roomState.ready) return 'Waiting for the room position before showing what is behind.';
  if (previewState.splat === 'failed') return 'The photo scan could not be shown on this device.';
  if (previewState.splat !== 'ready' || !previewState.built.has(id)) return 'Preparing the preview of what is behind...';
  if (previewState.noView.has(id)) return 'Nothing was scanned on the other side of this cut, so it shows dark.';
  return `Shows what was scanned behind it. ${facesNote(previewState.faces.get(id))}`;
}

/** Where the opening's depth comes from: both wall faces measured, one assumed from the thickness, or neither. */
function facesNote(seen: 'both' | 'neg' | 'pos' | 'none' | undefined): string {
  if (seen === 'both') return 'Wall depth: both faces from the scan.';
  if (seen === 'neg' || seen === 'pos') return 'Wall depth: one face from the scan, the other assumed from the thickness (set it if that is wrong).';
  return 'Wall depth: assumed from the thickness (the scan has no face here).';
}
