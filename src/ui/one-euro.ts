/** One-Euro low-pass filter for one position axis. Delta is in seconds. */
export class OneEuroFilter {
  private raw = 0;
  private filtered = 0;
  private velocity = 0;

  constructor(private readonly minCutoff = 1.8, private readonly beta = 6.5, private readonly derivativeCutoff = 1) {}

  reset(value: number): number {
    this.filtered = value;
    this.hold(value);
    return value;
  }

  /** Sample the input during a press while keeping the output at its held position. */
  hold(value: number): void {
    this.raw = value;
    this.velocity = 0;
  }

  update(value: number, delta: number): number {
    if (delta <= 0 || !Number.isFinite(delta)) return this.filtered;
    const speed = (value - this.raw) / delta;
    this.raw = value;
    this.velocity += (speed - this.velocity) * alpha(this.derivativeCutoff, delta);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.velocity);
    this.filtered += (value - this.filtered) * alpha(cutoff, delta);
    return this.filtered;
  }
}

function alpha(cutoff: number, delta: number): number {
  return -Math.expm1(-2 * Math.PI * cutoff * delta);
}
