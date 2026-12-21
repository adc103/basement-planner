import type { Vec2 } from './geom2d.js';
import type { SnapKind } from './snapping.js';
import { formatLength } from './units.js';

const cue: Record<SnapKind, string> = {
  endpoint: 'Corner', midpoint: 'Midpoint', intersection: 'Crossing', edge: 'Edge',
  perpendicular: 'Square', extension: 'In line', follow: 'Parallel', angle: 'Angle guide',
  grid: '', free: '',
};

/** A single cue beside the clear span. Specific actions take priority over snap type. */
export function wallHint(kind: SnapKind, previous: Vec2 | undefined, from: Vec2 | null, to: Vec2, span: number, closes: boolean): string {
  if (!from) return cue[kind];
  if (Math.hypot(to.x - from.x, to.y - from.y) < 1) return previous ? 'Pinch to finish' : 'Pinch to cancel';
  const length = formatLength(span);
  let hint = closes ? 'Close loop' : cue[kind];
  if (!closes && previous && (!hint || kind === 'angle' || kind === 'intersection' || kind === 'perpendicular')) {
    const ax = previous.x - from.x, ay = previous.y - from.y;
    const bx = to.x - from.x, by = to.y - from.y;
    const angle = Math.atan2(Math.abs(ax * by - ay * bx), ax * bx + ay * by) * 180 / Math.PI;
    hint = Math.abs(angle - 180) < 0.05 ? 'Straight' : `${Math.round(angle * 10) / 10}°`;
  }
  return hint ? `${length} · ${hint}` : length;
}
