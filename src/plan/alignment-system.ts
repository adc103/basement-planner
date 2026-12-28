import { ROOM_COLOR } from '../ui/room-colors.js';
import { say } from '../app/say.js';
import { RENDER_ORDER } from './surface-style.js';
import { interaction } from '../input/interaction-router.js';
import {
  XRPlane,
  createSystem,
  Group,
  type Sprite,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  Quaternion,
  RingGeometry,
  Vector3,
  VisibilityState,
  type Entity,
} from '@iwsdk/core';
import { appContext } from '../app/context.js';
import { AppState, Tool, tourView } from '../app-state-component.js';
import {
  IDENTITY,
  MAX_SPAN_ERROR_IN,
  planToWorld,
  poseFromTransform,
  reversedReferenceCorners,
  snapToCorner,
  solveTwoPoint,
  worldToPlan,
} from '../core/alignment.js';
import { disposeTextSprite, makeTextSprite } from '../ui/text-sprite.js';
import { formatLength } from '../core/units.js';
import { RightSelectTracker } from '../input/right-select.js';
import { debugLog } from '../app/debug-report.js';
import { profiler } from '../app/frame-profiler.js';
import { floorSpaceState } from '../app/floor-space.js';
import { planSpace, roomState } from '../app/plan-space.js';
import { uniqueRoomFit } from '../core/physical-memory.js';
import { RoomLock, type LockAnchor } from './room-lock.js';
import { segmentPoints, spaceSetupSegments } from '../capture/room-walls.js';
import {
  dominantAxis,
  FEATURE_MARGIN,
  goodRoomFit,
  roomCorners,
  wallFaceTargets,
  type FitResult,
} from '../core/scanFit.js';
import { globalAlignAsync } from '../capture/align-async.js';
import { computeFootprints } from '../core/wallGeometry.js';
import { wallEnds } from '../core/ops.js';
import { INCH_M } from '../core/units.js';
import { createAnchorAt } from '../app/xr-anchor.js';
import { composePose, invertPose, poseSize, type Pose2 } from '../core/pose2.js';

// Persistent anchors are a Quest Browser extension to WebXR anchors.
type PersistableAnchor = XRAnchor & { requestPersistentHandle?: () => Promise<string> };
type AnchorFrame = XRFrame & { createAnchor?: unknown };
type PersistSession = XRSession & {
  restorePersistentAnchor?: (uuid: string) => Promise<XRAnchor>;
  deletePersistentAnchor?: (uuid: string) => Promise<void>;
  persistentAnchors?: Iterable<string>;
};

const KEY_PREFIX = 'bp:plan-anchor:';
/** Ignore anchor jitter smaller than this (meters / radians). */
const EPS_M = 0.0005;
const EPS_RAD = 0.0005;
/** Room check after a restore: Space Setup's walls unchanged this long before fitting, ms. */
const ROOM_CHECK_SETTLE_MS = 2500;
/** Closer than this to the best fit counts as in place (anchor noise), m / degrees. */
const ROOM_CHECK_MIN_M = 0.04;
const ROOM_CHECK_MIN_DEG = 1.5;
/** With several fits about as good, only one this near where the plan already is is trusted, m. */
const ROOM_CHECK_AMBIGUOUS_M = 0.75;

type Fit = FitResult;
/** Where the plan sits (its plan-to-room transform's turn and offset). */
type PlanPose = { theta: number; tx: number; tz: number };
/** The plan has moved (more than anchor noise) since it sat at `was`. */
function movedSince(was: PlanPose): boolean {
  const t = appContext().transform;
  return Math.hypot(t.tx - was.tx, t.tz - was.tz) > 0.01 || Math.abs(t.theta - was.theta) > 0.01;
}

/** Where the plan sat relative to Space Setup's best fit when its place was last set by hand (see roomCheck). */
const ROOMFIT_PREFIX = 'bp:plan-roomfit:';
function readOffset(key: string): Pose2 | null {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null') as Pose2 | null;
    return v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.yaw) ? v : null;
  } catch {
    return null;
  }
}
function writeOffset(key: string, offset: Pose2 | null): void {
  try {
    if (offset) localStorage.setItem(key, JSON.stringify(offset));
    else localStorage.removeItem(key);
  } catch {
    // Storage full or blocked: the check then compares with Space Setup itself.
  }
}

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
const CURSOR_COLOR = ROOM_COLOR.pick;
/** Reference corners and a cursor on a real corner. */
const CORNER_COLOR = ROOM_COLOR.aligned;

