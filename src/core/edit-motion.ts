/** Visual response only. Targeting and dragging always use the exact pose. */
export function revealScale(seconds: number): number {
  const remaining = Math.max(0, 1 - seconds / 0.14);
  return 1 - 0.38 * remaining * remaining * remaining;
}

export function hoverScale(current: number, target: number, dt: number): number {
  const delta = target - current;
  if (Math.abs(delta) < 0.002) return target;
  return target - delta * Math.exp(-dt * 38);
}

/** Briefly gather the existing floor ring onto a precise snap. Suppress
 * repeated pulses when the controller jitters between neighboring anchors. */
export class SnapMotion {
  private target: string | null = null;
  private age = 1;
  reset(): void {
    this.target = null;
    this.age = 1;
  }
  step(target: string | null, dt: number): number {
    this.age += dt;
    if (target && target !== this.target && this.age >= 0.22) this.age = 0;
    this.target = target;
    if (!target || this.age >= 0.14) return 1;
    const remaining = 1 - this.age / 0.14;
    return 1 + 0.32 * remaining * remaining;
  }
}
