import { Matrix4, Vector3, XRPlane, type Entity } from '@iwsdk/core';
import { worldToPlan, type PlanTransform } from '../core/alignment.js';
import { INCH_M } from '../core/units.js';
import type { AIPhotoSurfaceHit } from '../core/aiContext.js';
import { roomState } from '../app/plan-space.js';
import { spaceSetupView } from '../plan/space-setup.js';

/** Intersect the camera center ray with the bounded polygons from Space Setup.
 * No right-hand hit-test is used. XR plane polygons live in local X/Z. */
export class HeadGazeSurfaces {
  private readonly inverse = new Matrix4();
  private readonly localOrigin = new Vector3();
  private readonly localDir = new Vector3();
  private readonly point = new Vector3();
  private readonly bestPoint = new Vector3();

  hit(planes: Iterable<Entity>, origin: Vector3, direction: Vector3, transform: PlanTransform): AIPhotoSurfaceHit | null {
    // Grounding needs a trustworthy room-to-plan transform, not visible
    // wall outlines. The hidden flag is an emulator hook for missing scan data.
    if (!roomState.ready || spaceSetupView.hidden) return null;
    let best = 15;
    for (const entity of planes) {
      const raw = (entity.getValue(XRPlane, '_plane' as never) ?? entity.getValue(XRPlane, 'plane' as never)) as unknown as { polygon?: DOMPointReadOnly[] } | undefined;
      const polygon = raw?.polygon;
      const object = entity.object3D;
      if (!object || !polygon || polygon.length < 3) continue;
      object.updateMatrixWorld(true);
      this.inverse.copy(object.matrixWorld).invert();
      this.localOrigin.copy(origin).applyMatrix4(this.inverse);
      this.localDir.copy(direction).transformDirection(this.inverse);
      if (Math.abs(this.localDir.y) < 1e-6) continue;
      const distance = -this.localOrigin.y / this.localDir.y;
      if (distance < 0) continue;
      this.point.copy(this.localOrigin).addScaledVector(this.localDir, distance);
      let inside = false;
      for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const a = polygon[i]!, b = polygon[j]!;
        if ((a.z > this.point.z) !== (b.z > this.point.z) &&
            this.point.x < (b.x-a.x)*(this.point.z-a.z)/(b.z-a.z)+a.x) inside = !inside;
      }
      if (!inside) continue;
      this.point.applyMatrix4(object.matrixWorld);
      const meters = this.point.distanceTo(origin);
      if (meters < best) { best = meters; this.bestPoint.copy(this.point); }
    }
    if (best === 15) return null;
    const p = worldToPlan(transform, this.bestPoint);
    return { kind: 'surface', point: [p.x, p.y, this.bestPoint.y / INCH_M], distanceIn: best / INCH_M };
  }
}
