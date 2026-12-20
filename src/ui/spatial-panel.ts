import { interaction } from '../input/interaction-router.js';
import { reducedMotion } from './motion-preference.js';
import { settle } from '../core/edit-motion.js';
import { FLOATING_PANEL_IDS } from '../input/panel-pointer.js';
import { createSystem, Euler, Quaternion, Vector3, type UIKit, type UIKitMLAsset, type Object3D } from '@iwsdk/core';

const position = new Vector3(), viewer = new Vector3(), forward = new Vector3(), offset = new Vector3();
const rotation = new Quaternion(), yaw = new Euler(0, 0, 0, 'YXZ');
// The bottom-anchored left wrist dock is closer to the viewer than chat.
// Summon chat on the right to keep its composer and review controls reachable.
export const WORKSPACE_PLACEMENT = { distance: 0.92, elevation: 0.04, lateral: .42 };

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

const OPEN_SECONDS = .16;
const REST = { backgroundColor: '#9daea9', opacity: .72 };
const HELD = { backgroundColor: '#75f4cc', opacity: 1 };

interface FloatingPanel {
  object: Object3D;
  scale: Vector3;
  pill?: UIKit.Container | null;
  visible: boolean;
  held: boolean;
  elapsed: number;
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
      this.panels.push({ object, scale: object.scale.clone(), pill, visible: object.visible, held: false, elapsed: OPEN_SECONDS });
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
        p.elapsed = 0;
      }
      if (p.elapsed >= OPEN_SECONDS) continue;
      p.elapsed = !visible || held || reduced || dt <= 0 ? OPEN_SECONDS : Math.min(OPEN_SECONDS, p.elapsed + dt);
      const scale = .96 + .04 * settle(p.elapsed, OPEN_SECONDS);
      p.object.scale.copy(p.scale).multiplyScalar(scale);
    }
  }
}
