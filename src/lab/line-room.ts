/**
 * The walls of a room from lines locked on them, in any order: walls nearly square to each other are made square, and
 * ends that come close to another wall meet it in a corner. Meters, x and z.
 */
export const SHORTEST = 0.6;
export type P2 = [number, number];
export interface LockedLine {
  a: P2;
  b: P2;
  /** Keep the face measured from depth when adjoining walls are added. */
  surveyed?: boolean;
  /** User-set ends stay on the exact line they confirmed. */
  fixed?: [boolean, boolean];
  /** Level, into the room. */
  n: P2;
  /** The walls seen across it at a and b, not locked yet: a spot further along each. */
  next?: [P2 | null, P2 | null];
}
export interface RoomWall extends LockedLine {
  conflict?: [boolean, boolean];
  /** Which ends meet another wall. */
  corners: [boolean, boolean];
}

/** Nearer square than this is taken to be square. */
const SQUARE = (7 * Math.PI) / 180;
/** An end is carried this far, at most, to meet another wall. */
const MEET = 1;
// A measured corner can join a close neighbor, never stretch to fill a gap.
export const JOIN = .04;

const len = (l: LockedLine) => Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1]);
const dot = (p: P2, q: P2) => p[0] * q[0] + p[1] * q[1];
/** An angle taken to the nearest quarter turn from `base`: how far off it is. */
const offSquare = (angle: number, base: number) => { const q = Math.PI / 2, d = angle - base; return d - Math.round(d / q) * q; };

/** Only used during explicit endpoint editing. The middle is ambiguous. */
export function endAt(l: LockedLine, x: number, z: number): 0 | 1 | null {
  const dx = l.b[0] - l.a[0], dz = l.b[1] - l.a[1];
  const t = ((x - l.a[0]) * dx + (z - l.a[1]) * dz) / (dx * dx + dz * dz);
  return t < 0.25 ? 0 : t > 0.75 ? 1 : null;
}

export function setEnd(l: LockedLine, i: 0 | 1, x: number, z: number): LockedLine {
  const d = (x - l.a[0]) * l.n[0] + (z - l.a[1]) * l.n[1];
  const p: P2 = [x - d * l.n[0], z - d * l.n[1]];
  const fixed: [boolean, boolean] = [i === 0 || !!l.fixed?.[0], i === 1 || !!l.fixed?.[1]];
  return { surveyed: l.surveyed, a: i ? l.a : p, b: i ? p : l.b, n: l.n, fixed,
    next: [fixed[0] ? null : l.next?.[0] ?? null, fixed[1] ? null : l.next?.[1] ?? null] };
}

/** Keep a pinned point in world space. Project the newly measured free end
 * along the updated wall direction through that point. */
export function refineEnds(measured: LockedLine, previous: LockedLine | null): LockedLine {
  if (!previous?.fixed) return measured;
  const { fixed, a, b } = previous;
  if (fixed[0] && fixed[1]) return previous;
  const anchor = fixed[0] ? a : b, free = fixed[0] ? measured.b : measured.a;
  const { n } = measured;
  const along = (free[1] - anchor[1]) * n[0] - (free[0] - anchor[0]) * n[1];
  if ((fixed[0] ? along : -along) < SHORTEST) return previous;
  const p: P2 = [anchor[0] - along * n[1], anchor[1] + along * n[0]];
  return { a: fixed[0] ? a : p, b: fixed[1] ? b : p, n, fixed,
    next: [fixed[0] ? null : measured.next?.[0] ?? null, fixed[1] ? null : measured.next?.[1] ?? null] };
}

export class LineRoom {
  private lines: LockedLine[] = [];

  get count(): number { return this.lines.length; }

  /** Adds a wall. Locked again on a wall already there, it takes that one's place. */
  add(l: LockedLine): void {
    this.lines = this.withLine(l);
  }

  private withLine(l: LockedLine): LockedLine[] {
    return [...this.lines.filter((k) => !same(k, l)), l];
  }

  /** Complete only the ends supported by the previously measured returns.
   * Keep this explicit so archived locks are never reinterpreted. */
  complete(l: LockedLine): LockedLine {
    return l.surveyed ? extendToKnown(l,this.lines.filter(k => !same(k,l))) : l;
  }

  /** Solve the candidate exactly as add would, without touching the locked measurements. */
  preview(l: LockedLine): RoomWall {
    return this.solve(this.withLine(l)).at(-1)!;
  }

  /** Same placement and undo slot, only its measured extent changed. */
  replaceLast(line: LockedLine): void {
    if (this.lines.length) this.lines[this.lines.length-1] = line;
  }

  /** Takes away the wall locked last. One it had replaced stays gone. */
  undo(): void {
    this.lines = this.lines.slice(0, -1);
  }

  walls(): RoomWall[] {
    return this.solve(this.lines);
  }

