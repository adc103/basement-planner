/**
 * Where each XR frame's main-thread time goes, as a tree of timed sections.
 *
 * The frame callback is the root; sections opened inside it (begin/end, or
 * time()) nest under whatever section is open, so a system's own sections land
 * under that system, and a draw under the render that made it. Each frame,
 * every section's time and call count go into a ring (about 15 s at 90 Hz);
 * the report reads averages, 95th percentiles and worst frames over any recent
 * window. The time between one callback's end and the next one's start (the
 * browser's own work, other tasks, garbage collection, waiting for the
 * display) is kept too, so the frame interval adds up.
 *
 * Nothing allocates per frame once a section has been seen: labels are fixed
 * strings and each node's children are looked up by label.
 *
 * Timer resolution: browsers coarsen performance.now() (to 100 microseconds
 * on a page without cross-origin isolation), with jitter, so a single short
 * section reads 0 or 0.1 ms; averages over hundreds of frames are still right.
 */

/** Frames kept (about 30 s at 90 Hz, 22 s at 120). */
export const PROFILE_FRAMES = 2700;
const MAX_DEPTH = 64;

export class ProfileNode {
  readonly children = new Map<string, ProfileNode>();
  /** Per frame: ms in this section, and how many times it ran. */
  readonly ms = new Float32Array(PROFILE_FRAMES);
  readonly calls = new Uint16Array(PROFILE_FRAMES);
  frameMs = 0;
  frameCalls = 0;
  constructor(
    readonly label: string,
    readonly parent: ProfileNode | null,
  ) {}
}

export interface ProfileRow {
  depth: number;
  label: string;
  avg: number;
  p95: number;
  max: number;
  /** Average calls per frame (1 for most sections). */
  calls: number;
}

export interface ProfileSummary {
  frames: number;
  seconds: number;
  interval: { avg: number; p95: number; max: number };
  between: { avg: number; p95: number; max: number };
  rows: ProfileRow[];
}

type Clock = () => number;

export class FrameProfiler {
  readonly root = new ProfileNode('frame callback', null);
  /** Every node, for the end-of-frame sweep. */
  private readonly nodes: ProfileNode[] = [this.root];
  private readonly stack: ProfileNode[] = new Array(MAX_DEPTH);
  private readonly starts = new Float64Array(MAX_DEPTH);
  private depth = 0;
  private inFrame = false;
  private frameStartedAt = 0;
  private lastStart = -1;
  private lastEnd = -1;
  /** Per frame: when it started, the interval since the previous start, and the gap before it. */
  readonly startedAt = new Float64Array(PROFILE_FRAMES);
  readonly interval = new Float32Array(PROFILE_FRAMES);
  readonly between = new Float32Array(PROFILE_FRAMES);
  /** Next ring slot, and how many slots hold frames. */
  head = 0;
  count = 0;
  /** Called after each frame is stored, with that frame's slot. */
  readonly listeners: ((slot: number) => void)[] = [];

  constructor(private readonly now: Clock = () => performance.now()) {
    this.stack[0] = this.root;
  }

  get active(): boolean {
    return this.inFrame;
  }

  frameStart(): void {
    const t = this.now();
    this.inFrame = true;
    this.depth = 0;
    this.frameStartedAt = t;
    this.starts[0] = t;
    // A long pause (session hidden, tab in the background) is not a frame interval.
    this.pendingInterval = this.lastStart >= 0 && t - this.lastStart < 1000 ? t - this.lastStart : 0;
    this.pendingBetween = this.lastEnd >= 0 && this.pendingInterval > 0 ? Math.max(0, t - this.lastEnd) : 0;
    this.lastStart = t;
  }
  private pendingInterval = 0;
  private pendingBetween = 0;

  /** Open a section under the one open now. Returns a token for end(). Outside a frame: does nothing. */
  begin(label: string): number {
    if (!this.inFrame || this.depth >= MAX_DEPTH - 1) return -1;
    const parent = this.stack[this.depth]!;
    let node = parent.children.get(label);
    if (!node) {
      node = new ProfileNode(label, parent);
      parent.children.set(label, node);
      this.nodes.push(node);
    }
    const token = this.depth;
    this.depth++;
    this.stack[this.depth] = node;
    this.starts[this.depth] = this.now();
    return token;
  }

