import { uiFocus } from '../ui/ui-focus.js';
import {
  XRPlane,
  createSystem,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  Pressed,
  Quaternion,
  RingGeometry,
  Vector3,
  VisibilityState,
  type Entity,
} from '@iwsdk/core';
import { appContext } from '../app/context.js';
import { AppState, Tool } from '../app-state-component.js';
import { poseFromTransform, solveTwoPoint, worldToPlan } from '../core/alignment.js';
import { formatLength } from '../core/units.js';
import { RightSelectTracker } from '../input/right-select.js';
import { debugLog } from '../app/debug-report.js';
import { floorSpaceState } from '../app/floor-space.js';
import { planSpace, roomState } from '../app/plan-space.js';
import { RoomLock, type LockAnchor } from './room-lock.js';
import { segmentPoints, spaceSetupSegments } from '../capture/room-walls.js';
import { dominantAxis, FEATURE_MARGIN, globalAlign, goodRoomFit, roomCorners, wallFaceTargets } from '../core/scanFit.js';
import { computeFootprints } from '../core/wallGeometry.js';
import { wallEnds } from '../core/ops.js';
import { INCH_M } from '../core/units.js';

// Persistent anchors are a Quest Browser extension to WebXR anchors.
type PersistableAnchor = XRAnchor & { requestPersistentHandle?: () => Promise<string> };
type PersistSession = XRSession & {
  restorePersistentAnchor?: (uuid: string) => Promise<XRAnchor>;
  deletePersistentAnchor?: (uuid: string) => Promise<void>;
};
type AnchorFrame = XRFrame & { createAnchor?: (pose: XRRigidTransform, space: XRSpace) => Promise<XRAnchor> };

const KEY_PREFIX = 'bp:plan-anchor:';
/** Ignore anchor jitter smaller than this (meters / radians). */
const EPS_M = 0.0005;
const EPS_RAD = 0.0005;

