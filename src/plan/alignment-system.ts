import { uiFocus } from '../ui/ui-focus.js';
import {
  createSystem,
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
 *   first time you enter AR with a plan, and restored on later visits.
 * - The Align tool re-fits the plan to two real corners: the first time it
 *   records them, after that pinching the same two corners realigns.
 */
/** Reference corners closer than this (metres, about 3 ft) are refused. */
const MIN_SPAN_M = 0.9;

export class AlignmentSystem extends createSystem({
  app: { required: [AppState] },
  pressed: { required: [Pressed] },
}) {
  private session: PersistSession | null = null;
  private anchor: XRAnchor | null = null;
  private key = '';
  private busy = false;
  private needAnchor = false;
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
      this.key = '';
    };
    const onEnd = () => {
      this.session = null;
      this.anchor = null;
      this.needAnchor = false;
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
    if (!app || !this.session) {
      this.cursor.visible = false;
      return;
    }
    const xr = this.world.renderer.xr;
    const frame = xr.getFrame() as AnchorFrame | null;
    const refSpace = xr.getReferenceSpace();
    if (!frame || !refSpace) return;

    // A different plan (import, new) has its own anchor.
    const key = KEY_PREFIX + appContext().session.store.plan.createdAt;
    if (key !== this.key) {
      this.key = key;
      this.anchor = null;
      void this.restoreOrCreate(app);
    }
    if (this.needAnchor && !this.busy) {
      this.needAnchor = false;
      void this.saveAnchor(frame, refSpace, app, null);
    }
    if (this.anchor) this.followAnchor(frame, refSpace);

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

  /** Copy the anchor's pose into the plan transform, ignoring tiny jitter. */
  private followAnchor(frame: XRFrame, refSpace: XRReferenceSpace): void {
    const pose = frame.getPose(this.anchor!.anchorSpace, refSpace);
    if (!pose) return;
    const p = pose.transform.position;
    const { x, y, z, w } = pose.transform.orientation;
    const ax = 1 - 2 * (y * y + z * z);
    const az = 2 * (x * z - w * y);
    const theta = Math.atan2(az, ax); // = -yaw, see core/alignment poseFromTransform
    const t = appContext().transform;
    if (Math.abs(t.tx - p.x) > EPS_M || Math.abs(t.tz - p.z) > EPS_M || Math.abs(t.theta - theta) > EPS_RAD) {
      t.tx = p.x;
      t.tz = p.z;
      t.theta = theta;
    }
  }

  private async restoreOrCreate(app: Entity): Promise<void> {
    const handle = readHandle(this.key);
    if (handle && this.session?.restorePersistentAnchor) {
      this.busy = true;
      try {
        this.anchor = await this.session.restorePersistentAnchor(handle);
        this.say(app, 'Plan relocked to your room.');
        return;
      } catch {
        writeHandle(this.key, null);
        this.say(app, 'Saved room position not found. Use Align to place the plan again.');
      } finally {
        this.busy = false;
      }
    }
    // First visit with this plan on this headset: anchor it where it is now.
    this.needAnchor = true;
  }

  /** Anchor the plan's origin at the current transform and keep the handle. */
  private async saveAnchor(frame: AnchorFrame, refSpace: XRReferenceSpace, app: Entity, done: string | null): Promise<void> {
    if (!frame.createAnchor) return;
    this.busy = true;
    try {
      const pose = poseFromTransform(appContext().transform);
      const anchor = (await frame.createAnchor(new XRRigidTransform(pose.position, pose.orientation), refSpace)) as PersistableAnchor;
      const old = readHandle(this.key);
      if (old) await this.session?.deletePersistentAnchor?.(old).catch(() => undefined);
      const handle = await anchor.requestPersistentHandle?.();
      this.anchor?.delete();
      this.anchor = anchor;
      if (handle) writeHandle(this.key, handle);
      if (done) this.say(app, done);
    } catch (err) {
      this.say(app, `Could not save the room position: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.busy = false;
    }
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
    this.anchor?.delete();
    this.anchor = null;
    const off = Math.abs(sol.spanError) >= 0.5 ? ` The corners were ${formatLength(Math.abs(sol.spanError))} ${sol.spanError > 0 ? 'farther apart' : 'closer'} than recorded.` : '';
    void this.saveAnchor(frame, refSpace, app, `Plan realigned.${off}`);
  }

  private say(app: Entity, message: string): void {
    app.setValue(AppState, 'message', message);
  }
}