export class AlignmentSystem extends createSystem({
  app: { required: [AppState] },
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
    say: (m) => this.withApp((app) => say(app, m)),
    now: () => performance.now(),
    needsRoomMatch: () => {
      const p=appContext().session.store.plan;
      return !!p.roomMemory || p.fixtures.some(f=>f.kind==='real' && f.observation);
    },
    protectedHandles: () => {
      const session = appContext().session;
      const ids = new Set<string>();
      // The SDK may own a separate anchor. Only reclaim handles created by
      // this planner, never someone else's slots on the same Pages origin.
      const owned=new Set<string>();
      try {
        for(let i=0;i<localStorage.length;i++){
          const key=localStorage.key(i);
          if(key?.startsWith(KEY_PREFIX)){const value=readHandle(key);if(value)owned.add(value);}
        }
      } catch { owned.clear(); }
      for(const handle of this.session?.persistentAnchors??[]) if(!owned.has(handle))ids.add(handle);
      const protect = (createdAt: string) => {
        const handle = readHandle(KEY_PREFIX + createdAt);
        if (handle) ids.add(handle);
      };
      protect(session.store.plan.createdAt);
      for (const variant of session.readLayoutVariants().list) if (variant.plan) protect(variant.plan.createdAt);
      for (const backup of session.backups()) if (backup.plan) protect(backup.plan.createdAt);
      return ids;
    },
  });
  private seenResets = 0;
  /** This session's GPU programs were built while the plan was hidden. */
  private precompiled = false;
  private lockChanges = 0;
  private lockHistory: string[] = [];
  private lastStatus = '';
  /** A restored plan waiting for its check against Space Setup (see roomCheck). */
  private checkPending = false;
  private checkPlanes = -1;
  private checkSince = 0;
  private seenRestores = 0;
  /** A placement by hand waiting to record its offset from Space Setup (see roomCheck). */
  private recordPending = false;
  /** A room fit is running in the compute worker. */
  private fitting = false;
  private queuedFit = false;
  private alignAttempt = 0;
  private waitingForFit = false;
  /** A finished room fit, waiting to be used at the start of the next frame. */
  private fitDone: (() => void) | null = null;
  /** Test hook state for anchorDriftTest. */
  private driftNext: { theta: number; tx: number; tz: number } | null = null;
  private drift: { anchor: LockAnchor; theta: number; tx: number; tz: number } | null = null;
  private frame: AnchorFrame | null = null;
  private refSpace: XRReferenceSpace | null = null;
  private select = new RightSelectTracker();
  private picks: { x: number; z: number }[] = [];
  private pending: { x: number; z: number } | null = null;
  private cursor!: Mesh;
  /** The saved reference corners, numbered, in plan space (shown while Align is on). */
  private readonly refMarks = new Group();
  private readonly refRings: Mesh[] = [];
  private readonly refLabels: Sprite[] = [];
  /** Corner 1 of the pair being pinched now (room space). */
  private pickedRing!: Mesh;
  /** Real room corners (Space Setup's), room meters, refreshed twice a second while aligning. */
  private corners: { x: number; z: number }[] = [];
  private cornersAt = -Infinity;
  private o = new Vector3();
  private d = new Vector3();

  init(): void {
    this.cursor = new Mesh(
      new RingGeometry(0.04, 0.06, 4),
      new MeshBasicMaterial({ color: CURSOR_COLOR, depthTest: false, transparent: true }),
    );
    this.cursor.rotation.x = -Math.PI / 2;
    this.cursor.renderOrder = RENDER_ORDER.alignCursor;
    this.cursor.visible = false;
    this.cursor.name = 'AlignCursor';
    this.world.createTransformEntity(this.cursor);

    const ringGeometry = new RingGeometry(0.07, 0.1, 32);
    const ringMaterial = new MeshBasicMaterial({
      color: CORNER_COLOR,
      depthTest: false,
      transparent: true,
      opacity: 0.9,
    });
    for (const n of ['1', '2']) {
      const ring = new Mesh(ringGeometry, ringMaterial);
      ring.rotation.x = -Math.PI / 2;
      ring.renderOrder = RENDER_ORDER.alignCursor;
      ring.name = `AlignReference${n}`;
      const label = makeTextSprite(n, 0.12);
      label.userData.through = Infinity;
      label.name = `AlignReferenceLabel${n}`;
      this.refRings.push(ring);
      this.refLabels.push(label);
      this.refMarks.add(ring, label);
    }
    this.refMarks.name = 'AlignReferences';
    this.refMarks.visible = false;
    planSpace.add(this.refMarks);
    this.pickedRing = new Mesh(ringGeometry, ringMaterial);
    this.pickedRing.rotation.x = -Math.PI / 2;
    this.pickedRing.renderOrder = RENDER_ORDER.alignCursor;
    this.pickedRing.name = 'AlignPickedCorner';
    this.pickedRing.visible = false;
    this.world.createTransformEntity(this.pickedRing);
    this.cleanupFuncs.push(() => {
      this.refMarks.removeFromParent();
      for (const label of this.refLabels) disposeTextSprite(label);
      ringGeometry.dispose();
      ringMaterial.dispose();
    });

    const xr = this.world.renderer.xr;
    const onStart = () => {
      this.session = xr.getSession() as PersistSession | null;
      this.seenResets = floorSpaceState.resets;
      if (this.session) this.lock.sessionStarted(this.session as never);
      this.lock.planChanged(KEY_PREFIX + appContext().session.store.plan.createdAt);
    };
    const onEnd = () => {
      this.alignAttempt++;
      this.queuedFit = false;
      this.waitingForFit = false;
      this.picks.length = 0;
      this.pending = null;
      this.fitDone = null;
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
    // This frame's XRFrame first: an anchor saved from the hooks or the room check needs it.
    const xr = this.world.renderer.xr;
    const frame = this.session ? (xr.getFrame() as AnchorFrame | null) : null;
    const refSpace = this.session ? xr.getReferenceSpace() : null;
    this.frame = frame;
    this.refSpace = refSpace;
    this.publish(app);
    if (app.getValue(AppState, 'tool') !== Tool.Align || app.getValue(AppState, 'cornerAlignRequested')) {
      if (this.waitingForFit) this.alignAttempt++;
      this.queuedFit = false;
      this.waitingForFit = false;
      if (app.getValue(AppState, 'cornerStep')) app.setValue(AppState, 'cornerStep', 0);
    }
    // A room fit finished in the worker: use it now, inside this frame.
    const done = this.fitDone;
    this.fitDone = null;
    done?.();
    if (app.getValue(AppState, 'tool') !== Tool.Align && !app.getValue(AppState, 'cornerAlignRequested') &&
        !app.getValue(AppState, 'realignRequested')) this.roomCheck(app);
    if (!this.session) {
      this.cursor.visible = false;
      return;
    }
    if (!frame || !refSpace) return;

    // A different plan (import, new) has its own anchor.
    this.lock.planChanged(KEY_PREFIX + appContext().session.store.plan.createdAt);
    // This session's floor space: ready, or reset by tracking.
    if (floorSpaceState.resets !== this.seenResets) {
      this.seenResets = floorSpaceState.resets;
      this.lock.referenceReset();
    }
    if (floorSpaceState.session === (this.session as unknown as XRSession) && floorSpaceState.ready)
      this.lock.floorSpaceReady();
    const pose = this.lock.frame(
      (a) => this.readAnchor(a, frame, refSpace),
      () => this.makeAnchor(frame, refSpace),
    );
    if (pose) this.apply(pose);
    // Align: fit to Space Setup first; the two-corner pick stays on if that cannot settle it.
    if (app.getValue(AppState, 'cornerAlignRequested')) {
      app.setValue(AppState, 'cornerAlignRequested', false);
      app.setValue(AppState, 'realignRequested', false);
      this.picks.length = 0;
      this.pending = null;
      const saved = !!appContext().session.store.plan.reference;
      if (this.lock.ready || (saved && this.lock.status === 'lost')) {
        app.setValue(AppState, 'tool', Tool.Align);
        say(app, saved ? 'Pinch your original first floor corner.' : 'Pinch a floor corner you can find again.');
      }
    } else if (app.getValue(AppState, 'realignRequested') || (this.queuedFit && !this.fitting)) {
      this.queuedFit = false;
      this.picks.length = 0;
      this.pending = null;
      app.setValue(AppState, 'realignRequested', false);
      app.setValue(AppState, 'tool', Tool.Align);
      void this.realign(app);
    }

    const tool = app.getValue(AppState, 'tool');
    const inXR = this.world.visibilityState.peek() !== VisibilityState.NonImmersive;
    if (tool !== Tool.Align || !inXR || this.waitingForFit) {
      this.cursor.visible = false;
      this.refMarks.visible = this.pickedRing.visible = false;
      this.picks.length = 0;
      return;
    }
    const step = this.picks.length ? 2 : 1;
    if (app.getValue(AppState, 'cornerStep') !== step) app.setValue(AppState, 'cornerStep', step);
    this.showReferences();
    const aimed = interaction.roomPointerActive ? this.floorPoint() : null;
    // On a real corner when one is near: a corner picked by eye along a floor ray is inches off.
    const snapped = aimed ? snapToCorner(aimed, this.realCorners()) : null;
    const floor = snapped ? { x: snapped.x, z: snapped.z } : null;
    this.cursor.visible = floor !== null && interaction.roomPointerActive;
    if (floor) this.cursor.position.set(floor.x, 0.003, floor.z);
    (this.cursor.material as MeshBasicMaterial).color.setHex(snapped?.snapped ? CORNER_COLOR : CURSOR_COLOR);
    const ev = this.select.update(this.input.xr, this.session, () => {
      this.pending = floor ? { ...floor } : null;
    });
    if (ev && !ev.pressedUi) this.pick(app, frame, refSpace);
  }

  /** Space Setup's room corners in room meters (cached: the walls change rarely). */
  private realCorners(): { x: number; z: number }[] {
    const now = performance.now();
    if (now - this.cornersAt < 500) return this.corners;
    this.cornersAt = now;
    const t = appContext().transform;
    const faces = spaceSetupSegments(this.queries.planes.entities)
      .filter((w) => w.label === 'wall')
      .flatMap((w) => w.faces ?? [w]);
    this.corners = roomCorners(faces).map((c) => planToWorld(t, { x: c.x / INCH_M, y: c.y / INCH_M }));
    return this.corners;
  }

  /**
   * The recorded reference corners, numbered 1 and 2, where the plan has
   * them, so you know which real corners to pinch and in what order; the
   * one to pinch next is drawn larger. Corner 1 of a pair in progress is
   * marked where you pinched it.
   */
  private showReferences(): void {
    const ref = appContext().session.store.plan.reference;
    this.refMarks.visible = !!ref;
    if (ref) {
      [ref.r1, ref.r2].forEach((r, i) => {
        const p = planToWorld(IDENTITY, r);
        const next = i === Math.min(this.picks.length, 1);
        this.refRings[i]!.position.set(p.x, 0.004, p.z);
        this.refRings[i]!.scale.setScalar(next ? 1.4 : 1);
        this.refLabels[i]!.position.set(p.x, 0.3, p.z);
        this.refLabels[i]!.userData.alpha = next ? 1 : 0.55;
      });
    }
    const first = this.picks[0];
    this.pickedRing.visible = !!first;
    if (first) this.pickedRing.position.set(first.x, 0.004, first.z);
  }

  private floorPoint(): { x: number; z: number } | null {
    this.o.copy(interaction.ray.origin);
    this.d.copy(interaction.ray.direction);
    if (this.d.y > -0.02) return null;
    const t = -this.o.y / this.d.y;
    if (t <= 0 || t > 15) return null;
    return { x: this.o.x + this.d.x * t, z: this.o.z + this.d.z * t };
  }

  /** The plan transform an anchor's pose gives this frame, or null while it isn't tracked. */
  private readAnchor(
    a: LockAnchor,
    frame: XRFrame,
    refSpace: XRReferenceSpace,
  ): { theta: number; tx: number; tz: number } | null {
    const pose = frame.getPose(a.anchorSpace as XRSpace, refSpace);
    // IWER marks even its tracked persistent anchors as emulated. An
    // estimated pose is usable only when the frame confirms tracking.
    if (!pose || (pose.emulatedPosition && !frame.trackedAnchors?.has(a as XRAnchor))) return null;
    const p = pose.transform.position;
    if (![p.x, p.y, p.z].every(Number.isFinite)) return null;
    const { x, y, z, w } = pose.transform.orientation;
    if (![x,y,z,w].every(Number.isFinite) || 1-2*(x*x+z*z)<.9) return null;
    const ax = 1 - 2 * (y * y + z * z);
    const az = 2 * (x * z - w * y);
    // Test hook (anchorDriftTest): the restored anchor reads back off by a set amount.
    if (this.driftNext && this.lock.status === 'restoring') {
      this.drift = { anchor: a, ...this.driftNext };
      this.driftNext = null;
    }
    const d = this.drift?.anchor === a ? this.drift : null;
    return { theta: Math.atan2(az, ax) + (d?.theta ?? 0), tx: p.x + (d?.tx ?? 0), tz: p.z + (d?.tz ?? 0) }; // theta = -yaw, see core/alignment poseFromTransform
  }

  /** An anchor at the plan's origin as it is now, in this frame (null where anchors aren't available). */
  private makeAnchor(frame: XRFrame, refSpace: XRReferenceSpace): Promise<LockAnchor> | null {
    return createAnchorAt(frame, refSpace, poseFromTransform(appContext().transform)) as unknown as Promise<LockAnchor> | null;
  }

  /** Copy the anchor's pose into the plan transform, ignoring tiny jitter. */
  private apply(pose: { theta: number; tx: number; tz: number }): void {
    const t = appContext().transform;
    if (
      Math.abs(t.tx - pose.tx) > EPS_M ||
      Math.abs(t.tz - pose.tz) > EPS_M ||
      Math.abs(t.theta - pose.theta) > EPS_RAD
    ) {
      t.tx = pose.tx;
      t.tz = pose.tz;
      t.theta = pose.theta;
    }
  }

  /**
   * The lock's state for everything else (roomState: hide and hold the plan
   * until it is placed) and the start card; landmarks logged once placed.
   */
  /**
   * three builds a material's GPU program on its first draw, so the frame the room is placed
   * and the whole plan appears used to stall for a quarter second. While the room is still being
   * found, build every program in the scene (hidden plan included) in the background, inside the
   * XR frame so they match its both-eyes target.
   */
  private precompile(): void {
    const renderer = this.world.renderer;
    if (!renderer.xr.isPresenting) {
      this.precompiled = false;
      return;
    }
    if (this.precompiled || this.lock.ready) return;
    this.precompiled = true;
    profiler.time('build GPU programs while the room is found', () => {
      const t = performance.now();
      void renderer.compileAsync(this.world.scene, this.world.camera).then(() => {
        debugLog.live.precompile = `GPU programs built in ${Math.round(performance.now() - t)} ms before the plan showed`;
      });
    });
  }

  private publish(app: Entity): void {
    const status = this.lock.status;
    roomState.ready = this.lock.ready;
    roomState.status = status;
    planSpace.visible = this.lock.ready && tourView(app) !== 'room';
    this.precompile();
    // Test hook: make the saved room position unrestorable (the fallback path).
    if (app.getValue(AppState, 'anchorHandleBreak')) {
      app.setValue(AppState, 'anchorHandleBreak', false);
      writeHandle(KEY_PREFIX + appContext().session.store.plan.createdAt, 'no-such-anchor');
    }
    const drift = String(app.getValue(AppState, 'anchorDriftTest') ?? '');
    if (drift) {
      app.setValue(AppState, 'anchorDriftTest', '');
      const [dx, dz, deg] = drift.split(',').map(Number);
      this.driftNext = { tx: dx ?? 0, tz: dz ?? 0, theta: ((deg ?? 0) * Math.PI) / 180 };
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
        roomState.alignmentEpoch++;
        this.lock.placedByHand();
        this.recordPending = true;
        this.checkPlanes = -1;
        if (this.frame && this.refSpace) {
          const frame = this.frame,
            ref = this.refSpace;
          void this.lock.save(() => this.makeAnchor(frame, ref), null);
        }
      }
    }
    // Restored from the anchor (not placed by hand): check it against the room once its walls have arrived.
    if (this.lock.restores !== this.seenRestores) {
      this.seenRestores = this.lock.restores;
      this.checkPending = true;
      this.checkPlanes = -1;
    }
    if (status === this.lastStatus) return;
    this.lastStatus = status;
    if (this.lock.ready && app.getValue(AppState, 'tool') === Tool.None && appContext().session.store.plan.walls.length)
      app.setValue(AppState, 'tool', Tool.Select);
    // Holding: no tool but Align (it places the plan) may stay on.
    const active = app.getValue(AppState, 'tool');
    if (!this.lock.ready && active !== Tool.None && active !== Tool.Align && active !== Tool.Workspace)
      app.setValue(AppState, 'tool', Tool.None);
    app.setValue(AppState, 'roomLock', status);
    app.setValue(AppState, 'roomLockReason', this.lock.reason);
    // How often it changed, and the last few changes (seconds since load), to spot flicker on a headset.
    this.lockChanges++;
    this.lockHistory.push(`${(performance.now() / 1000).toFixed(1)}s ${status}`);
    if (this.lockHistory.length > 8) this.lockHistory.shift();
    debugLog.live.roomLockStatus = `${status} (${this.lockChanges} changes: ${this.lockHistory.join(', ')})`;
    if (status === 'placed') this.logLandmarks();
    if (status === 'lost') say(app, `${this.lock.reason} Use Setup > Line up plan to put it back.`);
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
        const far = ends.reduce(
          (best, e) =>
            Math.hypot(e.at.x - first.at.x, e.at.y - first.at.y) >
            Math.hypot(best.at.x - first.at.x, best.at.y - first.at.y)
              ? e
              : best,
          first,
        );
        marks.push(first.faces, far.faces);
      }
    }
    const room = roomCorners(
      spaceSetupSegments(this.queries.planes.entities)
        .filter((w) => w.label === 'wall')
        .flatMap((w) => w.faces ?? [w]),
    );
    if (marks.length < 2 || !room.length) {
      debugLog.live.roomLandmarks =
        marks.length < 2 ? 'no landmarks in the plan yet' : 'no Space Setup corners to compare';
      return;
    }
    const cm = marks
      .slice(0, 2)
      .map(
        (cands) =>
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
  private async realign(app: Entity): Promise<void> {
    if (this.fitting) {
      this.queuedFit = true;
      this.waitingForFit = true;
      return;
    }
    const attempt = ++this.alignAttempt;
    const plan = appContext().session.store.plan;
    this.waitingForFit = true;
    say(app, 'Fitting the plan to your Space Setup room...');
    const found = await this.roomFit();
    // Applied next frame (saving an anchor needs this frame's XRFrame).
    if (attempt !== this.alignAttempt) return;
    this.fitDone = () => {
      if (attempt !== this.alignAttempt) return;
      this.queuedFit = false;
      this.waitingForFit = false;
      if (app.getValue(AppState, 'tool') !== Tool.Align || appContext().session.store.plan !== plan) return;
      this.finishRealign(app, found);
    };
  }

  private finishRealign(app: Entity, fit: Awaited<ReturnType<AlignmentSystem['roomFit']>>): void {
    const plan = appContext().session.store.plan;
    if (!this.lock.ready && !plan.reference && ('error' in fit || fit.close.length || movedSince(fit.was))) {
      app.setValue(AppState, 'tool', Tool.None);
      return say(app, 'No saved corners and no unique room match. Check Space Setup, then try Align again.', 'error');
    }
    const corners = plan.reference
      ? 'Pinch your two reference corners, 1 then 2.'
      : 'Pinch two real corners you know, far apart.';
    if (('was' in fit && movedSince(fit.was)) || ('error' in fit && fit.error === 'moved'))
      return say(app, `The plan moved while fitting. ${corners}`);
    if ('error' in fit) return say(app, `${fit.error} ${corners}`);
    if (fit.close.length) {
      console.info(`[room] realign: ${fit.close.length + 1} fits about as good; asking for corners`);
      return say(app, `Your room fits more than one way round. ${corners}`);
    }
    this.applyFit(
      fit.best,
      `Aligned to your Space Setup room (${fit.pct}% of walls match). Nothing in the plan changed.${this.afterAlign(app)}`,
      'realigned',
    );
  }

  /**
   * The plan's real walls fitted, as a whole, onto Space Setup's walls: the
   * best fit (its pose relative to where the plan is now) and the others
   * about as good that doorways and corners don't rule out.
   */
  private async roomFit(): Promise<{ best: Fit; close: Fit[]; pct: number; was: PlanPose } | { error: string }> {
    this.fitting = true;
    try {
      return await this.roomFitNow();
    } catch (err) {
      return {
        error: `The room fit failed (${err instanceof Error ? err.message : String(err)}).`,
      };
    } finally {
      this.fitting = false;
    }
  }

  /** roomFit's work: the search runs in the compute worker; a placement that moved meanwhile is no answer. */
  private async roomFitNow(): Promise<{ best: Fit; close: Fit[]; pct: number; was: PlanPose } | { error: string }> {
    const plan = appContext().session.store.plan;
    // The plan's real walls with their doorways left open (gaps), so a doorway can tell look-alike fits apart.
    const real = plan.walls
      .filter((w) => w.kind === 'existing' && !w.demolish)
      .flatMap((w) => {
        const { a, b } = wallEnds(plan, w);
        const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        const at = (u: number) => ({ x: a.x + ((b.x - a.x) / len) * u, y: a.y + ((b.y - a.y) / len) * u });
        const gaps = plan.openings
          .filter((o) => o.wallId === w.id)
          .map((o) => [o.offset - o.width / 2, o.offset + o.width / 2] as const)
          .sort((p, q) => p[0] - q[0]);
        const pieces: { a: { x: number; y: number }; b: { x: number; y: number }; thickness: number }[] = [];
        let u = 0;
        for (const [g0, g1] of gaps) {
          if (g0 > u + 1) pieces.push({ a: at(u), b: at(g0), thickness: w.thickness });
          u = Math.max(u, g1);
        }
        if (len > u + 1) pieces.push({ a: at(u), b: at(len), thickness: w.thickness });
        return pieces;
      });
    if (!real.length && plan.roomMemory)
      for (const {a,b,thickness} of plan.roomMemory.walls) real.push({a,b,thickness:thickness??plan.settings.foundationThickness});
    const segs = spaceSetupSegments(this.queries.planes.entities);
    const room = segs.filter((w) => w.label === 'wall');
    if (real.length < 2) return { error: 'There are no real walls in the plan to fit.' };
    if (room.length < 2) return { error: 'No Space Setup room here to fit to.' };
    const source = wallFaceTargets(real);
    const features = {
      corners: roomCorners(room.flatMap((w) => w.faces ?? [w])),
      doors: segs.filter((w) => w.label === 'door').map((d) => ({ a: d.a, b: d.b })),
    };
    const t = appContext().transform;
    const was = { theta: t.theta, tx: t.tx, tz: t.tz };
    const { result: r } = await globalAlignAsync(source, segmentPoints(room), {
      sourceYaw: dominantAxis(source),
      near: { yaw: 0, x: 0, y: 0 },
      features,
    });
    // The fit is relative to where the plan was when asked: if it moved since (more than anchor noise), it no longer applies.
    if (movedSince(was)) return { error: 'moved' };
    if (!r || !goodRoomFit(r)) {
      console.info(
        `[room] fit to Space Setup: no good fit (${r ? `${Math.round(Math.max(r.matched, r.covered ?? 0) * 100)}%` : 'none'})`,
      );
      return {
        error:
          "The plan's walls don't match the Space Setup room well enough. Use Setup > Line up plan and pinch two corners.",
      };
    }
    // Others about as good that its doorways don't rule out.
    const close = (r.alternatives ?? []).filter(
      (a) =>
        Math.max(a.matched, a.covered ?? 0) >= Math.max(r.matched, r.covered ?? 0) - 0.05 &&
        (a.features?.score ?? 0) >= (r.features?.score ?? 0) - FEATURE_MARGIN,
    );
    return { best: r, close, pct: Math.round(Math.max(r.matched, r.covered ?? 0) * 100), was };
  }

  /** Move the plan's place in the room by a fit (relative to where it is now) and save it. */
  private applyFit(fit: Fit, message: string, what: string, byHand = true): void {
    const t = appContext().transform;
    const c = Math.cos(t.theta),
      sn = Math.sin(t.theta);
    t.tx += c * fit.pose.x - sn * fit.pose.y;
    t.tz += sn * fit.pose.x + c * fit.pose.y;
    t.theta += fit.pose.yaw;
    roomState.alignmentEpoch++;
    this.lock.placedByHand();
    console.info(
      `[room] ${what}: moved ${Math.hypot(fit.pose.x, fit.pose.y).toFixed(3)} m, turned ${((fit.pose.yaw * 180) / Math.PI).toFixed(1)} deg`,
    );
    // Realign puts the plan on Space Setup's fit: its offset is none.
    if (byHand) writeOffset(ROOMFIT_PREFIX + appContext().session.store.plan.createdAt, { x: 0, y: 0, yaw: 0 });
    if (this.frame && this.refSpace) {
      const frame = this.frame,
        ref = this.refSpace;
      void this.lock.save(() => this.makeAnchor(frame, ref), message);
    }
    this.logLandmarks();
  }

  /**
   * After the plan is restored from its anchor, check it against Space Setup
   * once the room's walls have finished arriving: Quest sometimes brings an
   * anchor back a little (or a lot) off. What is compared is the plan's
   * offset from Space Setup's best fit against the offset recorded when its
   * place was last set by hand, so a deliberate placement a little off Space
   * Setup (two-corner Align) is kept and only the anchor's drift is undone.
   * Among fits about as good, the one nearest the recorded offset wins.
   * Nothing in the plan changes. After a placement by hand, the same wait
   * records the new offset instead.
   */
  private roomCheck(app: Entity): void {
    if (this.lock.status==='lost') {
      this.recoverRoom(app);
      return;
    }
    this.recoveryKey='';
    if ((!this.checkPending && !this.recordPending) || this.lock.status !== 'placed' || this.fitting) return;
    const walls = [...this.queries.planes.entities].length;
    const now = performance.now();
    if (walls !== this.checkPlanes) {
      this.checkPlanes = walls;
      this.checkSince = now;
      return;
    }
    if (walls < 3 || now - this.checkSince < ROOM_CHECK_SETTLE_MS) return;
    const recording = this.recordPending;
    const restores = this.lock.restores;
    void this.roomFit().then((fit) => {
      // Applied next frame (saving an anchor needs this frame's XRFrame).
      this.fitDone = () => {
        // Placed again meanwhile (by hand, or restored afresh): that placement gets its own check.
        if (this.lock.restores !== restores || this.lock.status !== 'placed' ||
            app.getValue(AppState, 'tool') === Tool.Align || app.getValue(AppState, 'cornerAlignRequested') ||
            app.getValue(AppState, 'realignRequested')) return;
        // Moved since the fit's inputs, even in this frame (a hand placement): the fit no longer applies.
        if (('error' in fit && fit.error === 'moved') || ('was' in fit && movedSince(fit.was))) return;
        this.finishRoomCheck(app, fit, recording);
      };
    });
  }

  private recoveryKey='';
  private recoverySince=0;
  private recoveryTried=false;

  // Lost persistent handles can follow a headset reset. Require one unique,
  // high-coverage structural fit. Never use furniture as a room anchor.
  private recoverRoom(app:Entity) {
    const {store,review,aiRequestPending}=appContext().session;
    const plan=store.plan;
    if (!this.session || !this.frame || !this.refSpace || this.fitting || review.activeProposal || aiRequestPending ||
        !(plan.roomMemory || plan.fixtures.some(f=>f.kind==='real' && f.observation))) return;
    const count=Array.from(this.queries.planes.entities).length;
    const key=[plan.createdAt,this.seenResets,count,this.alignAttempt].join('|');
    if (key!==this.recoveryKey) {
      this.recoveryKey=key;
      this.recoverySince=performance.now();
      this.recoveryTried=false;
      return;
    }
    if(count<4 || this.recoveryTried || performance.now()-this.recoverySince<ROOM_CHECK_SETTLE_MS)return;
    this.recoveryTried=true;
    const session=this.session, attempt=this.alignAttempt, reset=floorSpaceState.resets;
    void this.roomFit().then(fit=>{
      if(session!==this.session || attempt!==this.alignAttempt)return;
      this.fitDone=()=>{
        if (this.lock.status!=='lost' || session!==this.session || !this.frame || !this.refSpace ||
            reset!==floorSpaceState.resets || attempt!==this.alignAttempt || store.plan!==plan ||
            appContext().session.store!==store || app.getValue(AppState,'tool')===Tool.Align ||
            app.getValue(AppState,'cornerAlignRequested') || app.getValue(AppState,'realignRequested') ||
            Array.from(this.queries.planes.entities).length!==count) return;
        if ('error' in fit || movedSince(fit.was) || !uniqueRoomFit(fit.best,fit.close.length)) {
          say(app,'Saved room uncertain. Use Setup > Line up plan to confirm its position.');
          return;
        }
        const offset=readOffset(ROOMFIT_PREFIX+plan.createdAt);
        const pose=offset?composePose(fit.best.pose,invertPose(offset)):fit.best.pose;
        this.applyFit({...fit.best,pose},'Room matched. Saved a new room anchor.','recovered',false);
      };
    });
  }

  private finishRoomCheck(app: Entity, fit: Awaited<ReturnType<AlignmentSystem['roomFit']>>, recording: boolean): void {
    this.checkPending = this.recordPending = false;
    const key = ROOMFIT_PREFIX + appContext().session.store.plan.createdAt;
    if ('error' in fit) {
      debugLog.live.roomCheck = `not checked: ${fit.error}`;
      console.info(`[room] check: ${debugLog.live.roomCheck}`);
      if (recording) writeOffset(key, null);
      return;
    }
    const fits = [fit.best, ...fit.close].map((f) => f.pose);
    if (recording) {
      // Where the plan was just put, relative to Space Setup: the fit nearest it.
      const offset = fits.reduce((a, b) => (poseSize(b) < poseSize(a) ? b : a));
      writeOffset(key, offset);
      debugLog.live.roomCheck = `offset from Space Setup recorded (${(Math.hypot(offset.x, offset.y) * 100).toFixed(1)} cm, ${Math.abs((offset.yaw * 180) / Math.PI).toFixed(1)} deg)`;
      console.info(`[room] check: ${debugLog.live.roomCheck}`);
      return;
    }
    // Restored: the correction that brings the offset back to the recorded one (none recorded: Space Setup itself).
    const recorded = readOffset(key) ?? { x: 0, y: 0, yaw: 0 };
    const corrections = fits.map((f) => composePose(f, invertPose(recorded)));
    const c = corrections.reduce((a, b) => (poseSize(b) < poseSize(a) ? b : a));
    const moved = Math.hypot(c.x, c.y);
    const turned = Math.abs((c.yaw * 180) / Math.PI);
    if (fit.close.length && (moved > ROOM_CHECK_AMBIGUOUS_M || turned > 20)) {
      debugLog.live.roomCheck = `ambiguous (${fit.close.length + 1} fits), nearest is ${moved.toFixed(2)} m away: left as restored`;
      console.info(`[room] check: ${debugLog.live.roomCheck}`);
      say(
        app,
        'The plan may be off from the room, and the room fits more than one way. Use Setup > Line up plan and pinch two corners.',
      );
      return;
    }
    if (moved < ROOM_CHECK_MIN_M && turned < ROOM_CHECK_MIN_DEG) {
      debugLog.live.roomCheck = `in place (${(moved * 100).toFixed(1)} cm, ${turned.toFixed(1)} deg from where it was set; ${fit.pct}% of walls match)`;
      console.info(`[room] check: ${debugLog.live.roomCheck}`);
      return;
    }
    debugLog.live.roomCheck = `corrected ${(moved * 100).toFixed(0)} cm, ${turned.toFixed(1)} deg (${fit.pct}% of walls match${fit.close.length ? `, nearest of ${fit.close.length + 1} fits` : ''})`;
    if (!readOffset(key)) writeOffset(key, { x: 0, y: 0, yaw: 0 });
    this.applyFit(
      { ...fit.best, pose: c },
      `Plan re-fitted to your room: it had come back ${(moved * 100).toFixed(0)} cm and ${turned.toFixed(0)} degrees off. Nothing in the plan changed.`,
      'room check corrected',
      false,
    );
  }

  private withApp(fn: (app: Entity) => void): void {
    const app = this.queries.app.entities.values().next().value;
    if (app) fn(app);
  }

  private pick(app: Entity, frame: AnchorFrame, refSpace: XRReferenceSpace): void {
    const p = this.pending;
    this.pending = null;
    if (!p) return say(app, 'Aim at the floor in a real corner.');
    if (!this.lock.ready && !appContext().session.store.plan.reference) {
      app.setValue(AppState, 'tool', Tool.None);
      return say(app, 'Align the room before saving new corners.', 'error');
    }
    if (!this.picks.length) {
      this.picks.push(p);
      return say(
        app,
        appContext().session.store.plan.reference
          ? 'Corner 1 marked. Pinch your original second corner.'
          : 'Corner 1 marked. Pinch another floor corner at least 3 ft away.',
      );
    }
    const w1 = this.picks[0]!, w2 = p;
    // Two corners close together give a poor fix (and a saved pair that is
    // later refused): keep the first pick and ask for a better second one.
    if (Math.hypot(w2!.x - w1!.x, w2!.z - w1!.z) < MIN_SPAN_M)
      return say(
        app,
        'Corner 1 kept. Pick a second corner at least 3 ft away.',
      );
    const { store } = appContext().session;
    const ref = store.plan.reference;
    const t = appContext().transform;
    if (!ref) {
      const r1 = worldToPlan(t, w1);
      const r2 = worldToPlan(t, w2);
      store.edit('Set reference corners', (d) => {
        d.reference = { r1, r2 };
      });
      return say(
        app,
        `Reference corners saved. Use saved corners to mark this pair again if the plan drifts.${this.afterAlign(app)}`,
      );
    }
    if (reversedReferenceCorners(t, ref.r1, ref.r2, w1, w2)) {
      this.picks.length = 0;
      return say(app, 'These corners appear reversed. Start with the original first reference corner.');
    }
    const sol = solveTwoPoint(ref.r1, ref.r2, w1, w2);
    if (!sol) return say(app, 'Those corners are too close together. Pick two corners at least a few feet apart.');
    if (Math.abs(sol.spanError) > MAX_SPAN_ERROR_IN)
      return say(
        app,
        `Those corners are ${formatLength(Math.abs(sol.spanError))} ${sol.spanError > 0 ? 'farther apart' : 'closer together'} than corners 1 and 2. Retry corner 2 or choose Retry first corner on your wrist.`,
      );
    t.theta = sol.transform.theta;
    t.tx = sol.transform.tx;
    t.tz = sol.transform.tz;
    roomState.alignmentEpoch++;
    this.lock.placedByHand();
    // Placed by hand: record how it sits against Space Setup once the walls are in (see roomCheck).
    this.recordPending = true;
    this.checkPlanes = -1;
    const off =
      Math.abs(sol.spanError) >= 0.5
        ? ` The corners were ${formatLength(Math.abs(sol.spanError))} ${sol.spanError > 0 ? 'farther apart' : 'closer'} than recorded.`
        : '';
    void this.lock.save(() => this.makeAnchor(frame, refSpace), `Plan aligned.${off}${this.afterAlign(app)}`);
  }

  /**
   * The plan is in place: Align is done. With a photo capture loaded, line
   * that up next; otherwise back to Select. Returns what to add to the message.
   */
  private afterAlign(app: Entity): string {
    this.picks.length = 0;
    if (app.getValue(AppState, 'captureLoaded')) {
      app.setValue(AppState, 'tool', Tool.Scan);
      return ' Next: line up the photo scan with the walls, or Done if it already fits.';
    }
    app.setValue(AppState, 'tool', Tool.Select);
    return '';
  }
}