  /** Close the section begin() opened (and any left open inside it). */
  end(token: number): void {
    if (token < 0 || !this.inFrame || this.depth <= token) return;
    const t = this.now();
    while (this.depth > token) {
      const node = this.stack[this.depth]!;
      node.frameMs += t - this.starts[this.depth]!;
      node.frameCalls++;
      this.depth--;
    }
  }

  /** ms since this frame's callback started (0 outside a frame). */
  sinceFrameStart(): number {
    return this.inFrame ? this.now() - this.frameStartedAt : 0;
  }

  /** Count ms as a section under the one open now, without timing it here. */
  add(label: string, ms: number): void {
    if (!this.inFrame) return;
    const parent = this.stack[this.depth]!;
    let node = parent.children.get(label);
    if (!node) {
      node = new ProfileNode(label, parent);
      parent.children.set(label, node);
      this.nodes.push(node);
    }
    node.frameMs += ms;
    node.frameCalls++;
  }

  /** Run fn as a section. */
  time<T>(label: string, fn: () => T): T {
    const token = this.begin(label);
    try {
      return fn();
    } finally {
      this.end(token);
    }
  }

  frameEnd(): void {
    if (!this.inFrame) return;
    const t = this.now();
    this.end(0);
    this.root.frameMs = t - this.frameStartedAt;
    this.root.frameCalls = 1;
    const slot = this.head;
    for (const node of this.nodes) {
      node.ms[slot] = node.frameMs;
      node.calls[slot] = Math.min(65535, node.frameCalls);
      node.frameMs = 0;
      node.frameCalls = 0;
    }
    this.startedAt[slot] = this.frameStartedAt;
    this.interval[slot] = this.pendingInterval;
    this.between[slot] = this.pendingBetween;
    this.head = (this.head + 1) % PROFILE_FRAMES;
    this.count = Math.min(PROFILE_FRAMES, this.count + 1);
    this.inFrame = false;
    this.lastEnd = t;
    for (const listener of this.listeners) listener(slot);
  }

  /** Slots of the frames that started in [from, to] (ms, the profiler's clock). */
  slots(from: number, to: number): number[] {
    const out: number[] = [];
    for (let i = 0; i < this.count; i++) {
      const slot = (this.head - 1 - i + PROFILE_FRAMES) % PROFILE_FRAMES;
      const at = this.startedAt[slot]!;
      if (at < from) break;
      if (at <= to) out.push(slot);
    }
    return out.reverse();
  }

  /**
   * The tree over the frames in [from, to]: every section's average per frame
   * (over all frames, so a section that runs now and then reads small), 95th
   * percentile and worst frame. Children are sorted by average; sections under
   * minAvg are folded into one "(n smaller)" row per parent.
   */
  summary(from: number, to: number, minAvg = 0.02): ProfileSummary | null {
    const slots = this.slots(from, to);
    const withInterval = slots.filter((s) => this.interval[s]! > 0);
    if (!slots.length) return null;
    const stat = (ring: Float32Array, use = slots) => {
      const values = use.map((s) => ring[s]!).sort((a, b) => a - b);
      const n = Math.max(1, values.length);
      return {
        avg: values.reduce((a, b) => a + b, 0) / n,
        p95: values[Math.min(values.length - 1, Math.floor(values.length * 0.95))] ?? 0,
        max: values[values.length - 1] ?? 0,
      };
    };
    const rows: ProfileRow[] = [];
    const walk = (node: ProfileNode, depth: number) => {
      const s = stat(node.ms);
      let calls = 0;
      for (const slot of slots) calls += node.calls[slot]!;
      rows.push({ depth, label: node.label, ...s, calls: calls / slots.length });
      const kids = [...node.children.values()].map((c) => ({ c, avg: avgOf(c, slots) })).sort((a, b) => b.avg - a.avg);
      let small = 0,
        smallN = 0,
        childSum = 0;
      for (const { c, avg } of kids) {
        childSum += avg;
        if (avg < minAvg) {
          small += avg;
          smallN++;
        } else walk(c, depth + 1);
      }
      if (smallN) rows.push({ depth: depth + 1, label: `(${smallN} smaller)`, avg: small, p95: 0, max: 0, calls: 0 });
      // Time in this section outside any of its sections.
      if (node.children.size && s.avg - childSum >= minAvg)
        rows.push({
          depth: depth + 1,
          label: '(self: not in a section below)',
          avg: s.avg - childSum,
          p95: 0,
          max: 0,
          calls: 0,
        });
    };
    walk(this.root, 0);
    const seconds =
      slots.length > 1 ? (this.startedAt[slots[slots.length - 1]!]! - this.startedAt[slots[0]!]!) / 1000 : 0;
    return {
      frames: slots.length,
      seconds,
      interval: stat(this.interval, withInterval.length ? withInterval : slots),
      between: stat(this.between, withInterval.length ? withInterval : slots),
      rows,
    };
  }
}

