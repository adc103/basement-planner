import type { Entity } from '@iwsdk/core';
import { appContext } from '../app/context.js';
import { say } from '../app/say.js';
import { AppState } from '../app-state-component.js';
import { feedback } from '../input/feedback.js';
import { dist, type Vec2 } from '../core/geom2d.js';
import type { Plan } from '../core/plan.js';
import { formatLength, INCH_M } from '../core/units.js';
import { planToWorld } from '../core/alignment.js';
import { setJoistHeight } from '../core/ops.js';
import { drawRound, pickWallOfRound, type PickResult, type Round, type Side, type WallPick } from '../core/wall-round.js';
import { noteClosedRooms } from './closed-room.js';

export const ROUND_HINT = 'Go around the room and pinch each wall once, anywhere clear.';

interface Step {
  sides: Side[];
  round: Round;
}

/**
 * Real walls with no scan and no Quest room to look them up in: pinch each wall once, going around, and the
 * corners are worked out. The walls are in the plan as you go, one undo step for each pinch.
 */
export class RoundTracer {
  private id = Symbol('round');
  private base: Plan | null = null;
  private steps: Step[] = [];
  /** Which step the plan shows: undo and redo move it. */
  private at = -1;
  /** A wall that did not follow on: pinched again, a new round starts there. */
  private stray: WallPick | null = null;

  get now(): Step | undefined {
    return this.steps[this.at];
  }

  reset(): void {
    this.id = Symbol('round');
    this.base = this.stray = null;
    this.steps = [];
    this.at = -1;
  }

  /** The plan changed other than by a pinch here. */
  changed(reason: string, source: symbol | undefined): void {
    if (reason === 'edit' || !this.base) return;
    const to = this.at + (reason === 'undo' ? -1 : 1);
    if (source !== this.id || !this.steps[to]) return this.reset();
    this.at = to;
    this.stray = null;
  }

  /** What a pinch there would give, for the preview. */
  aim(pick: WallPick, from: Vec2): PickResult {
    const { plan } = appContext().session.store;
    return pickWallOfRound(this.now?.sides ?? [], pick, from, this.base ?? plan, plan.settings.captureThickness);
  }

  /** `ceiling`: how high the headset saw it, inches, used unless it has been measured already. */
  pinch(app: Entity, pick: WallPick, from: Vec2, ceiling: number | null = null): void {
    const { store } = appContext().session;
    const { captureThickness: thickness } = store.plan.settings;
    let r = this.aim(pick, from);
    if (!r.sides && this.stray && dist(this.stray.p, pick.p) > 6) {
      const alone = pickWallOfRound([], this.stray, from, store.plan, thickness);
      const both = alone.sides && pickWallOfRound(alone.sides, pick, from, store.plan, thickness);
      if (both && both.sides && both.what === 'same') {
        this.reset();
        r = both;
      }
    }
    if (!r.sides) {
      this.stray = pick;
      return say(app, r.why === 'across'
        ? 'That wall faces the last one. Pinch the wall between them first.'
        : 'That wall does not follow on from the last one. Pinch the next wall along, or Undo.', 'error');
    }
    this.stray = null;
    // Another round, in the next room: the walls so far stay as they are.
    if (this.now?.round.closed && !r.round.closed && r.sides.length === 1) this.reset();
    this.base ??= store.plan;
    const base = this.base, before = store.plan, { sides, round } = r;
    const rooms = store.edit('Add real walls', (d) => {
      if (!round.ends.some(([a, b]) => dist(a, b) >= 1)) return [];
      if (ceiling && d.settings.joistHeight === null) setJoistHeight(d, ceiling);
      return drawRound(d, base, sides, round, { height: d.settings.wallHeight, thickness });
    }, this.id);
    // A first pinch puts nothing in the plan, so there is nothing to undo.
    this.steps.length = store.plan === before ? Math.max(0, this.at) : this.at + 1;
    this.steps.push({ sides, round });
    this.at = this.steps.length - 1;
    const closed = noteClosedRooms(rooms ?? []), high = store.plan.settings.joistHeight;
    const room = closed && high ? `${closed.replace(/\.$/, '')}, ceiling ${formatLength(high)}.` : closed;
    if (store.plan === before) feedback.emit('tap');
    say(app, message(r, room), store.plan === before ? 'info' : 'done');
  }

  /** Line segments, world meters, of the walls a pinch there would leave, and what to say about it. */
  preview(app: Entity, pick: WallPick, from: Vec2): { points: number[]; label: string; at: { x: number; z: number } } | null {
    const r = this.aim(pick, from), round = r.sides ? r.round : this.now?.round;
    if (!round) return null;
    const { transform, session } = appContext(), top = session.store.plan.settings.wallHeight * INCH_M;
    const points: number[] = [];
    round.ends.forEach(([p, q], i) => {
      if (dist(p, q) < 1) return;
      const a = planToWorld(transform, p), b = planToWorld(transform, q);
      points.push(a.x, 0.004, a.z, b.x, 0.004, b.z, a.x, top, a.z, b.x, top, b.z, a.x, 0.004, a.z, a.x, top, a.z);
      if (!round.closed && i === round.ends.length - 1) points.push(b.x, 0.004, b.z, b.x, top, b.z);
    });
    const n = round.ends.length, spot = planToWorld(transform, pick.p);
    // The wall before this one is what this pinch settles.
    const settled = r.sides && r.what === 'next' && n > 1 ? round.ends[n - 2]! : round.ends[n - 1]!;
    const length = dist(...settled);
    app.setValue(AppState, 'liveLengthIn', length);
    const label = !r.sides ? (r.why === 'across' ? 'Pinch the wall between first' : 'Not the next wall')
      : r.what === 'room' ? 'Closes the room'
      : r.what === 'next' && n > 1 ? `Last wall ${formatLength(Math.round(length))}`
      : r.what === 'same' && length >= 1 ? `This wall, ${formatLength(Math.round(length))} so far` : '';
    return { points, label, at: spot };
  }
}

function message(r: Extract<PickResult, { round: Round }>, room: string): string {
  const { round, what } = r, n = round.ends.length;
  if (what === 'room') return `${room || 'Room closed.'} Tap Done to name it, or pinch the next wall if there is more.`;
  if (what === 'done') return `${room || 'Room closed.'} Tap Done to name it.`;
  if (what === 'same') return `Real wall added: ${formatLength(dist(...round.ends[n - 1]!))}. Pinch the next wall along, or tap Done.`;
  if (n === 1) return 'First wall. Now pinch the next one along. The corner goes where they meet.';
  return `${n} walls. Pinch the next one along.`;
}
