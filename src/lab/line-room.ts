/**
 * The walls of a room from lines locked on them, in any order: walls nearly square to each other are made square, and
 * ends that come close to another wall meet it in a corner. Meters, x and z.
 */
export const SHORTEST = 0.6;
export type P2 = [number, number];
export interface LockedLine {
  a: P2;
  b: P2;
  /** User-set ends stay on the exact line they confirmed. */
  fixed?: [boolean, boolean];
  /** Level, into the room. */
  n: P2;
  /** The walls seen across it at a and b, not locked yet: a spot further along each. */
  next?: [P2 | null, P2 | null];
}
export interface RoomWall extends LockedLine {
  /** Which ends meet another wall. */
  corners: [boolean, boolean];
}

/** Nearer square than this is taken to be square. */
const SQUARE = (2.5 * Math.PI) / 180;
/** An end is carried this far, at most, to meet another wall. */
const MEET = 1;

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
  return { a: i ? l.a : p, b: i ? p : l.b, n: l.n, fixed,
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

  /** Solve the candidate exactly as add would, without touching the locked measurements. */
  preview(l: LockedLine): RoomWall {
    return this.solve(this.withLine(l)).at(-1)!;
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
    // Match endpoint pairs once. Independent searches can collapse a short
    // wall onto one corner or claim the same end twice.
    const pairs: { i: number; j: number; x: P2; cost: number }[] = [];
    const joined = new Map<number, P2>();
    for (let i = 0; i < ls.length; i++) for (let j = 0; j < i; j++) {
      const p = ls[i]!, q = ls[j]!, x = cross(p, q);
      if (!x) continue;
      const side = (w: LockedLine) => dist(x, w.a) <= dist(x, w.b) ? 0 : 1;
      const a = side(p), b = side(q);
      const da = dist(x, a ? p.b : p.a), db = dist(x, b ? q.b : q.a);
      if ((p.fixed?.[a] && da > 0.02) || (q.fixed?.[b] && db > 0.02)) continue;
      // Don't discard a measured return to reach a different wall.
      if (da > (p.next?.[a] ? 0.16 : MEET) || db > (q.next?.[b] ? 0.16 : MEET)) continue;
      pairs.push({ i: 2 * i + a, j: 2 * j + b, x, cost: da + db });
    }
    for (const { i, j, x } of pairs.sort((a, b) => a.cost - b.cost)) {
      if (joined.has(i) || joined.has(j)) continue;
      joined.set(i, x); joined.set(j, x);
    }
    return ls.map((l, i) => {
      const ends = [joined.get(2 * i), joined.get(2 * i + 1)];
      return { fixed: l.fixed, a: ends[0] ?? l.a, b: ends[1] ?? l.b, n: l.n, corners: [!!ends[0], !!ends[1]], next: [ends[0] ? null : l.next?.[0] ?? null, ends[1] ? null : l.next?.[1] ?? null] };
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
      // Bound rotation-induced displacement at both ends of long runs.
      if (l.fixed || Math.abs(d) >= SQUARE || Math.abs(Math.sin(d)) * len(l) / 2 > 0.035) return l;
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

/** Two lines on one wall: facing the same way, close, and side by side for some of their length. */
function same(p: LockedLine, q: LockedLine): boolean {
  if (dot(p.n, q.n) < 0.95) return false;
  const mid: P2 = [(q.a[0] + q.b[0]) / 2 - p.a[0], (q.a[1] + q.b[1]) / 2 - p.a[1]];
  if (Math.abs(dot(mid, p.n)) > 0.3) return false;
  const u: P2 = [(p.b[0] - p.a[0]) / (len(p) || 1), (p.b[1] - p.a[1]) / (len(p) || 1)];
  const t = [q.a, q.b].map((e) => dot([e[0] - p.a[0], e[1] - p.a[1]], u)).sort((x, y) => x - y);
  return Math.min(t[1]!, len(p)) - Math.max(t[0]!, 0) > 0.3;
}
