import { PALETTE } from './palette.js';
import { interaction } from '../input/interaction-router.js';
import { reducedMotion } from './motion-preference.js';
import { PanelReveal } from '../core/edit-motion.js';
import { FLOATING_PANEL_IDS } from '../input/panel-pointer.js';
import { createSystem, Euler, Quaternion, Vector3, type UIKit, type UIKitMLAsset, type Object3D } from '@iwsdk/core';

const position = new Vector3(), viewer = new Vector3(), forward = new Vector3(), offset = new Vector3();
const rotation = new Quaternion(), yaw = new Euler(0, 0, 0, 'YXZ');
// Nearly in front of you. Just enough to the right that an options card fits beside it, on the left, with
// both in view. The wrist dock is nearer than the window, so it is drawn and pressed first while raised.
export const WORKSPACE_PLACEMENT = { distance: 0.92, elevation: 0.04, lateral: .15 };

function heading(head: Object3D): void {
  head.getWorldQuaternion(rotation);
  yaw.setFromQuaternion(rotation, 'YXZ');
  forward.set(-Math.sin(yaw.y), 0, -Math.cos(yaw.y));
}

/** Spawn upright in the viewer's current horizontal heading. */
export function placePanelInFront(object: Object3D, head: Object3D, placement: { distance: number; elevation: number; lateral?:number }): void {
  head.getWorldPosition(viewer);
  heading(head);
  position.copy(viewer).addScaledVector(forward, placement.distance);
  position.y += placement.elevation;
  if(placement.lateral) { offset.set(Math.cos(yaw.y),0,-Math.sin(yaw.y));position.addScaledVector(offset,placement.lateral); }
  object.position.copy(position);
  object.parent?.worldToLocal(object.position);
  viewer.y = position.y;
  object.lookAt(viewer);
}

/** Whether a panel is too far away or outside the horizontal viewing cone. */
export function isPanelOutOfRange(object: Object3D, head: Object3D, maxDist = 1.5, maxAngleDeg = 60): boolean {
  object.getWorldPosition(position);
  head.getWorldPosition(viewer);
  offset.subVectors(position, viewer);
  if (offset.lengthSq() > maxDist * maxDist) return true;
  heading(head);
  offset.y = 0;
  if (offset.lengthSq() < 0.0001) return false;
  return forward.dot(offset.normalize()) < Math.cos(maxAngleDeg * Math.PI / 180);
}

/** Left behind: this far from you after you walked this far, once you have stopped walking. */
const LEFT_BEHIND_M = 1.7, WALKED_M = 1, WALKING_M_PER_S = .3, SETTLED_S = .4;

/**
 * Notices when you walked away from an open panel. Waits until you stop, so the panel does not chase you.
 * reset() while it is held: one you pushed far away by hand stays there until you walk.
 */
export class PanelCompanion {
  private readonly from = new Vector3();
  private readonly last = new Vector3(Infinity, 0, 0);
  private still = 0;

  reset(): void {
    this.last.x = Infinity;
    this.still = 0;
  }

  leftBehind(object: Object3D, head: Object3D, dt: number): boolean {
    head.getWorldPosition(viewer);
    if (this.last.x === Infinity) this.from.copy(viewer);
    const step = Math.hypot(viewer.x - this.last.x, viewer.z - this.last.z);
    this.last.copy(viewer);
    if (!(dt > 0)) return false;
    this.still = step / dt < WALKING_M_PER_S ? this.still + dt : 0;
    if (this.still < SETTLED_S || Math.hypot(viewer.x - this.from.x, viewer.z - this.from.z) < WALKED_M) return false;
    object.getWorldPosition(position);
    return Math.hypot(position.x - viewer.x, position.z - viewer.z) > LEFT_BEHIND_M;
  }
}

const REST = { backgroundColor: PALETTE.line, opacity: .72 };
const HELD = { backgroundColor: PALETTE.accent, opacity: 1 };

interface FloatingPanel {
  object: Object3D;
  scale: Vector3;
  pill?: UIKit.Container | null;
  visible: boolean;
  held: boolean;
  reveal: PanelReveal;
}

/** The native grab owns the pose. Settle immediately on grip, hide or reduced motion. */
export class FloatingPanelMotionSystem extends createSystem({}) {
  private readonly panels: FloatingPanel[] = [];

  init(): void {
    for (const id of FLOATING_PANEL_IDS) {
      const object = this.world.getSceneEntity(id)?.object3D;
      if (!object) continue;
      const pill = this.world.getSceneObject<UIKitMLAsset>(id)?.getElementById<UIKit.Container>(id + '-grab-pill');
      pill?.setProperties(REST);
      this.panels.push({ object, scale: object.scale.clone(), pill, visible: object.visible, held: false, reveal: new PanelReveal() });
    }
    this.cleanupFuncs.push(() => {
      for (const p of this.panels) p.object.scale.copy(p.scale);
      this.panels.length = 0;
    });
  }

  update(dt: number): void {
    const reduced = reducedMotion();
    for (const p of this.panels) {
      const visible = p.object.visible;
      const held = visible && interaction.gripPanel === p.object;
      if (held !== p.held) {
        p.held = held;
        p.pill?.setProperties(held ? HELD : REST);
      }
      if (visible !== p.visible) {
        p.visible = visible;
        p.reveal.start();
      }
      if (p.reveal.finished) continue;
      const scale = .96 + .04 * p.reveal.step(dt, !visible || held || reduced);
      p.object.scale.copy(p.scale).multiplyScalar(scale);
    }
  }
}
