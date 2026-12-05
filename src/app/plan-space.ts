import { createSystem, Group, type Entity } from '@iwsdk/core';
import { appContext } from './context.js';
import { debugLog } from './debug-report.js';
import { IDENTITY, type PlanTransform } from '../core/alignment.js';

/**
 * The plan's own frame in the room. Geometry that belongs to the plan
 * (walls, cut-out windows, pictures, pins, ceilings) is built once in plan
 * space (planToWorld with IDENTITY) and parented here; when the room pose
 * changes (an anchor correction, a realign) only this group moves, so
 * nothing is rebuilt and nothing blinks.
 */
export const planSpace = new Group();
planSpace.name = 'PlanSpace';

let entity: Entity | null = null;
/** The plan-space group's entity, for children that need their own entity (depth occlusion). */
export function planSpaceEntity(world: { createTransformEntity: (o: Group) => Entity }): Entity {
  entity ??= world.createTransformEntity(planSpace);
  return entity;
}

/** Build plan geometry with this transform (plan space); the group adds the room pose. */
export const PLAN_SPACE: PlanTransform = IDENTITY;

/**
 * Whether the plan's place in the room can be trusted this moment (see
 * RoomLock): while it is restoring after re-entry, or lost, the plan is
 * hidden and nothing edits, imports or syncs in room coordinates.
 */
export const roomState = { ready: true, status: 'off' as string };

/** Frame counter (counted once per frame, early), to check that per-frame decisions are applied in the same frame. */
export const frameClock = { n: 0 };

/** Room-pose changes the group took (for the debug report and perf timeline). */
export const roomPoseWork = { moves: 0, lastJumpMm: 0, worstJumpMm: 0 };

export class PlanSpaceSystem extends createSystem({}) {
  private last = { theta: NaN, tx: NaN, tz: NaN };

  init(): void {
    planSpaceEntity(this.world as never);
  }

  update(): void {
    frameClock.n++;
    const t = appContext().transform;
    if (t.theta === this.last.theta && t.tx === this.last.tx && t.tz === this.last.tz) return;
    if (Number.isFinite(this.last.tx)) {
      const mm = Math.hypot(t.tx - this.last.tx, t.tz - this.last.tz) * 1000;
      roomPoseWork.moves++;
      roomPoseWork.lastJumpMm = mm;
      roomPoseWork.worstJumpMm = Math.max(roomPoseWork.worstJumpMm, mm);
      debugLog.live.roomPose = `moved ${roomPoseWork.moves} times, last ${mm.toFixed(1)} mm`;
    }
    this.last = { ...t };
    // planToWorld rotates plan (x, y) by theta into world (x, z): a yaw of -theta.
    planSpace.position.set(t.tx, 0, t.tz);
    planSpace.rotation.set(0, -t.theta, 0);
    planSpace.updateMatrixWorld(true);
  }
}
