/** Native contact shadow. Elevation in plan inches, dimensions in metres.
 * The floor footprint stays tight and the penumbra expands by at most 4 cm
 * on each side, even on very large objects. No time-based follow lag. */
export const SHADOW_LIMIT = 10;

export function shadowOpacity(z: number): number {
  const t = Math.max(0, Math.min(1, z / SHADOW_LIMIT));
  return 0.55 * (1-t) * (1-t);
}

export function shadowSpan(span: number, z: number): number {
  const t = Math.max(0, Math.min(1, z / SHADOW_LIMIT));
  return span * 1.15 + Math.min(span * 0.22, 0.08) * t;
}
