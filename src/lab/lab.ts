import {
  createSystem,
  CylinderGeometry,
  EnvironmentRaycastTarget,
  Group,
  Mesh,
  MeshBasicMaterial,
  PokeInteractable,
  Pressed,
  RayInteractable,
  RaycastSpace,
  SphereGeometry,
  UIKit,
  UIKitMLAsset,
  Vector3,
  type Entity,
} from '@iwsdk/core';
import { formatLength, mToIn } from '../core/units.js';
import { AnchorStatus, InputKind, LabState } from './lab-state-component.js';

/** The lab page is on with `?lab` in the URL. */
export function labRequested(): boolean {
  try {
    return new URLSearchParams(location.search).has('lab');
  } catch {
    return false;
  }
}

const HANDLE_KEY = 'bp:lab:anchor';
const MAX_POINTS = 20;

// Persistent anchors are a Quest Browser extension to WebXR anchors and are not
// in the standard typings yet.
type PersistableAnchor = XRAnchor & { requestPersistentHandle?: () => Promise<string> };
type PersistSession = XRSession & {
  restorePersistentAnchor?: (uuid: string) => Promise<XRAnchor>;
  deletePersistentAnchor?: (uuid: string) => Promise<void>;
};
type AnchorFrame = XRFrame & {
  createAnchor?: (pose: XRRigidTransform, space: XRSpace) => Promise<XRAnchor>;
};

function readHandle(): string | null {
  try {
    return localStorage.getItem(HANDLE_KEY);
  } catch {
    return null;
  }
}
function writeHandle(uuid: string | null): void {
  try {
    if (uuid) localStorage.setItem(HANDLE_KEY, uuid);
    else localStorage.removeItem(HANDLE_KEY);
  } catch {
    /* storage unavailable */
  }
}

/**
 * M0 experiments on one page:
 * 1. Hand/controller raycast to real surfaces: a reticle follows the right
 *    ray (WebXR hit-test via EnvironmentRaycastTarget); pinch or trigger drops
 *    a point and the panel shows the distance between the last two.
 * 2. Persistent anchors: save an anchor at the last point, restart, and check
 *    the orange marker comes back on the same physical spot.
 */
