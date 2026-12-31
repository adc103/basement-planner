import type { DepthView } from './depth-decode.js';
import { JOIN, type LockedLine, type P2, type RoomWall } from './line-room.js';

/** One upright patch of the room cloud. Keep the acquisition pose so a
 * stationary headset can't build confidence just by waiting. */
interface Patch {
  x: number; z: number; yaw: number; at: number;
  point: P2; quality: number; spread: number; facing: number;
}
export interface Evidence {
  views: number; spread: number; ready: boolean; reason: string;
}
const empty = (): Evidence => ({ views: 0, spread: 0, ready: false, reason: 'Find the side wall' });
const distance = (p: P2, q: P2) => Math.hypot(p[0] - q[0], p[1] - q[1]);

/** Restrict measurements to the chosen height. The replay overview
 * can also request the broad upper-wall cloud for display. */
export class WallCloud {
  readonly xyz = new Float32Array(320 * 320 * 3);
  size = 0;
  x = 0; z = 0; yaw = 0;
  fill(v: DepthView, low: number, high: number): void {
    const { width, height, pose: m, projection: p, depth } = v;
    this.x = m[12]; this.z = m[14]; this.yaw = Math.atan2(-m[8], -m[10]);
    let k = 0;
    for (let r = 0; r < height; r++) {
      const dy = (1 - (r + .5) * 2 / height + p[9]) / p[5];
      for (let c = 0; c < width; c++) {
        const d = depth[r * width + c];
        if (!(d > .1 && d < 8)) continue;
        const dx = ((c + .5) * 2 / width - 1 + p[8]) / p[0];
        if (Math.abs(dx) > 1) continue;
        const y = m[13] + d * (m[1] * dx + m[5] * dy - m[9]);
        if (y < low || y > high) continue;
        this.xyz[k++] = m[12] + d * (m[0] * dx + m[4] * dy - m[8]);
        this.xyz[k++] = y;
        this.xyz[k++] = m[14] + d * (m[2] * dx + m[6] * dy - m[10]);
      }
    }
    this.size = k;
  }
}

// One vote per 10 cm of wall at each height. Project onto the side plane
// seeded by the selected strip. This also works for non-square returns.
class ReturnPlane {
  private readonly patches: Patch[] = [];
  private readonly sum = new Float64Array(20);
  private readonly count = new Uint16Array(20);
  private readonly offsets = new Float64Array(20);
  private readonly centre = new Float64Array(20);
  readonly status = empty();
  private seed?: P2;
  private conflict = -Infinity;

