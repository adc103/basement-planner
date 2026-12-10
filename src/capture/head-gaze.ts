import { Box3, Matrix4, Ray, Vector3, XRMesh, XRPlane, type Entity } from '@iwsdk/core';
import { worldToPlan, type PlanTransform } from '../core/alignment.js';
import { INCH_M } from '../core/units.js';
import type { AIDetectedObject, AIPhotoSurfaceHit } from '../core/aiContext.js';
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

  private readonly bounds = new Box3();
  private readonly ray = new Ray();
  private readonly dimensions = new Vector3();

  private bounded(entity: Entity): boolean {
    if (!entity.getValue(XRMesh, 'isBounded3D') || !entity.object3D) return false;
    this.bounds.min.fromArray(entity.getVectorView(XRMesh, 'min'));
    this.bounds.max.fromArray(entity.getVectorView(XRMesh, 'max'));
    this.dimensions.fromArray(entity.getVectorView(XRMesh, 'dimensions'));
    return !this.bounds.isEmpty() && this.dimensions.x > 0 && this.dimensions.y > 0 && this.dimensions.z > 0 &&
      Number.isFinite(this.dimensions.x + this.dimensions.y + this.dimensions.z);
  }

  private sizeIn(): [number, number, number] {
    return [this.dimensions.x / INCH_M, this.dimensions.z / INCH_M, this.dimensions.y / INCH_M];
  }

  /** Snapshot bounded physical objects only when sending a request (not every frame). */
  detectedObjects(meshes: Iterable<Entity>, transform: PlanTransform): AIDetectedObject[] {
    const objects: AIDetectedObject[] = [];
    if (!roomState.ready || spaceSetupView.hidden) return objects;
    for (const entity of meshes) {
      if (!this.bounded(entity)) continue;
      const object = entity.object3D!;
      object.updateWorldMatrix(true, false);
      this.bounds.getCenter(this.point).applyMatrix4(object.matrixWorld);
      const p = worldToPlan(transform, this.point);
      if (!Number.isFinite(p.x + p.y + this.point.y)) continue;
      objects.push({ label: entity.getValue(XRMesh, 'semanticLabel') || 'object',
        center: [p.x, p.y, this.point.y / INCH_M], size: this.sizeIn() });
      if (objects.length >= 64) break;
    }
    return objects;
  }

  hit(planes: Iterable<Entity>, origin: Vector3, direction: Vector3, transform: PlanTransform, meshes: Iterable<Entity> = [],
      depth?: Pick<XRCPUDepthInformation, 'getDepthInMeters'> | null): AIPhotoSurfaceHit | null {
    // Grounding needs a trustworthy room-to-plan transform, not visible
    // wall outlines. The hidden flag is an emulator hook for missing scan data.
    if (!roomState.ready) return null;
    let best = 15;
    let label: string | undefined;
    let size: [number, number, number] | undefined;
    if (!spaceSetupView.hidden) for (const entity of meshes) {
      if (!this.bounded(entity)) continue;
      const object = entity.object3D!;
      object.updateWorldMatrix(true, false);
      this.inverse.copy(object.matrixWorld).invert();
      this.ray.origin.copy(origin).applyMatrix4(this.inverse);
      this.ray.direction.copy(direction).transformDirection(this.inverse);
      if (!this.ray.intersectBox(this.bounds, this.point)) continue;
      this.point.applyMatrix4(object.matrixWorld);
      const meters = this.point.distanceTo(origin);
      if (meters < best) {
        best = meters;
        this.bestPoint.copy(this.point);
        label = entity.getValue(XRMesh, 'semanticLabel') || 'object';
        size = this.sizeIn();
      }
    }
    // Depth can report an unscanned object in front of a recorded plane.
    // A bounded mesh hit carries its own dimensions, so keep it when present.
    if (!size && depth) {
      try {
        const meters = depth.getDepthInMeters(0.5, 0.5);
        if (Number.isFinite(meters) && meters > 0 && meters < best) {
          best = meters;
          this.bestPoint.copy(origin).addScaledVector(direction, meters);
        }
      } catch { /* depth can become invalid when the XR frame expires */ }
    }
    if (!spaceSetupView.hidden) for (const entity of planes) {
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
      if (meters < best) { best = meters; this.bestPoint.copy(this.point); label = undefined; size = undefined; }
    }
    if (best === 15) return null;
    const p = worldToPlan(transform, this.bestPoint);
    return { kind: 'surface', point: [p.x, p.y, this.bestPoint.y / INCH_M], distanceIn: best / INCH_M,
      ...(size ? { semanticLabel: label, objectSizeIn: size } : {}) };
  }
}