export class LabSystem extends createSystem({
  lab: { required: [LabState] },
  pressed: { required: [Pressed] },
}) {
  private state!: Entity;
  private reticle!: Entity;
  private anchorMarker!: Entity;
  private pointGeometry!: SphereGeometry;
  private pointMaterial!: MeshBasicMaterial;
  private points: Entity[] = [];
  private lastPoint = new Vector3();
  private prevPoint = new Vector3();
  private pending = new Vector3();
  private selecting = false;
  private pendingHit = false;
  private selectHitUi = false;
  private session: PersistSession | null = null;
  private anchor: XRAnchor | null = null;
  private pendingSave = false;
  private wasHitting = false;
  private active: boolean | null = null;
  private panelEntity: Entity | undefined;
  private ui: Record<'distance' | 'hit' | 'anchor' | 'message', UIKit.Text | null | undefined> = {
    distance: undefined,
    hit: undefined,
    anchor: undefined,
    message: undefined,
  };

  init(): void {
    this.state = this.world.createEntity();
    this.state.addComponent(LabState, { enabled: labRequested() });

    const reticleMesh = new Mesh(
      new SphereGeometry(0.012, 16, 12),
      new MeshBasicMaterial({ color: 0x22d3ee, depthTest: false, transparent: true }),
    );
    reticleMesh.renderOrder = 10;
    this.reticle = this.world.createTransformEntity(reticleMesh);
    this.reticle.object3D!.name = 'LabReticle';
    this.reticle.object3D!.visible = false;

    this.pointGeometry = new SphereGeometry(0.01, 12, 8);
    this.pointMaterial = new MeshBasicMaterial({ color: 0xfacc15, depthTest: false, transparent: true });

    const marker = new Group();
    const markerMaterial = new MeshBasicMaterial({ color: 0xf97316 });
    marker.add(new Mesh(new SphereGeometry(0.025, 16, 12), markerMaterial));
    const post = new Mesh(new CylinderGeometry(0.004, 0.004, 0.3, 8), markerMaterial);
    post.position.y = 0.15;
    marker.add(post);
    marker.name = 'LabAnchorMarker';
    marker.visible = false;
    this.anchorMarker = this.world.createTransformEntity(marker);

    this.panelEntity = this.world.getSceneEntity('lab-panel');
    const panel = this.world.getSceneObject<UIKitMLAsset>('lab-panel');
    this.ui.distance = panel?.getElementById<UIKit.Text>('lab-distance');
    this.ui.hit = panel?.getElementById<UIKit.Text>('lab-hit');
    this.ui.anchor = panel?.getElementById<UIKit.Text>('lab-anchor');
    this.ui.message = panel?.getElementById<UIKit.Text>('lab-message');
    const saveBtn = panel?.getElementById('save-anchor');
    const clearBtn = panel?.getElementById('clear-anchor');
    const onSave = () => this.requestSave();
    const onClear = () => void this.clearAnchor();
    saveBtn?.addEventListener('click', onSave);
    clearBtn?.addEventListener('click', onClear);
    this.cleanupFuncs.push(
      () => saveBtn?.removeEventListener('click', onSave),
      () => clearBtn?.removeEventListener('click', onClear),
    );

    const xr = this.world.renderer.xr;
    const onStart = () => {
      this.session = xr.getSession() as PersistSession | null;
      if (this.active) void this.restoreAnchor();
    };
    const onEnd = () => {
      this.session = null;
      this.anchor = null;
      this.anchorMarker.object3D!.visible = false;
    };
    xr.addEventListener('sessionstart', onStart);
    xr.addEventListener('sessionend', onEnd);
    this.cleanupFuncs.push(
      () => xr.removeEventListener('sessionstart', onStart),
      () => xr.removeEventListener('sessionend', onEnd),
    );

    this.setAnchorStatus(readHandle() ? AnchorStatus.Saved : AnchorStatus.None);
  }

  update(): void {
    const enabled = this.state.getValue(LabState, 'enabled') ?? false;
    if (enabled !== this.active) this.setActive(enabled);
    if (!enabled) return;

    const hitting = this.reticle.getValue(EnvironmentRaycastTarget, 'xrHitTestResult') != null;

    if (hitting !== this.wasHitting) {
      this.wasHitting = hitting;
      this.state.setValue(LabState, 'hitting', hitting);
      this.ui.hit?.setProperties({ text: hitting ? 'Ray: on a surface' : 'Ray: no surface' });
    }

    // IWSDK's select state covers controllers and hands (pinch) alike.
    this.trackRightSelect();

    const xr = this.world.renderer.xr;
    const frame = xr.getFrame() as AnchorFrame | null;
    const refSpace = xr.getReferenceSpace();
    if (!frame || !refSpace) return;

    if (this.pendingSave) {
      this.pendingSave = false;
      void this.saveAnchor(frame, refSpace);
    }

    if (this.anchor) {
      const pose = frame.getPose(this.anchor.anchorSpace, refSpace);
      const obj = this.anchorMarker.object3D!;
      if (pose) {
        const p = pose.transform.position;
        const q = pose.transform.orientation;
        obj.position.set(p.x, p.y, p.z);
        obj.quaternion.set(q.x, q.y, q.z, q.w);
        obj.visible = true;
      } else {
        obj.visible = false;
      }
    }
  }

  /** Show or hide the whole lab: panel, its hit targets, and the reticle. */
  private setActive(on: boolean): void {
    this.active = on;
    const panel = this.panelEntity;
    if (panel?.object3D) panel.object3D.visible = on;
    if (panel && on) {
      if (!panel.hasComponent(RayInteractable)) panel.addComponent(RayInteractable);
      if (!panel.hasComponent(PokeInteractable)) panel.addComponent(PokeInteractable);
    } else if (panel) {
      if (panel.hasComponent(RayInteractable)) panel.removeComponent(RayInteractable);
      if (panel.hasComponent(PokeInteractable)) panel.removeComponent(PokeInteractable);
    }
    if (on) {
      this.reticle.addComponent(EnvironmentRaycastTarget, { space: RaycastSpace.Right });
      if (this.session && !this.anchor) void this.restoreAnchor();
    } else {
      if (this.reticle.hasComponent(EnvironmentRaycastTarget)) this.reticle.removeComponent(EnvironmentRaycastTarget);
      this.reticle.object3D!.visible = false;
      this.anchorMarker.object3D!.visible = false;
    }
  }

  /**
   * Right pinch or trigger (IWSDK's select state covers hands and
   * controllers). The point is taken where the ray hit when the select began
   * and dropped on release, unless the select pressed a panel button.
   */
  private trackRightSelect(): void {
    const sel = this.input.xr.getSelectState('right');
    if (sel.start) {
      this.selecting = true;
      this.selectHitUi = false;
      this.pendingHit = this.reticle.getValue(EnvironmentRaycastTarget, 'xrHitTestResult') != null;
      if (this.pendingHit) this.reticle.object3D!.getWorldPosition(this.pending);
    }
    if (this.selecting && this.queries.pressed.entities.size > 0) this.selectHitUi = true;
    if (!sel.end || !this.selecting) return;
    this.selecting = false;
    if (this.selectHitUi) return;

    let isHand = false;
    for (const source of this.session?.inputSources ?? []) {
      if (source.handedness === 'right') isHand = source.hand != null;
    }
    this.state.setValue(LabState, 'lastInput', isHand ? InputKind.Hand : InputKind.Controller);
    if (!this.pendingHit) {
      this.say('No surface under the ray. Try a wall or the floor.');
      return;
    }
    this.dropPoint(this.pending);
  }

  private dropPoint(at: Vector3): void {
    this.prevPoint.copy(this.lastPoint);
    this.lastPoint.copy(at);
    const count = this.state.getValue(LabState, 'points')! + 1;
    this.state.setValue(LabState, 'points', count);

    const mesh = new Mesh(this.pointGeometry, this.pointMaterial);
    mesh.renderOrder = 10;
    mesh.position.copy(at);
    const entity = this.world.createTransformEntity(mesh);
    this.points.push(entity);
    if (this.points.length > MAX_POINTS) this.points.shift()?.dispose();

    if (count >= 2) {
      const inches = mToIn(this.lastPoint.distanceTo(this.prevPoint));
      this.state.setValue(LabState, 'distanceIn', inches);
      this.ui.distance?.setProperties({ text: `Distance: ${formatLength(inches)}` });
      this.say(`${count} points. Measure the same span with a tape to compare.`);
    } else {
      this.say('1 point. Drop a second one.');
    }
  }

  private requestSave(): void {
    if (this.state.getValue(LabState, 'points')! < 1) {
      this.say('Drop a point first, then save the anchor there.');
      return;
    }
    if (!this.session) {
      this.say('Enter AR first.');
      return;
    }
    this.pendingSave = true;
    this.setAnchorStatus(AnchorStatus.Saving);
  }

  private async saveAnchor(frame: AnchorFrame, refSpace: XRReferenceSpace): Promise<void> {
    try {
      if (!frame.createAnchor) throw new Error('This browser cannot create anchors.');
      const p = this.lastPoint;
      const anchor = (await frame.createAnchor(new XRRigidTransform({ x: p.x, y: p.y, z: p.z }), refSpace)) as PersistableAnchor;
      if (!anchor.requestPersistentHandle) throw new Error('Anchors work, but this browser cannot persist them.');
      const old = readHandle();
      if (old) await this.session?.deletePersistentAnchor?.(old).catch(() => undefined);
      const handle = await anchor.requestPersistentHandle();
      this.anchor?.delete();
      this.anchor = anchor;
      writeHandle(handle);
      this.setAnchorStatus(AnchorStatus.Saved);
      this.say('Anchor saved. Exit, take the headset off and on (or restart it), then reopen ?lab.');
    } catch (err) {
      this.fail(err);
    }
  }

  private async restoreAnchor(): Promise<void> {
    const handle = readHandle();
    if (!handle || !this.session) return;
    try {
      if (!this.session.restorePersistentAnchor) throw new Error('This browser cannot restore anchors.');
      this.setAnchorStatus(AnchorStatus.Restoring);
      this.anchor = await this.session.restorePersistentAnchor(handle);
      this.setAnchorStatus(AnchorStatus.Restored);
      this.say('Anchor restored. Is the orange marker on the same spot?');
    } catch (err) {
      this.fail(err);
    }
  }

  private async clearAnchor(): Promise<void> {
    const handle = readHandle();
    try {
      if (handle) await this.session?.deletePersistentAnchor?.(handle);
    } catch {
      /* already gone on the headset */
    }
    this.anchor?.delete();
    this.anchor = null;
    writeHandle(null);
    this.anchorMarker.object3D!.visible = false;
    this.setAnchorStatus(AnchorStatus.None);
    this.say('Anchor cleared.');
  }

  private setAnchorStatus(status: (typeof AnchorStatus)[keyof typeof AnchorStatus]): void {
    this.state.setValue(LabState, 'anchorStatus', status);
    const text: Record<string, string> = {
      none: 'Anchor: none saved',
      saving: 'Anchor: saving...',
      saved: 'Anchor: saved on this headset',
      restoring: 'Anchor: restoring...',
      restored: 'Anchor: restored from last session',
      failed: 'Anchor: failed (see below)',
    };
    this.ui.anchor?.setProperties({ text: text[status] });
  }

  private say(message: string): void {
    this.state.setValue(LabState, 'message', message);
    this.ui.message?.setProperties({ text: message });
  }

  private fail(err: unknown): void {
    this.setAnchorStatus(AnchorStatus.Failed);
    this.say(err instanceof Error ? err.message : String(err));
  }
}