export interface SlowFrame {
  /** When the frame started (the profiler's clock). */
  at: number;
  /** From this frame's start to the next one's: its callback, then the gap after it. */
  interval: number;
  callback: number;
  between: number;
  /** The deepest sections that took at least the threshold in this frame, as "a > b > c". */
  sections: { path: string; ms: number }[];
}

/**
 * The n frames in [from, to] that held the display longest (start to the next
 * frame's start), each with the deepest sections of at least minMs in its
 * callback and the gap before the next frame: what a single stutter was spent on.
 */
export function slowestFrames(p: FrameProfiler, from: number, to: number, n = 3, minMs = 1): SlowFrame[] {
  const frames: SlowFrame[] = [];
  for (const slot of p.slots(from, to)) {
    const next = (slot + 1) % PROFILE_FRAMES;
    if (next === p.head || !(p.interval[next]! > 0)) continue;
    frames.push({
      at: slot,
      interval: p.interval[next]!,
      callback: p.root.ms[slot]!,
      between: p.between[next]!,
      sections: [],
    });
  }
  frames.sort((a, b) => b.interval - a.interval).splice(n);
  for (const f of frames) {
    f.sections = frameSections(p, f.at, minMs);
    f.at = p.startedAt[f.at]!;
  }
  return frames;
}

/** The deepest sections of at least minMs in one stored frame (plus a parent's own time when it is that big), longest first. */
export function frameSections(p: FrameProfiler, slot: number, minMs = 1): { path: string; ms: number }[] {
  const sections: { path: string; ms: number }[] = [];
  const walk = (node: ProfileNode, path: string) => {
    let deeper = false,
      inChildren = 0;
    for (const child of node.children.values()) {
      inChildren += child.ms[slot]!;
      if (child.ms[slot]! >= minMs) {
        deeper = true;
        walk(child, path ? `${path} > ${child.label}` : child.label);
      }
    }
    const own = node.ms[slot]! - inChildren;
    if (!deeper && path) sections.push({ path, ms: node.ms[slot]! });
    else if (deeper && own >= minMs) sections.push({ path: `${path || 'callback'} (self)`, ms: own });
  };
  walk(p.root, '');
  return sections.sort((a, b) => b.ms - a.ms);
}

function avgOf(node: ProfileNode, slots: number[]): number {
  let sum = 0;
  for (const s of slots) sum += node.ms[s]!;
  return sum / Math.max(1, slots.length);
}

/** The table for the debug report. */
export function formatProfile(s: ProfileSummary): string[] {
  const pad = (v: number) => v.toFixed(2).padStart(6);
  const name = (depth: number, label: string) => ('  '.repeat(depth) + label).padEnd(52).slice(0, 52);
  const lines = [
    `${'section'.padEnd(52)}   avg    p95    max  per frame`,
    `${name(0, 'frame interval (start to start)')}${pad(s.interval.avg)} ${pad(s.interval.p95)} ${pad(s.interval.max)}`,
    `${name(1, 'between callbacks (browser, other tasks, GC, wait)')}${pad(s.between.avg)} ${pad(s.between.p95)} ${pad(s.between.max)}`,
  ];
  for (const r of s.rows) {
    const extra =
      r.calls && Math.abs(r.calls - 1) > 0.05 ? `  x${r.calls < 10 ? r.calls.toFixed(1) : Math.round(r.calls)}` : '';
    lines.push(
      `${name(r.depth + 1, r.label)}${pad(r.avg)} ${r.p95 || r.max ? `${pad(r.p95)} ${pad(r.max)}` : ''.padStart(13)}${extra}`,
    );
  }
  return lines;
}

/** The app's profiler. */
export const profiler = new FrameProfiler();