  measure(cloud: WallCloud, p: P2, far: P2 | null, n: P2, height: number, at: number): P2 {
    const a = this.patches, state = this.status;
    if (!far || (this.seed && distance(p, this.seed) > .23)) {
      a.length = 0; this.seed = undefined; this.conflict = -Infinity;
      Object.assign(state, empty());
    }
    if (!far) return p;
    this.seed ??= p;
    const [nx, nz] = n, ux = -nz, uz = nx;
    const run = (far[0] - p[0]) * nx + (far[1] - p[1]) * nz;
    if (run < .3) { state.ready = false; state.reason = 'Short side wall'; return p; }
    // A tiny tilt in the distant seed can move the intersection by many
    // centimeters. Use the nearest meter and preserve clearly angled walls.
    const measured = ((far[0] - p[0]) * ux + (far[1] - p[1]) * uz) / run;
    const slope = Math.abs(measured) < .12 ? 0 : measured;
    const { xyz, x, z, yaw } = cloud;
    const sin = Math.sin(yaw), cos = Math.cos(yaw);
    const side = Math.sign((x - p[0]) * ux + (z - p[1]) * uz);
    if (!side) { Object.assign(state, empty()); return p; }
    const { count, sum, offsets, centre } = this;
    count.fill(0); sum.fill(0); centre.fill(0);
    let through = 0, hits = 0;
    for (let i = 0; i < cloud.size; i += 3) {
      const dx = xyz[i] - p[0], dz = xyz[i+2] - p[1], s = dx * nx + dz * nz;
      if (s < .2 || s >= Math.min(1.2, run + .35)) continue;
      const t = dx * ux + dz * uz - slope * s;
      if (Math.abs(t) > .2) continue;
      // Rays ending beyond the proposed surface contradict a nearer patch.
      if (t * side < -.09) through++;
      const bin = Math.floor((s - .2) * 10) + (xyz[i+1] > height ? 10 : 0);
      count[bin]++; sum[bin] += t; hits++;
      const rx = xyz[i] - x, rz = xyz[i+2] - z;
      centre[bin] += (rx * sin + rz * cos) / (Math.hypot(rx, rz) || 1);
    }
    let lo = 0, hi = 0, k = 0, alignment = 0;
    for (let i = 0; i < 20; i++) if (count[i] >= 3) {
      offsets[k++] = sum[i] / count[i];
      alignment += centre[i] / count[i];
      if (i < 10) lo++; else hi++;
    }
    // A broad gap should not be mistaken for one continuous wall.
    let consecutive = 0, longest = 0;
    for (let i=0; i<10; i++) {
      consecutive = count[i] >= 3 || count[i+10] >= 3 ? consecutive+1 : 0;
      longest = Math.max(longest, consecutive);
    }
    if (hi >= 4 && lo >= 4 && longest >= 5) {
      const sorted = offsets.subarray(0, k).sort();
      const t = (sorted[(k-1) >> 1] + sorted[k >> 1]) / 2, spread = sorted[Math.floor(.75 * k)] - sorted[Math.floor(.25 * k)];
      if (through > hits * .3 && Math.abs(t) < .06) this.conflict = at;
      if (spread < .085 && Math.abs(t) < .16) {
        const quality = Math.min(1, k / 20) * Math.max(0, alignment / k) ** 6 / (.025 + spread);
        const patch = { x, z, yaw, at, facing: alignment / k, point: [p[0]+ux*t,p[1]+uz*t] as P2, quality, spread };
        const j = a.findIndex(q => Math.hypot(q.x-x,q.z-z) < .12 && Math.cos(q.yaw-yaw) > .996);
        if (j < 0) a.push(patch);
        else if (quality >= a[j].quality || at - a[j].at > 1200) a[j] = patch;
        if (a.length > 16) a.shift();
      }
    }
    const along = (q: Patch) => (q.point[0]-p[0])*ux + (q.point[1]-p[1])*uz;
    const votes = a.filter(q => Math.abs(along(q)) < .2 && at - q.at < 20000 && q.quality > 1);
    votes.sort((b,c) => along(b)-along(c));
    const total = votes.reduce((s,q) => s+q.quality,0);
    let weight = 0;
    // Use the center of the observed surface in both directions. Selecting
    // the far tail twice systematically pushes an end outward in noisy views.
    const median = votes.find(q => (weight += q.quality) >= total * .5);
    if (!median) { Object.assign(state, empty()); return p; }
    const good = votes.filter(q => Math.abs(along(q)-along(median)) < .045);
    const support = good.reduce((s,q) => s+q.quality,0);
    const delta = good.reduce((s,q) => s+along(q)*q.quality,0) / support;
    state.views = good.length;
    state.spread = Math.max(median.spread, Math.sqrt(good.reduce((sum,q) => sum+(along(q)-delta)**2,0) / good.length)*2);
    // A few near-identical peripheral views must not certify each other.
    // Ask for a more central look, or translation giving real parallax.
    const moved = (meters: number) => good.some(q => good.some(r => Math.hypot(q.x-r.x,q.z-r.z) >= meters));
    const central = good.some(q => q.facing >= .91);
    if (at-this.conflict < 600 || support < total*.55 || state.spread > .06) state.reason = 'Views disagree';
    else if (good.length < 3) state.reason = 'Look past the corner';
    else if (!moved(central ? .02 : .12)) state.reason = 'Step sideways';
    else state.reason = 'Verified';
    state.ready = state.reason === 'Verified';
    // Keep the original intersection while the independent estimate is uncertain.
    return state.ready
      ? [p[0]+ux*delta,p[1]+uz*delta] : p;
  }
}

export class PlaneSurvey {
  private readonly planes = [new ReturnPlane(), new ReturnPlane()];
  readonly ends = this.planes.map(q => q.status);
  constructor(readonly height: number) {}

  solve(line: LockedLine, cloud: WallCloud, at: number): LockedLine {
    const end = (p: P2, i: number) => line.fixed?.[i] ? p :
      this.planes[i].measure(cloud,p,line.next?.[i] ?? null,line.n,this.height,at);
    const a = end(line.a,0), b = end(line.b,1);
    if ((b[1]-a[1])*line.n[0] - (b[0]-a[0])*line.n[1] < .6) {
      for (const e of this.ends) { e.ready = false; e.reason = 'Short wall'; }
      return line;
    }
    return { ...line, a, b, surveyed: true };
  }
}

/** The same criterion drives the headset, the corner colors and replay.
 * A snap to a distant intersection must never validate unseen geometry. */
export function confirmations(raw: LockedLine, shown: RoomWall, seen: [boolean, boolean], survey?: PlaneSurvey | null) {
  for (const i of [0,1] as const) {
    const key = i ? 'b' : 'a';
    if (survey && raw.surveyed && shown.corners[i]) {
      survey.ends[i].ready = seen[i] = true;
      survey.ends[i].reason = 'Joined wall';
      continue;
    }
    if (survey && shown.conflict?.[i] && !shown.corners[i]) {
      survey.ends[i].ready = false;
      survey.ends[i].reason = 'Corner mismatch';
    }
    seen[i] &&= (!survey || survey.ends[i].ready) && distance(shown[key],raw[key]) <= (survey ? JOIN : .15);
  }
  return seen;
}
