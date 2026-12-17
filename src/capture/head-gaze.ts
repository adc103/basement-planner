import { Box3, Matrix4, Ray, Vector3, XRMesh, XRPlane, type Camera, type Entity } from '@iwsdk/core';
import { worldToPlan, type PlanTransform } from '../core/alignment.js';
import { INCH_M } from '../core/units.js';
import type { AIDetectedObject, AIPhotoSurfaceHit } from '../core/aiContext.js';
import { roomState } from '../app/plan-space.js';
import { spaceSetupView } from '../plan/space-setup.js';

type Depth = Pick<XRCPUDepthInformation,'getDepthInMeters'>;

const shell=/^(wall|wall_face|floor|ceiling|global|global_mesh|room)$/i;

// Sample the XR view only at capture. A mixed foreground/background edge
// cannot corroborate a scan. The RGB stream has no registered pixel mapping.
function depthPatch(depth:Depth, u:number, v:number): number | 'mixed' | undefined {
  if (!(u>.01 && u<.99 && v>.01 && v<.99)) return;
  try {
    const samples=[depth.getDepthInMeters(u,v),depth.getDepthInMeters(u-.006,v),
      depth.getDepthInMeters(u+.006,v),depth.getDepthInMeters(u,v-.006),depth.getDepthInMeters(u,v+.006)]
      .filter(n=>Number.isFinite(n) && n>0 && n<15).sort((a,b)=>a-b);
    if (!samples.length) return;
    const median=samples[Math.floor(samples.length/2)];
    if (samples.length<3 || samples.at(-1)!-samples[0]>Math.max(.08,median*.06)) return 'mixed';
    return median;
  } catch { return undefined; } // expired frame
}

/** Intersect the head center ray with the bounded polygons from Space Setup.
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
    return !this.bounds.isEmpty() && [this.bounds.min,this.bounds.max].every(p=>Number.isFinite(p.x+p.y+p.z)) && this.dimensions.x > 0 && this.dimensions.y > 0 && this.dimensions.z > 0 &&
      Number.isFinite(this.dimensions.x + this.dimensions.y + this.dimensions.z);
  }

  private sizeIn(matrix: Matrix4): [number, number, number] {
    const s=this.localDir.setFromMatrixScale(matrix);
    return [this.dimensions.x*s.x / INCH_M, this.dimensions.z*s.z / INCH_M, this.dimensions.y*s.y / INCH_M];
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
      const label=entity.getValue(XRMesh,'semanticLabel') || 'object';
      const size=this.sizeIn(object.matrixWorld);
      if (shell.test(label) || !size.every(n=>Number.isFinite(n) && n>0)) continue;
      objects.push({ label, center:[p.x,p.y,this.point.y / INCH_M], size });
      if (objects.length >= 64) break;
    }
    return objects;
  }

  hit(planes: Iterable<Entity>, origin: Vector3, direction: Vector3, transform: PlanTransform, meshes: Iterable<Entity> = [],
      depth?: Depth | null, eye?: Camera): AIPhotoSurfaceHit | null {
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
      if (meters > 0 && meters < best) {
        best = meters;
        this.bestPoint.copy(this.point);
        label = entity.getValue(XRMesh, 'semanticLabel') || 'object';
        size = this.sizeIn(object.matrixWorld);
      }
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
    let source: NonNullable<AIPhotoSurfaceHit['source']> = size ? 'scan-box' : 'scan-plane';
    let agreement: AIPhotoSurfaceHit['depthCheck']='unavailable';
    if (depth) {
      let u=.5,v=.5;
      if (eye) {
        // XR projection can be asymmetric. Project the head direction into
        // the eye whose depth data we sample, not into the video canvas.
        this.point.copy(direction).transformDirection(eye.matrixWorldInverse).applyMatrix4(eye.projectionMatrix);
        u=(1+this.point.x)/2;
        v=(1-this.point.y)/2;
      }
      const sample=depthPatch(depth,u,v);
      if (sample==='mixed') {
        agreement='mixed';
        size=undefined;
      } else if (sample!==undefined) {
        const conflict=best<15 && Math.abs(sample-best)>Math.max(.1,.08*best);
        agreement=conflict ? 'conflict' : best<15 ? 'consistent' : 'depth-only';
        if (conflict || best===15) {
          source='depth';
          best=sample;
          this.bestPoint.copy(origin).addScaledVector(direction,best);
          label=undefined;
          size=undefined;
        }
      }
    }
    if (best===15) return null;
    const p=worldToPlan(transform,this.bestPoint);
    if (!Number.isFinite(p.x+p.y+this.bestPoint.y)) return null;
    if (size && (!size.every(n=>Number.isFinite(n) && n>0) ||
        shell.test(label ?? ''))) size=undefined;
    return {kind:'surface',source,depthCheck:agreement,point:[p.x,p.y,this.bestPoint.y/INCH_M],distanceIn:best/INCH_M,
      ...(size ? {semanticLabel:label,objectSizeIn:size} : {})};
  }
}
