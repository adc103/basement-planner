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

/** A single settle, with no overshoot or change to the interaction pose. */
export function settle(elapsed: number, duration: number): number {
  const remaining = 1 - Math.min(1, Math.max(0, elapsed / duration));
  return 1 - remaining * remaining * remaining;
}

/** The last accepted corner stays pinned while the cursor moves on.
 * A closed loop gets the same confirmation, then clears the marker. */
export class CornerMotion {
  private age = 0;
  private pinned = false;
  private active = false;
  radius = 1;
  opacity = 0;

  accept(closed: boolean): void {
    this.pinned = !closed;
    this.active = true;
    this.age = 0;
  }

  reset(): void {
    this.active = false;
    this.pinned = false;
    this.opacity = 0;
    this.radius = 1;
  }

  step(dt: number, reduced: boolean): void {
    if (!this.active) return;
    this.age = Math.min(.24, this.age + Math.max(0, dt));
    const t = reduced ? 1 : settle(this.age, .24);
    this.radius = 1 + 1.7 * t;
    this.opacity = reduced ? 0 : .88 * (1 - this.age / .24);
    if (this.age >= .24) this.active = false;
  }

  get showPoint(): boolean { return this.pinned || this.active; }
}

/** One reveal per opening or selection change. Never replay after a grip,
 * a reduced-motion change, or a frame long enough to finish the reveal. */
export class PanelReveal {
  private static readonly duration = .16;
  private elapsed = PanelReveal.duration;

  start(): void { this.elapsed = 0; }
  get finished(): boolean { return this.elapsed >= PanelReveal.duration; }

  step(dt: number, instant: boolean): number {
    const duration = PanelReveal.duration;
    this.elapsed = instant || !(dt > 0) ? duration : Math.min(duration, this.elapsed + dt);
    return settle(this.elapsed, duration);
  }
}
