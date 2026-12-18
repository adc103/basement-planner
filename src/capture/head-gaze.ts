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

// Some runtimes supply labelled table bounds without the bounded flag.
// Never interpret an unlabelled scene mesh as furniture.
export function readObjectBox(entity:Entity,box:Box3):boolean{
  if(!entity.object3D||(!entity.getValue(XRMesh,'isBounded3D')&&
    !/^table$/i.test(entity.getValue(XRMesh,'semanticLabel')||'')))return false;
  box.min.fromArray(entity.getVectorView(XRMesh,'min'));
  box.max.fromArray(entity.getVectorView(XRMesh,'max'));
  const a=box.min,b=box.max;
  return Number.isFinite(a.x+a.y+a.z+b.x+b.y+b.z)&&b.x>a.x&&b.y>a.y&&b.z>a.z;
}

type PlaneData={semanticLabel?:string;polygon?:readonly DOMPointReadOnly[]};
export function planeData(entity:Entity){
  return (entity.getValue(XRPlane,'_plane' as never)??entity.getValue(XRPlane,'plane' as never)) as unknown as PlaneData|undefined;
}
export function tableBounds(raw:PlaneData|undefined,box:Box3){
  if(!raw?.polygon||raw.polygon.length<3||!/^table$/i.test(raw.semanticLabel??''))return false;
  box.makeEmpty();
  for(let i=0;i<raw.polygon.length;i++){
    const p=raw.polygon[i];
    box.min.x=Math.min(box.min.x,p.x);box.min.z=Math.min(box.min.z,p.z);
    box.max.x=Math.max(box.max.x,p.x);box.max.z=Math.max(box.max.z,p.z);
  }
  box.min.y=-.003;box.max.y=.003;
  return box.max.x>box.min.x&&box.max.z>box.min.z&&Number.isFinite(box.max.x+box.min.x+box.max.z+box.min.z);
}

// Match the tracked point itself. A grazing ray from the eye can pass
// above a thin tabletop even when the hand hits its top.
export function touchedTable(planes:Iterable<Entity>,point:Vector3,box:Box3,inverse:Matrix4,local:Vector3){
  if(spaceSetupView.hidden)return;
  let best:Entity|undefined,error=.06;
  for(const entity of planes){
    const o=entity.object3D,raw=planeData(entity);
    if(!o||!tableBounds(raw,box))continue;
    o.updateWorldMatrix(true,false);
    local.copy(point).applyMatrix4(inverse.copy(o.matrixWorld).invert());
    const y=local.y;
    local.y=0;
    const polygon=raw!.polygon!;
    let inside=false;
    for(let i=0,j=polygon.length-1;i<polygon.length;j=i++){
      const a=polygon[i],b=polygon[j];
      if((a.z>local.z)!==(b.z>local.z)&&local.x<(b.x-a.x)*(local.z-a.z)/(b.z-a.z)+a.x)inside=!inside;
    }
    if(!inside||!Number.isFinite(y))continue;
    const d=local.applyMatrix4(o.matrixWorld).distanceTo(point);
    if(d<error){best=entity;error=d;}
  }
  return best;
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
    if(!readObjectBox(entity,this.bounds))return false;
    this.bounds.getSize(this.dimensions);
    return true;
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

  // The hardware probe can be on the table even when the head ray passes
  // above it. Only associate scan dimensions when the two surfaces coincide.
  pointed(planes:Iterable<Entity>,meshes:Iterable<Entity>,origin:Vector3,heading:Vector3,
    point:Vector3,transform:PlanTransform,epoch:number){
    if(!roomState.ready)return;
    const dir=point.clone().sub(origin);
    const d=dir.length();
    if(!(d>.05&&d<15))return;
    dir.normalize();
    const nearAim=dir.dot(heading)>.965;
    const p=worldToPlan(transform,point);
    const round=(v:number)=>Math.round(v*100)/100;
    const at:[number,number,number]=[round(p.x),round(p.y),round(point.y/INCH_M)];
    if(!at.every(Number.isFinite))return;
    const table=touchedTable(planes,point,this.bounds,this.inverse,this.point);
    if(table&&tableBounds(planeData(table),this.bounds)){
      this.bounds.getSize(this.dimensions);
      const [w,b]=this.sizeIn(table.object3D!.matrixWorld);
      if(w>0&&b>0&&Number.isFinite(w+b)){
        const scan:AIPhotoSurfaceHit={kind:'surface',point:at,distanceIn:round(d/INCH_M),source:'scan-plane',
          semanticLabel:'table',surfaceSizeIn:[round(w),round(b)],depthCheck:'unavailable'};
        return {point:at,epoch,nearAim,scan};
      }
    }
    const hit=this.hit(planes,origin,dir,transform,meshes);
    const scan=hit&&Math.abs(hit.distanceIn*INCH_M-d)<.08&&(hit.objectSizeIn||hit.surfaceSizeIn)?hit:undefined;
    return {point:at,epoch,nearAim,scan};
  }

  hit(planes: Iterable<Entity>, origin: Vector3, direction: Vector3, transform: PlanTransform, meshes: Iterable<Entity> = [],
      depth?: Depth | null, eye?: Camera): AIPhotoSurfaceHit | null {
    // Grounding needs a trustworthy room-to-plan transform, not visible
    // wall outlines. The hidden flag is an emulator hook for missing scan data.
    if (!roomState.ready) return null;
    let best = 15;
    let top:[number,number]|undefined;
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
      const raw=planeData(entity);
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
      if(meters<best){
        if(size&&label?.toLowerCase()==='table'&&raw?.semanticLabel?.toLowerCase()==='table'&&best-meters<.025)continue;
        best=meters;this.bestPoint.copy(this.point);label=undefined;size=undefined;top=undefined;
        if(tableBounds(raw,this.bounds)){
          this.bounds.getSize(this.dimensions);
          const [width,depth]=this.sizeIn(object.matrixWorld);
          if(width>0&&depth>0&&Number.isFinite(width+depth))top=[width,depth];
        }
      }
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
      ...(top&&source==='scan-plane'&&agreement!=='mixed'?{semanticLabel:'table',surfaceSizeIn:top}:{}),
      ...(size ? {semanticLabel:label,objectSizeIn:size} : {})};
  }
}
