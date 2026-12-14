import {
  createSystem,
  Euler,
  InputComponent,
  Quaternion,
  Vector3,
  type Object3D,
  type UIKit,
  type UIKitMLAsset,
} from '@iwsdk/core';
import { interaction } from './interaction-router.js';

export function stickAxis(value: number, deadzone = 0.18): number {
  return Math.abs(value) <= deadzone ? 0 : (Math.sign(value) * (Math.abs(value) - deadzone)) / (1 - deadzone);
}

/** Add a persistent depth offset to the SDK's native translation, without
 * accumulating that offset again when the controller hasn't moved. */
export class PanelGripPose {
  private panel: Object3D | null = null;
  private readonly raw = new Vector3();
  private readonly current = new Vector3();
  private readonly applied = new Vector3();
  private readonly axis = new Vector3();
  private readonly local = new Vector3();
  private readonly angles = new Euler(0, 0, 0, 'YXZ');
  private readonly orientation = new Quaternion();
  private readonly parentRotation = new Quaternion();
  private offset = 0;
  private yaw = 0;
  private pitch = 0;

  move(panel: Object3D, head: Vector3, stick: number, delta: number): void {
    panel.getWorldPosition(this.current);
    if (this.panel !== panel) {
      this.finish();
      this.panel = panel;
      this.raw.copy(this.current);
      this.offset = 0;
    } else if (this.current.distanceToSquared(this.applied) > 1e-12) {
      this.raw.copy(this.current);
    }
    this.axis.copy(this.raw).sub(head);
    const distance = this.axis.length();
    if (distance > 1e-6) this.axis.divideScalar(distance);
    else this.axis.set(0, 0, -1);
    // Forward stick pushes away; back pulls toward the viewer.
    const depth = Math.max(0.45, Math.min(2.5, distance + this.offset - stick * Math.min(delta, 0.1) * 0.9));
    this.offset = depth - distance;
    this.applied.copy(head).addScaledVector(this.axis, depth);
    this.place(panel);
    const dx = head.x - this.applied.x,
      dz = head.z - this.applied.z;
    if (dx * dx + dz * dz > 1e-10) this.yaw = Math.atan2(dx, dz);
    const limit = (Math.PI * 25) / 180;
    this.pitch = Math.max(-limit, Math.min(limit, Math.atan2(this.applied.y - head.y, Math.hypot(dx, dz))));
    this.face(panel);
    panel.updateMatrixWorld(true);
  }
  private face(panel: Object3D): void {
    this.orientation.setFromEuler(this.angles.set(this.pitch, this.yaw, 0));
    if (panel.parent) this.orientation.premultiply(panel.parent.getWorldQuaternion(this.parentRotation).invert());
    panel.quaternion.copy(this.orientation);
  }
  private place(panel: Object3D): void {
    this.local.copy(this.applied);
    panel.parent?.worldToLocal(this.local);
    panel.position.copy(this.local);
  }
  finish(): void {
    // The SDK may write one final raw pose as the squeeze ends. Retain the
    // last depth-adjusted position and upright yaw and pitch rather than jumping back
    // to the SDK's original rotation on release. Recompute the local pose
    // against the current parent in case the SDK reparented the panel.
    if (this.panel?.visible) {
      this.place(this.panel);
      this.face(this.panel);
      this.panel.updateMatrixWorld(true);
    }
    this.panel = null;
    this.offset = 0;
  }
}

/** Panel manipulation and scrolling share the router's priority. Object edits
 * keep their existing transactional plan operations in EditToolsSystem. */
export class ManipulationSystem extends createSystem({}) {
  private thread?: UIKit.Container | null;
  private readonly pose = new PanelGripPose();
  private readonly head = new Vector3();
  private readonly scrollA: [number, number] = [0, 0];
  private readonly scrollB: [number, number] = [0, 0];

  init(): void {
    this.thread = this.world.getSceneObject<UIKitMLAsset>('workspace')?.getElementById<UIKit.Container>('ai-thread');
    this.cleanupFuncs.push(() => this.pose.finish());
  }

  update(delta: number): void {
    const hand = interaction.gripHand,
      panel = interaction.gripPanel;
    if (hand && panel) {
      const y = stickAxis(this.input.xr.gamepads[hand]?.getAxesValues(InputComponent.Thumbstick)?.y ?? 0);
      this.player.head.getWorldPosition(this.head);
      this.pose.move(panel, this.head, y, delta);
      return;
    }
    this.pose.finish();
    if (interaction.hoveredPanel !== 'workspace' || interaction.objectDrag || !this.thread) return;
    const y = stickAxis(this.input.xr.gamepads.right?.getAxesValues(InputComponent.Thumbstick)?.y ?? 0);
    if (!y) return;
    const current = this.thread.scrollPosition.peek(),
      position = current[1];
    const next = Math.max(0, Math.min(this.thread.maxScrollPosition.peek()[1] ?? 0, position + y * delta * 520));
    if (next !== position) {
      const buffer = current === this.scrollA ? this.scrollB : this.scrollA;
      buffer[0] = current[0];
      buffer[1] = next;
      this.thread.scrollPosition.value = buffer;
    }
  }
}
