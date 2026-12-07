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
};

/** The preview for the cut `id` (a removed wall, an opening in a real wall, or a cut-out), in a sentence. */
export function previewStatus(id: string): string {
  const capture = captureService.current;
  if (!capture) return 'To see what is behind it, import your capture (on the page: Import capture).';
  if (!capture.meta.hasSplat) return 'Your capture has no photo scan (.spz), so cuts cannot show what is behind.';
  if (!capture.meta.pose) {
    return captureService.candidate
      ? 'To see what is behind it, accept the scan fit: Room, Align scan, Use this fit.'
      : 'To see what is behind it, line up the scan: Room, Align scan.';
  }
  if (!roomState.ready) return 'Waiting for the room position before showing what is behind.';
  if (previewState.splat === 'failed') return 'The photo scan could not be shown on this device.';
  if (previewState.splat !== 'ready' || !previewState.built.has(id)) return 'Preparing the preview of what is behind...';
  if (previewState.noView.has(id)) return 'Nothing was scanned on the other side of this cut, so it shows dark.';
  return 'Shows what was scanned behind it.';
}
