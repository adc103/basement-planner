import { unzipSync, strFromU8 } from 'fflate';
import { decode, wallAt, type RawDepth, type DepthView } from './depth-decode.js';
import { EndWatch } from './end-watch.js';
import { LineFit, DepthHistory } from './line-fit.js';
import { LineRoom, refineEnds, setEnd, type LockedLine, type P2 } from './line-room.js';
import { PlaneSurvey, WallCloud, refineLocked, type Evidence } from './plane-survey.js';

type Frame = Omit<RawDepth,'rgba'|'far'> & { at: number; start: number; head: number[]; far: string };
type Start = { o: number[]; d: number[]; p?: [number,number,number]; h: number; n?: P2; roof?: number };
interface Event { at: number; start?: Start; lock?: LockedLine & { by: string }; undo?: string; reset?: number; pin?: { i: 0|1; p: P2 }; refinement?: LockedLine }
export interface Recording {
  pictures: Frame[]; events: Event[]; walls: LockedLine[]; ceiling: number;
  report: { flip?: boolean; truncated?: boolean; engine?: string };
}
export interface Snapshot {
  attempt: number; trial?: LockedLine; original?: LockedLine; at: number; head: number[]; recorded: LockedLine[]; candidate: LockedLine[];
  evidence?: Evidence[]; stage: string; held?: number[]; lockAt?: number;
}
export const lengthOf = (l: LockedLine) => Math.hypot(l.b[0]-l.a[0], l.b[1]-l.a[1]);

export function unpack(input: Uint8Array) {
  let size = 0;
  const files = unzipSync(input, { filter(f) {
    if (!['walls.json','depth.bin'].includes(f.name)) return false;
    size += f.originalSize;
    if (size > 110 * 1024 * 1024) throw Error('Recording too large');
    return true;
  } });
  const meta: Recording = JSON.parse(strFromU8(files['walls.json']));
  const data = files['depth.bin'];
  if (!data || !meta.pictures.length || meta.pictures.length > 900 || !Array.isArray(meta.events))
    throw Error('Missing wall frames');
  for (const f of meta.pictures) {
    if (![f.width,f.height,f.start].every(Number.isInteger) || f.width < 1 || f.height < 1 ||
      f.width > 320 || f.height > 320 || f.start < 0 || f.start+f.width*f.height*4 > data.length ||
      f.pose.length !== 16 || f.projection.length !== 16 || f.head.length !== 16) throw Error('Invalid depth frame');
  }
  return { meta, data };
}

/** Replay in capture order. The recorded lock and final room are comparison
 * data only. Simulated automatic locks can occur later or remain unresolved. */
export class Replay {
  private readonly history = new DepthHistory();
  private readonly room = new LineRoom();
  private readonly recorded = new LineRoom();
  private readonly cloud = new WallCloud();
  private fit?: LineFit;
  private survey?: PlaneSurvey;
  private previous?: DepthView;
  private watch = new EndWatch();
  private current?: LockedLine;
  private locked?: { at: number; seed: LockedLine; line: LockedLine };
  private stage = 'Exploring';
  private event = 0;
  private added = false;
  private attempt = 0;
  private recordedLock?: LockedLine;
  constructor(readonly meta: Recording, private readonly data: Uint8Array) {}

  view(i: number): DepthView {
    const f = this.meta.pictures[i];
    return decode({ ...f, far: Number(f.far), rgba: this.data.subarray(f.start) }, this.meta.report.flip ?? true);
  }
  private handle(e: Event) {
    if (e.pin && this.current) this.current = setEnd(this.current,e.pin.i,...e.pin.p);
    if (e.lock) {
      this.recorded.add(e.lock); this.recordedLock = e.lock;
      if (e.lock.by === 'trigger' && this.fit && this.current) {
        this.room.add(this.current); this.added = true; this.fit = undefined; this.stage = 'Manual finish';
      }
    }
    if (e.refinement) this.recorded.replaceLast(e.refinement);
    if (!e.start && !e.undo && !e.reset) return;
    if (e.undo === 'wall') this.recorded.undo();
    if (e.undo && this.added) this.room.undo();
    if (e.reset) { this.history.clear(); this.previous = undefined; }
    this.added = false;
    this.current = this.locked = this.survey = this.fit = undefined;
    this.stage = 'Exploring';
    const s = e.start;
    this.recordedLock = undefined;
    if (s) this.attempt++;
    if (!s?.h || !this.previous) return;
    const p = s.p ?? s.o.map((x,i) => x+s.d[i]*(s.h-s.o[1])/s.d[1]) as [number,number,number];
    const n = s.n ?? wallAt(this.previous,p,s.o)?.n;
    if (!n) { this.stage = 'Missing seed'; return; }
    const roof = s.roof ?? this.meta.ceiling ?? 2.4;
    this.fit = new LineFit(p,n,roof,true,this.history.recent(this.previous,e.at));
    this.fit.add(this.previous);

    this.survey = new PlaneSurvey(roof);
    this.watch = new EndWatch();
    this.stage = 'Measuring';
  }

  step(i: number): Snapshot {
    const { at, head } = this.meta.pictures[i], v = this.view(i), events = this.meta.events;
    while (this.event < events.length && events[this.event].at <= at) this.handle(events[this.event++]);
    this.previous = v;
    this.history.remember(v,at);
    const s = this.survey, f = this.fit, lock = this.locked;
    if (s && f) {
      const before = f.pictures;
      f.add(v);
      if (before !== f.pictures && f.span() >= .6) {
        this.cloud.fill(v,s.roof);
        const seed = refineEnds(f.line(),this.current ?? null), line = this.current = s.solve(seed,this.cloud,at);
        const shown = this.room.preview(line), ok = f.confirmed();
        for (const k of [0,1]) {
          const key = k ? 'b':'a';
          ok[k] &&= s.ends[k].ready && Math.hypot(shown[key][0]-line[key][0],shown[key][1]-line[key][1]) <= .15;
        }
        this.watch.observe([shown.a,shown.b],ok,at,head);
        if (this.watch.both && !line.fixed) {
          this.room.add(line); this.added = true; this.locked = { at, seed, line }; this.fit = undefined;
          this.stage = 'Auto lock';
        }
      }
    } else if (s && lock && at-lock.at <= 12000) {
      this.cloud.fill(v,s.roof);
      const next = refineLocked(lock.seed,lock.line,s.solve(lock.seed,this.cloud,at),s.ends);
      if (next !== lock.line) { this.room.replaceLast(next); lock.line = next; this.stage = 'Refined'; }
    }
    const candidate: LockedLine[] = this.room.walls();
    if (this.fit && this.current) candidate.push(this.room.preview(this.current));
    return { attempt: this.attempt, trial: this.locked?.line ?? this.current, original: this.recordedLock, at, head, candidate, recorded: this.recorded.walls(), stage: this.stage,
      held: s && [...this.watch.held], lockAt: this.locked?.at, evidence: s?.ends.map(q => ({...q})) };
  }
}
