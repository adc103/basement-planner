import { Euler, Quaternion, Vector3, type Object3D } from '@iwsdk/core';

const position = new Vector3(), viewer = new Vector3(), forward = new Vector3(), offset = new Vector3();
const rotation = new Quaternion(), yaw = new Euler(0, 0, 0, 'YXZ');
export const WORKSPACE_PLACEMENT = { distance: 0.92, elevation: 0.04 };

function heading(head: Object3D): void {
  head.getWorldQuaternion(rotation);
  yaw.setFromQuaternion(rotation, 'YXZ');
  forward.set(-Math.sin(yaw.y), 0, -Math.cos(yaw.y));
}

/** Spawn upright in the viewer's current horizontal heading. */
export function placePanelInFront(object: Object3D, head: Object3D, placement: { distance: number; elevation: number }): void {
  head.getWorldPosition(viewer);
  heading(head);
  position.copy(viewer).addScaledVector(forward, placement.distance);
  position.y += placement.elevation;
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
