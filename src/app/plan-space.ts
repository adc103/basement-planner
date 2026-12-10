import { createSystem, Euler, Group, Quaternion, Vector3, XRAnchor, type Entity, type Object3D } from '@iwsdk/core';
import { AppState, Tool } from '../app-state-component.js';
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
export const roomState = { ready: true, status: 'off' as string, alignmentEpoch: 0 };

/** Frame counter (counted once per frame, early), to check that per-frame decisions are applied in the same frame. */
export const frameClock = { n: 0 };

/** Room-pose changes the group took (for the debug report and perf timeline). */
export const roomPoseWork = { moves: 0, lastJumpMm: 0, worstJumpMm: 0 };

export class PlanSpaceSystem extends createSystem({ app: { required: [AppState] } }) {
  private last = { theta: NaN, tx: NaN, tz: NaN };
  private planEntity!: Entity;
  private parent: Object3D | null = null;
  private session: XRSession | null = null;
  private alignmentEpoch = -1;
  private planId = '';
  private readonly position = new Vector3();
  private readonly rotation = new Quaternion();
  private readonly parentRotation = new Quaternion();
  private readonly yaw = new Euler(0, 0, 0, 'YXZ');

  init(): void {
    this.planEntity = planSpaceEntity(this.world);
    this.parent = planSpace.parent;
    const xr = this.world.renderer.xr;
    const end = () => { this.detachAnchor(); this.session = null; };
    xr.addEventListener('sessionend', end);
    this.cleanupFuncs.push(() => {
      xr.removeEventListener('sessionend', end);
      this.detachAnchor();
      entity = null;
    });
  }

  private detachAnchor(): void {
    if (this.planEntity?.hasComponent(XRAnchor)) this.planEntity.removeComponent(XRAnchor);
    // SDK anchors reparent to their own tracking group. Restore the original
    // level parent without moving the rendered plan when removing the tag.
    if (this.parent && planSpace.parent !== this.parent) this.parent.attach(planSpace);
  }

  update(): void {
    frameClock.n++;
    const { transform: t, session } = appContext();
    const xr = this.world.renderer.xr.getSession();
    const app = this.queries.app.entities.values().next().value;
    const planId = session.store.plan.createdAt;
    const canAnchor = !!xr && roomState.ready && app?.getValue(AppState, 'tool') !== Tool.Align;
    const changed = this.session !== xr || this.alignmentEpoch !== roomState.alignmentEpoch || this.planId !== planId;
    if (changed || !canAnchor) this.detachAnchor();
    this.session = xr;
    this.alignmentEpoch = roomState.alignmentEpoch;
    this.planId = planId;

    const moved = t.theta !== this.last.theta || t.tx !== this.last.tx || t.tz !== this.last.tz;
    const attached = this.planEntity.hasComponent(XRAnchor) && this.planEntity.getValue(XRAnchor, 'attached');
    // RoomLock owns persisted per-plan alignment. In its session-only
    // fallback, let the SDK anchor correct drift and publish the same pose
    // to hit-testing and the AI. Never apply an anchor offset twice.
    let needsPose = moved || changed;
    if (attached && !needsPose) {
      planSpace.getWorldPosition(this.position);
      planSpace.getWorldQuaternion(this.rotation);
      const theta = -this.yaw.setFromQuaternion(this.rotation, 'YXZ').y;
      if (roomState.status === 'unanchored') {
        t.tx = this.position.x;
        t.tz = this.position.z;
        t.theta = theta;
      } else {
        needsPose = Math.abs(this.position.x - t.tx) > 0.0001 || Math.abs(this.position.z - t.tz) > 0.0001 ||
          Math.abs(Math.sin(theta - t.theta)) > 0.0001;
      }
      // Maintain the same floor plane and yaw-only frame as the plan math.
      needsPose ||= Math.abs(this.position.y) > 0.0001 || Math.abs(this.yaw.x) > 0.0001 || Math.abs(this.yaw.z) > 0.0001;
    }
    if (needsPose) {
      this.position.set(t.tx, 0, t.tz);
      this.rotation.setFromEuler(this.yaw.set(0, -t.theta, 0, 'YXZ'));
      const parent = planSpace.parent;
      if (parent) {
        parent.worldToLocal(this.position);
        parent.getWorldQuaternion(this.parentRotation);
        this.rotation.premultiply(this.parentRotation.invert());
      }
      planSpace.position.copy(this.position);
      planSpace.quaternion.copy(this.rotation);
      planSpace.updateMatrixWorld(true);
    }
    if (canAnchor && !this.planEntity.hasComponent(XRAnchor)) this.planEntity.addComponent(XRAnchor);
    if (t.theta === this.last.theta && t.tx === this.last.tx && t.tz === this.last.tz) return;
    if (Number.isFinite(this.last.tx)) {
      const mm = Math.hypot(t.tx - this.last.tx, t.tz - this.last.tz) * 1000;
      roomPoseWork.moves++;
      roomPoseWork.lastJumpMm = mm;
      roomPoseWork.worstJumpMm = Math.max(roomPoseWork.worstJumpMm, mm);
      debugLog.live.roomPose = `moved ${roomPoseWork.moves} times, last ${mm.toFixed(1)} mm`;
    }
    this.last.theta = t.theta;
    this.last.tx = t.tx;
    this.last.tz = t.tz;
  }
}