function readHandle(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeHandle(key: string, uuid: string | null): void {
  try {
    if (uuid) localStorage.setItem(key, uuid);
    else localStorage.removeItem(key);
  } catch {
    /* storage unavailable */
  }
}

/**
 * Keeps the plan locked to the room across sessions.
 * - The plan's origin is saved as a persistent anchor on the headset the
 *   first time you enter AR with a plan, and restored on later visits. Until
 *   the restored anchor reports a usable pose in this session's floor space,
 *   the plan is hidden and nothing edits or imports (RoomLock: restoring).
 * - If it can't be restored, Realign to room fits the plan as a whole onto
 *   Space Setup's walls (or asks for your two reference corners when the room
 *   fits more than one way). Everything moves together: it is the plan's
 *   place in the room that changes, not the plan.
 * - The Align tool re-fits the plan to two real corners: the first time it
 *   records them, after that pinching the same two corners realigns.
 */
/** Reference corners closer than this (metres, about 3 ft) are refused. */
const MIN_SPAN_M = 0.9;

export class AlignmentSystem extends createSystem({
  app: { required: [AppState] },
  pressed: { required: [Pressed] },
  planes: { required: [XRPlane] },
}) {
  private session: PersistSession | null = null;
  private lock = new RoomLock({
    readHandle,
    writeHandle: (k, h) => writeHandle(k, h),
    log: (m) => {
      debugLog.live.roomLock = m;
      console.info(`[room] ${m}`);
    },
    say: (m) => this.withApp((app) => this.say(app, m)),
    now: () => performance.now(),
  });
  private seenResets = 0;
  private lockChanges = 0;
  private lockHistory: string[] = [];
  private lastStatus = '';
  private frame: AnchorFrame | null = null;
  private refSpace: XRReferenceSpace | null = null;
  private select = new RightSelectTracker();
  private picks: { x: number; z: number }[] = [];
  private pending: { x: number; z: number } | null = null;
  private cursor!: Mesh;
  private o = new Vector3();
  private d = new Vector3();
  private q = new Quaternion();

  init(): void {
    this.cursor = new Mesh(
      new RingGeometry(0.04, 0.06, 4),
      new MeshBasicMaterial({ color: 0xa855f7, depthTest: false, transparent: true }),
    );
    this.cursor.rotation.x = -Math.PI / 2;
    this.cursor.renderOrder = 20;
    this.cursor.visible = false;
    this.cursor.name = 'AlignCursor';
    this.world.createTransformEntity(this.cursor);

    const xr = this.world.renderer.xr;
    const onStart = () => {
      this.session = xr.getSession() as PersistSession | null;
      this.seenResets = floorSpaceState.resets;
      if (this.session) this.lock.sessionStarted(this.session as never);
      this.lock.planChanged(KEY_PREFIX + appContext().session.store.plan.createdAt);
    };
    const onEnd = () => {
      this.session = null;
      this.lock.sessionEnded();
    };
    xr.addEventListener('sessionstart', onStart);
    xr.addEventListener('sessionend', onEnd);
    this.cleanupFuncs.push(
      () => xr.removeEventListener('sessionstart', onStart),
      () => xr.removeEventListener('sessionend', onEnd),
    );
  }

  update(): void {
    const app = this.queries.app.entities.values().next().value;
    if (!app) return;
    this.publish(app);
    if (!this.session) {
      this.cursor.visible = false;
      return;
    }
    const xr = this.world.renderer.xr;
    const frame = xr.getFrame() as AnchorFrame | null;
    const refSpace = xr.getReferenceSpace();
    if (!frame || !refSpace) return;
    this.frame = frame;
    this.refSpace = refSpace;

    // A different plan (import, new) has its own anchor.
    this.lock.planChanged(KEY_PREFIX + appContext().session.store.plan.createdAt);
    // This session's floor space: ready, or reset by tracking.
    if (floorSpaceState.resets !== this.seenResets) {
      this.seenResets = floorSpaceState.resets;
      this.lock.referenceReset();
    }
    if (floorSpaceState.session === (this.session as unknown as XRSession) && floorSpaceState.ready) this.lock.floorSpaceReady();
    const pose = this.lock.frame(
      (a) => this.readAnchor(a, frame, refSpace),
      () => this.makeAnchor(frame, refSpace),
    );
    if (pose) this.apply(pose);
    if (app.getValue(AppState, 'realignRequested')) {
      app.setValue(AppState, 'realignRequested', false);
      this.realign(app);
    }

    const tool = app.getValue(AppState, 'tool');
    const inXR = this.world.visibilityState.peek() !== VisibilityState.NonImmersive;
    if (tool !== Tool.Align || !inXR) {
      this.cursor.visible = false;
      this.picks.length = 0;
      return;
    }
    const floor = this.floorPoint();
    this.cursor.visible = floor !== null && !uiFocus.onPanel;
    if (floor) this.cursor.position.set(floor.x, 0.003, floor.z);
    const ev = this.select.update(this.input.xr, this.queries.pressed.entities.size, this.session, () => {
      this.pending = floor ? { ...floor } : null;
    });
    if (ev && !ev.pressedUi) this.pick(app, frame, refSpace);
  }

  private floorPoint(): { x: number; z: number } | null {
    const raySpace = this.player.raySpaces.right;
    raySpace.getWorldPosition(this.o);
    raySpace.getWorldQuaternion(this.q);
    this.d.set(0, 0, -1).applyQuaternion(this.q);
    if (this.d.y > -0.02) return null;
    const t = -this.o.y / this.d.y;
    if (t <= 0 || t > 15) return null;
    return { x: this.o.x + this.d.x * t, z: this.o.z + this.d.z * t };
  }

  /** The plan transform an anchor's pose gives this frame, or null while it isn't tracked. */
  private readAnchor(a: LockAnchor, frame: XRFrame, refSpace: XRReferenceSpace): { theta: number; tx: number; tz: number } | null {
    const pose = frame.getPose(a.anchorSpace as XRSpace, refSpace);
    if (!pose) return null;
    const p = pose.transform.position;
    if (![p.x, p.y, p.z].every(Number.isFinite)) return null;
    const { x, y, z, w } = pose.transform.orientation;
    const ax = 1 - 2 * (y * y + z * z);
    const az = 2 * (x * z - w * y);
    return { theta: Math.atan2(az, ax), tx: p.x, tz: p.z }; // theta = -yaw, see core/alignment poseFromTransform
  }

  /** An anchor at the plan's origin as it is now, in this frame (null where anchors aren't available). */
  private makeAnchor(frame: AnchorFrame, refSpace: XRReferenceSpace): Promise<LockAnchor> | null {
    if (!frame.createAnchor) return null;
    const pose = poseFromTransform(appContext().transform);
    // Quest can't anchor relative to an unbounded space (or one offset from it):
    // createAnchor fails with "Anchor creation failed". Anchor relative to the
    // session's local-floor space instead, at the same place in the room.
    const lf = floorSpaceState.localFloor as XRReferenceSpace | null;
    if (lf && lf !== refSpace) {
      const rel = frame.getPose(refSpace, lf); // the tracking space's origin, in local-floor
      if (rel) {
        this.mRel.fromArray(rel.transform.matrix);
        this.mPose.compose(
          this.tmpP.set(pose.position.x, pose.position.y, pose.position.z),
          this.tmpQ.set(pose.orientation.x, pose.orientation.y, pose.orientation.z, pose.orientation.w),
          this.one,
        );
        this.mRel.multiply(this.mPose).decompose(this.tmpP, this.tmpQ, this.tmpS);
        debugLog.live.anchorSpace = 'local-floor';
        return frame.createAnchor(
          new XRRigidTransform({ x: this.tmpP.x, y: this.tmpP.y, z: this.tmpP.z }, { x: this.tmpQ.x, y: this.tmpQ.y, z: this.tmpQ.z, w: this.tmpQ.w }),
          lf,
        ) as unknown as Promise<LockAnchor>;
      }
    }
    debugLog.live.anchorSpace = 'tracking space';
    return frame.createAnchor(new XRRigidTransform(pose.position, pose.orientation), refSpace) as unknown as Promise<LockAnchor>;
  }
  private mRel = new Matrix4();
  private mPose = new Matrix4();
  private tmpP = new Vector3();
  private tmpQ = new Quaternion();
  private tmpS = new Vector3();
  private one = new Vector3(1, 1, 1);

  /** Copy the anchor's pose into the plan transform, ignoring tiny jitter. */
  private apply(pose: { theta: number; tx: number; tz: number }): void {
    const t = appContext().transform;
    if (Math.abs(t.tx - pose.tx) > EPS_M || Math.abs(t.tz - pose.tz) > EPS_M || Math.abs(t.theta - pose.theta) > EPS_RAD) {
      t.tx = pose.tx;
      t.tz = pose.tz;
      t.theta = pose.theta;
    }
  }

  /**
   * The lock's state for everything else (roomState: hide and hold the plan
   * until it is placed) and the start card; landmarks logged once placed.
   */
  private publish(app: Entity): void {
    const status = this.lock.status;
    roomState.ready = this.lock.ready;
    roomState.status = status;
    planSpace.visible = this.lock.ready;
    // Test hook: make the saved room position unrestorable (the fallback path).
    if (app.getValue(AppState, 'anchorHandleBreak')) {
      app.setValue(AppState, 'anchorHandleBreak', false);
      writeHandle(KEY_PREFIX + appContext().session.store.plan.createdAt, 'no-such-anchor');
    }
    // Test hook: the plan's place as a stale session would have left it ("dx,dz,deg"),
    // or, with ",anchor", placed there as Align would (the anchor follows), the
    // way a headset leaves the plan at a non-zero room pose.
    const shift = String(app.getValue(AppState, 'planShiftTest') ?? '');
    if (shift) {
      app.setValue(AppState, 'planShiftTest', '');
      const [dx, dz, deg, how] = shift.split(',');
      const t = appContext().transform;
      t.tx += Number(dx);
      t.tz += Number(dz);
      t.theta += (Number(deg ?? 0) * Math.PI) / 180;
      if (how === 'anchor') {
        this.lock.placedByHand();
        if (this.frame && this.refSpace) {
          const frame = this.frame, ref = this.refSpace;
          void this.lock.save(() => this.makeAnchor(frame, ref), null);
        }
      }
    }
    if (status === this.lastStatus) return;
    this.lastStatus = status;
    // Holding: no tool but Align (it places the plan) may stay on.
    if (!this.lock.ready && app.getValue(AppState, 'tool') !== Tool.None && app.getValue(AppState, 'tool') !== Tool.Align) app.setValue(AppState, 'tool', Tool.None);
    app.setValue(AppState, 'roomLock', status);
    app.setValue(AppState, 'roomLockReason', this.lock.reason);
    // How often it changed, and the last few changes (seconds since load), to spot flicker on a headset.
    this.lockChanges++;
    this.lockHistory.push(`${(performance.now() / 1000).toFixed(1)}s ${status}`);
    if (this.lockHistory.length > 8) this.lockHistory.shift();
    debugLog.live.roomLockStatus = `${status} (${this.lockChanges} changes: ${this.lockHistory.join(', ')})`;
    if (status === 'placed') this.logLandmarks();
    if (status === 'lost') this.say(app, `${this.lock.reason} Use Realign to room, or Align (Room menu) with two corners.`);
  }

  /**
   * How far the plan is from the room after placing it: two of its real-wall
   * corners (or your reference corners) against Space Setup's nearest corners.
   */
  private logLandmarks(): void {
    const plan = appContext().session.store.plan;
    // Two landmarks: your reference corners, or two far-apart corners of the real walls (each the
    // corner of the wall's faces nearest the room's corner, since Space Setup traces faces).
    const marks: { x: number; y: number }[][] = [];
    if (plan.reference) marks.push([plan.reference.r1], [plan.reference.r2]);
    else {
      const fps = computeFootprints(plan);
      const ends = plan.walls
        .filter((w) => w.kind === 'existing')
        .flatMap((w) => {
          const fp = fps.get(w.id);
          if (!fp) return [];
          return [
            { at: fp.a, faces: [fp.leftA, fp.rightA] },
            { at: fp.b, faces: [fp.leftB, fp.rightB] },
          ];
        });
      if (ends.length) {
        const first = ends[0]!;
        const far = ends.reduce((best, e) => (Math.hypot(e.at.x - first.at.x, e.at.y - first.at.y) > Math.hypot(best.at.x - first.at.x, best.at.y - first.at.y) ? e : best), first);
        marks.push(first.faces, far.faces);
      }
    }
    const room = roomCorners(spaceSetupSegments(this.queries.planes.entities).filter((w) => w.label === 'wall'));
    if (marks.length < 2 || !room.length) {
      debugLog.live.roomLandmarks = marks.length < 2 ? 'no landmarks in the plan yet' : 'no Space Setup corners to compare';
      return;
    }
    const cm = marks.slice(0, 2).map((cands) =>
      Math.min(...cands.flatMap((m) => room.map((c) => Math.hypot(c.x - m.x * INCH_M, c.y - m.y * INCH_M)))) * 100,
    );
    debugLog.live.roomLandmarks = `${cm.map((d) => `${d.toFixed(1)} cm`).join(', ')} from Space Setup's nearest corners`;
    this.withApp((app) => app.setValue(AppState, 'roomLandmarks', cm.map((d) => d.toFixed(1)).join(',')));
    console.info(`[room] landmarks: ${debugLog.live.roomLandmarks}`);
  }

  /**
   * Realign to room: fit the plan's real walls, as a whole, onto Space
   * Setup's walls and move the plan's place in the room to match (the plan
   * itself, its walls, doors, pins, pictures, cut-outs and the scan's fit,
   * doesn't change). When the room fits more than one way, ask for corners.
   */
  private realign(app: Entity): void {
    const plan = appContext().session.store.plan;
    // The plan's real walls with their doorways left open (gaps), so a doorway can tell look-alike fits apart.
    const real = plan.walls.filter((w) => w.kind === 'existing' && !w.demolish).flatMap((w) => {
      const { a, b } = wallEnds(plan, w);
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const at = (u: number) => ({ x: a.x + ((b.x - a.x) / len) * u, y: a.y + ((b.y - a.y) / len) * u });
      const gaps = plan.openings.filter((o) => o.wallId === w.id).map((o) => [o.offset - o.width / 2, o.offset + o.width / 2] as const).sort((p, q) => p[0] - q[0]);
      const pieces: { a: { x: number; y: number }; b: { x: number; y: number }; thickness: number }[] = [];
      let u = 0;
      for (const [g0, g1] of gaps) {
        if (g0 > u + 1) pieces.push({ a: at(u), b: at(g0), thickness: w.thickness });
        u = Math.max(u, g1);
      }
      if (len > u + 1) pieces.push({ a: at(u), b: at(len), thickness: w.thickness });
      return pieces;
    });
    const segs = spaceSetupSegments(this.queries.planes.entities);
    const room = segs.filter((w) => w.label === 'wall');
    if (real.length < 2) return this.say(app, 'Realign needs real walls in the plan. Use Align (Room menu) and pinch two corners.');
    if (room.length < 2) return this.say(app, 'No Space Setup room to realign to here. Use Align (Room menu) and pinch two corners.');
    const source = wallFaceTargets(real);
    const features = { corners: roomCorners(room), doors: segs.filter((w) => w.label === 'door').map((d) => ({ a: d.a, b: d.b })) };
    const r = globalAlign(source, segmentPoints(room), { sourceYaw: dominantAxis(source), near: { yaw: 0, x: 0, y: 0 }, features });
    if (!r || !goodRoomFit(r)) {
      console.info(`[room] realign: no good fit (${r ? `${Math.round(Math.max(r.matched, r.covered ?? 0) * 100)}%` : 'none'})`);
      return this.say(app, "The plan's walls don't match the Space Setup room well enough. Use Align (Room menu) and pinch two corners.");
    }
    // Still ambiguous: another fit about as good that its doorways don't rule out.
    const close = (r.alternatives ?? []).filter(
      (a) => Math.max(a.matched, a.covered ?? 0) >= Math.max(r.matched, r.covered ?? 0) - 0.05 && (a.features?.score ?? 0) >= (r.features?.score ?? 0) - FEATURE_MARGIN,
    );
    if (close.length) {
      console.info(`[room] realign: ${close.length + 1} fits about as good; asking for corners`);
      return this.say(
        app,
        plan.reference
          ? 'Your room fits more than one way round. Use Align (Room menu) and pinch your two reference corners.'
          : 'Your room fits more than one way round. Use Align (Room menu) and pinch two corners you know.',
      );
    }
    // r maps plan meters into the plan frame under the current transform; fold it into the transform.
    const t = appContext().transform;
    const c = Math.cos(t.theta), sn = Math.sin(t.theta);
    t.tx += c * r.pose.x - sn * r.pose.y;
    t.tz += sn * r.pose.x + c * r.pose.y;
    t.theta += r.pose.yaw;
    this.lock.placedByHand();
    const pct = Math.round(Math.max(r.matched, r.covered ?? 0) * 100);
    console.info(`[room] realigned: moved ${Math.hypot(r.pose.x, r.pose.y).toFixed(3)} m, turned ${((r.pose.yaw * 180) / Math.PI).toFixed(1)} deg, ${pct}% of walls match`);
    if (this.frame && this.refSpace) {
      const frame = this.frame, ref = this.refSpace;
      void this.lock.save(() => this.makeAnchor(frame, ref), `Realigned to your Space Setup room (${pct}% of walls match). Nothing in the plan changed.`);
    }
    this.logLandmarks();
  }

  private withApp(fn: (app: Entity) => void): void {
    const app = this.queries.app.entities.values().next().value;
    if (app) fn(app);
  }

  private pick(app: Entity, frame: AnchorFrame, refSpace: XRReferenceSpace): void {
    const p = this.pending;
    this.pending = null;
    if (!p) return this.say(app, 'Aim at the floor in a real corner.');
    this.picks.push(p);
    if (this.picks.length < 2) return this.say(app, 'Corner 1 marked. Now pinch a second real corner, far from the first.');
    const [w1, w2] = this.picks;
    this.picks.length = 0;
    // Two corners close together give a poor fix (and a saved pair that is
    // later refused): ask again before anything is kept.
    if (Math.hypot(w2!.x - w1!.x, w2!.z - w1!.z) < MIN_SPAN_M)
      return this.say(app, 'Those corners are too close together. Pinch two corners at least 3 ft apart, starting with the first.');
    const { store } = appContext().session;
    const ref = store.plan.reference;
    const t = appContext().transform;
    if (!ref) {
      const r1 = worldToPlan(t, w1);
      const r2 = worldToPlan(t, w2);
      store.edit('Set reference corners', (d) => {
        d.reference = { r1, r2 };
      });
      return this.say(app, 'Reference corners saved. If the plan drifts, pinch the same two corners again with Align.');
    }
    const sol = solveTwoPoint(ref.r1, ref.r2, w1, w2);
    if (!sol) return this.say(app, 'Those corners are too close together. Pick two corners at least a few feet apart.');
    t.theta = sol.transform.theta;
    t.tx = sol.transform.tx;
    t.tz = sol.transform.tz;
    this.lock.placedByHand();
    const off = Math.abs(sol.spanError) >= 0.5 ? ` The corners were ${formatLength(Math.abs(sol.spanError))} ${sol.spanError > 0 ? 'farther apart' : 'closer'} than recorded.` : '';
    void this.lock.save(() => this.makeAnchor(frame, refSpace), `Plan realigned.${off}`);
  }

  private say(app: Entity, message: string): void {
    app.setValue(AppState, 'message', message);
  }
}