  private solve(lines: LockedLine[]): RoomWall[] {
    const ls = this.squared(lines);
    return ls.map((l, i) => {
      const conflict: [boolean, boolean] = [false,false];
      const ends = [l.a, l.b].map((end, index) => {
        let best: P2 | null = null, cost = Infinity;
        ls.forEach((k, j) => {
          const x = i === j ? null : cross(l, k);
          if (!x) return;
          const mine = dist(x, end), theirs = Math.min(dist(x, k.a), dist(x, k.b));
          // A short segment must never spend both ends on the same intersection.
          if (mine >= dist(x, index ? l.a : l.b)) return;
          const otherEnd = dist(x, k.a) <= dist(x, k.b) ? 0 : 1;
          // Both walls must agree on a join. A pin only limits its own end.
          if ((l.fixed?.[index] && mine > 0.02) || (k.fixed?.[otherEnd] && theirs > 0.02)) return;
          if (mine > MEET || theirs > MEET || mine + theirs >= cost) return;
          if ((l.surveyed || k.surveyed) && Math.max(mine, theirs) > JOIN) {
            if (Math.max(mine, theirs) < .3) conflict[index] = true;
            return;
          }
          best = x; cost = mine + theirs;
        });
        return best as P2 | null;
      });
      return { conflict, fixed: l.fixed, a: ends[0] ?? l.a, b: ends[1] ?? l.b, n: l.n, corners: [!!ends[0], !!ends[1]], next: [ends[0] ? null : l.next?.[0] ?? null, ends[1] ? null : l.next?.[1] ?? null] };
    });
  }

  /** Each line turned about its middle to the room's own direction, when it is nearly along or across it. */
  private squared(lines: LockedLine[]): LockedLine[] {
    if (!lines.length) return [];
    const angle = (l: LockedLine) => Math.atan2(l.n[1], l.n[0]);
    const longest = lines.reduce((p, q) => (len(q) > len(p) ? q : p));
    let base = angle(longest), turn = 0, weight = 0;
    for (const l of lines) { const d = offSquare(angle(l), base); if (Math.abs(d) < SQUARE) { turn += d * len(l); weight += len(l); } }
    base += turn / weight;
    return lines.map((l) => {
      const d = offSquare(angle(l), base);
      if (l.surveyed || l.fixed || Math.abs(d) >= SQUARE) return l;
      const t = angle(l) - d, n: P2 = [Math.cos(t), Math.sin(t)], h = len(l) / 2, mx = (l.a[0] + l.b[0]) / 2, mz = (l.a[1] + l.b[1]) / 2;
      let u: P2 = [-n[1], n[0]];
      if (dot(u, [l.b[0] - l.a[0], l.b[1] - l.a[1]]) < 0) u = [-u[0], -u[1]];
      return { a: [mx - u[0] * h, mz - u[1] * h], b: [mx + u[0] * h, mz + u[1] * h], n, next: l.next };
    });
  }
}

const dist = (p: P2, q: P2) => Math.hypot(p[0] - q[0], p[1] - q[1]);

function cross(p: LockedLine, q: LockedLine): P2 | null {
  const det = p.n[0] * q.n[1] - p.n[1] * q.n[0];
  if (Math.abs(det) < 0.25) return null;
  const po = dot(p.a, p.n), qo = dot(q.a, q.n);
  return [(po * q.n[1] - qo * p.n[1]) / det, (p.n[0] * qo - q.n[0] * po) / det];
}

/** A previously measured return can cover an end outside the current
 * view. The locked endpoint and its return must agree with the new face,
 * and the return must overlap the newly observed run. Never bridge a gap. */
function extendToKnown(l: LockedLine, others: LockedLine[]): LockedLine {
  const span = len(l);
  if (span < SHORTEST || !others.length) return l;
  const u: P2 = [(l.b[0]-l.a[0])/span,(l.b[1]-l.a[1])/span];
  const along = (p: P2) => dot([p[0]-l.a[0],p[1]-l.a[1]],u);
  const ends = [l.a,l.b] as [P2,P2];
  for (const k of others) {
    if (!k.surveyed) continue;
    const x = cross(l,k);
    if (!x) continue;
    const t = along(x), i = t < 0 ? 0 : t > span ? 1 : -1;
    if (i === -1 || l.fixed?.[i] || l.next?.[i]) continue;
    const j = dist(x,k.a) <= dist(x,k.b) ? 0 : 1;
    const endpoint = j ? k.b : k.a, far = k.next?.[j];
    if (!far || dist(x,endpoint) > (k.fixed?.[j] ? .02 : JOIN)) continue;
    if (Math.abs(dot([far[0]-x[0],far[1]-x[1]],l.n)) > JOIN) continue;
    const f = along(far);
    if (i === 0 ? f < 0 : f > span) continue;
    // With multiple candidates, keep the nearest proven corner.
    const original = i ? l.b : l.a;
    if (ends[i] !== original && dist(x,original) >= dist(ends[i],original)) continue;
    ends[i] = x;
  }
  return ends[0] === l.a && ends[1] === l.b ? l : {...l,a:ends[0],b:ends[1]};
}

/** Two lines on one wall: facing the same way, close, and side by side for some of their length. */
function same(p: LockedLine, q: LockedLine): boolean {
  if (dot(p.n, q.n) < 0.95) return false;
  const mid: P2 = [(q.a[0] + q.b[0]) / 2 - p.a[0], (q.a[1] + q.b[1]) / 2 - p.a[1]];
  if (Math.abs(dot(mid, p.n)) > 0.3) return false;
  const u: P2 = [(p.b[0] - p.a[0]) / (len(p) || 1), (p.b[1] - p.a[1]) / (len(p) || 1)];
  const t = [q.a, q.b].map((e) => dot([e[0] - p.a[0], e[1] - p.a[1]], u)).sort((x, y) => x - y);
  return Math.min(t[1]!, len(p)) - Math.max(t[0]!, 0) > 0.3;
}
