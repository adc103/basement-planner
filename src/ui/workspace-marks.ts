import type {Anchor as MarkPoint3} from '../core/aiSpatial.js';
import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  Quaternion,
  RingGeometry, Points, PointsMaterial,
  Vector3,
  type Entity,
} from '@iwsdk/core';
import type { XRInputManager } from '@iwsdk/core';
import { appContext } from '../app/context.js';
import { planSpace, roomState } from '../app/plan-space.js';
import { layerShown } from '../app/show-layers.js';
import { planToWorld, worldToPlan } from '../core/alignment.js';
import { resolveFixtureModel } from '../core/builtinModels.js';
import { pointMarkFromHit, type MarkPoint, type SpatialMark } from '../core/marks.js';
import { clampFloorMark, pickMarkTarget, type Ray3 } from '../core/pick.js';
import type { Fixture, Plan } from '../core/plan.js';
import { INCH_M } from '../core/units.js';
import { calibrationPatch, type Frame, type UV } from '../core/photo-measure.js';
import { MeasurementPreview } from './measurement-preview.js';
import { measurementPath } from '../core/measurement.js';
import { interaction } from '../input/interaction-router.js';
import { RightSelectTracker } from '../input/right-select.js';
import { surfaceProbe } from '../tools/surface-probe.js';
import { markStrokePositions } from './mark-stroke.js';
import { RibbonStroke } from './ribbon-stroke.js';

type PointMark = Extract<SpatialMark, { kind: 'point' }>;
type SurfaceHit = { p: Ray3['origin']; n: Ray3['dir'] };
/** A world-space ray: the right hand's, or the head's gaze. */
export type AimRay = { origin: Vector3; direction: Vector3 };

/**
 * Marks for Ask AI: points and traced areas on walls, floors and fixtures,
 * drawn in plan space and sent with the next request. Owns the marks, the
 * stroke being drawn, the reticle and their meshes.
 */
export class WorkspaceMarks {
  readonly marks: SpatialMark[] = [];
  private readonly rayOrigin = new Vector3();
  private readonly rayDirection = new Vector3();
  private readonly markRay = { origin: this.rayOrigin, dir: this.rayDirection };
  private markPlan?: Plan;
  private markBoxes = false;
  private markRects = false;
  private markSoffits = false;
  private hideRemoved = false;
  private readonly acceptsMarkFixture = (f: Fixture) => {
    if (this.hideRemoved && f.kind === 'real') {
      const regions = this.markPlan!.hiddenRegions;
      for (let i = 0; i < regions.length; i++) if (regions[i].fixtureId === f.id) return false;
    }
    return f.shape === 'rect'
      ? this.markRects && (this.markBoxes || !f.assetId || !resolveFixtureModel(this.markPlan!.models, f.assetId))
      : f.shape === 'box' && (f.category === 'soffit' ? this.markSoffits : this.markBoxes);
  };
  private subject: { kind: string; id: string } | null = null;
  private readonly hit = { p: new Vector3(), n: new Vector3() };
  private readonly tracker = new RightSelectTracker();
  private readonly path: MarkPoint[] = [];
  private readonly overlay = new Group();
  private readonly material = new MeshBasicMaterial({ color: 0x46e2bc, side: DoubleSide });
  private readonly savedStrokes = new Mesh(new BufferGeometry(), this.material);
  private readonly traceRibbon = new RibbonStroke(192);
  private readonly traceVectors = Array.from({ length: 192 }, () => new Vector3());
  private readonly tracePoints: Vector3[] = [];
  private readonly traceNormal = new Vector3();
  private readonly activeStroke = new Mesh(this.traceRibbon.geometry, this.material);
  private readonly reticle = new Mesh(new RingGeometry(0.035, 0.047, 32), this.material);
  private readonly reticleNormal = new Vector3();
  private readonly reticleZ = new Vector3(0, 0, 1);
  private readonly reticleQ = new Quaternion();
  private start: PointMark | null = null;
  private serial = 0;
  readonly preview=new MeasurementPreview();
  private cloud?:Points<BufferGeometry,PointsMaterial>;
  private until=0;
  private cloudEpoch=0;
  showCalibration(f:Frame,target:UV){
    this.clearCalibration();
    const patch=calibrationPatch(f,target);
    if(patch.length<5)return 0;
    const points:number[]=[];
    for(const p of patch)points.push(p.x*INCH_M,p.z*INCH_M,p.y*INCH_M);
    this.cloud=new Points(new BufferGeometry().setAttribute('position',new BufferAttribute(new Float32Array(points),3)),
      new PointsMaterial({color:0x58ffde,size:.008,depthWrite:false,transparent:true,opacity:.8}));
    this.cloudEpoch=f.epoch;
    this.until=performance.now()+1200;
    planSpace.add(this.cloud);
    return patch.length;
  }
  private clearCalibration(){
    if(!this.cloud)return;
    this.cloud.removeFromParent();this.cloud.geometry.dispose();this.cloud.material.dispose();this.cloud=undefined;
  }
  get hasRuler(){return this.preview.active;}
  setRuler(line?:{a:MarkPoint3;b:MarkPoint3}){
    this.preview.set(line?measurementPath([line.a,line.b]):undefined);
  }
  correctedSpan(){
    if(!this.preview.changed||this.preview.count!==1)return;
    const state=this.preview.context()!;
    return {a:state.points[0],b:state.points[1],adjusted:state.evidence.map(e=>e==='adjusted'),distanceIn:state.edges[0].distanceIn};
  }

  constructor() {
    this.overlay.name = 'AI spatial context';
    this.activeStroke.frustumCulled = false;
    this.savedStrokes.name = 'AI saved marks';
    this.activeStroke.name = 'AI active mark';
    this.savedStrokes.visible = this.activeStroke.visible = false;
    this.reticle.name = 'AI mark reticle';
    this.reticle.visible = false;
    this.reticle.frustumCulled = false;
    this.overlay.add(this.savedStrokes, this.activeStroke, this.reticle);
    planSpace.add(this.overlay);
  }

  dispose(): void {
    this.clearCalibration();
    this.preview.dispose();
    this.overlay.removeFromParent();
    this.savedStrokes.geometry.dispose();
    this.traceRibbon.dispose();
    this.reticle.geometry.dispose();
    this.material.dispose();
  }

  /** Marks show in the room while there are any, or one is being drawn. */
  show(visible: boolean): void {
    if(this.cloud){
      const remaining=this.until-performance.now();
      if(!visible||this.cloudEpoch!==roomState.alignmentEpoch||remaining<=0)this.clearCalibration();
      else this.cloud.material.opacity=.8*Math.min(1,remaining/450);
    }
    this.overlay.visible = visible && (this.marks.length > 0 || this.start !== null);
    this.reticle.visible = false;
  }

  /** The Mark tool was put away (or is paused for a request). */
  exit(): void {
    this.preview.exit();
    this.tracker.reset();
    this.clearTrace();
    this.reticle.visible = false;
  }

  /**
   * A point mark where a ray meets a surface now (Ask here: "here"): the
   * right ray by default. Returns the mark and subject, or null when the ray is on nothing.
   */
  markAtRay(app: Entity, ray: AimRay = interaction.ray) {
    const hit = this.surface(app, ray, true);
    if (!hit) return null;
    const mark = pointMarkFromHit(`mark-${++this.serial}`, appContext().transform, hit.p, hit.n);
    this.marks.push(mark);
    this.draw();
    return { mark, selection: this.subject };
  }

  /** Remove one mark by id (one Ask here added for its request). */
  remove(id: string): void {
    const i = this.marks.findIndex((m) => m.id === id);
    if (i < 0) return;
    this.marks.splice(i, 1);
    this.draw();
  }

  /** Remove the last mark (Clear mark). */
  pop(): void {
    this.marks.pop();
    this.draw();
  }

  /**
   * One frame of the Mark tool: aim, press to start, drag to trace, release
   * to keep. While a request or recording is busy nothing new starts.
   */
  update(app: Entity, input: XRInputManager, session: XRSession | null, busy: boolean): void {
    if(busy&&this.preview.dragging)this.preview.exit();
    this.activeStroke.visible = this.start !== null && interaction.roomPointerActive;
    if (!busy) {
      const select = input.getSelectState('right');
      const hit = interaction.roomPointerActive ? this.surface(app) : null;
      if (hit) {
        this.reticle.visible = this.overlay.visible = true;
        planSpace.worldToLocal(this.reticle.position.copy(hit.p));
        planSpace.getWorldQuaternion(this.reticleQ).invert();
        this.reticleNormal.copy(hit.n).applyQuaternion(this.reticleQ).normalize();
        this.reticle.position.addScaledVector(this.reticleNormal, 0.015);
        this.reticle.quaternion.setFromUnitVectors(this.reticleZ, this.reticleNormal);
      }
      const event = this.tracker.update(input, session, () => {
        if(this.preview.begin())return;
        this.path.length = 0;
        this.start = hit ? pointMarkFromHit(`mark-${++this.serial}`, appContext().transform, hit.p, hit.n) : null;
        if (this.start) {
          this.path.push([this.start.x, this.start.y, this.start.z]);
          this.drawTrace();
        }
      });
      if(this.preview.dragging){
        this.preview.adjust(!!event,event?.pressedUi??false);
        this.reticle.visible=false;
        return;
      }
      if (this.start && hit && this.path.length < 96 && select.active) this.samplePath(hit);
      if (event) {
        if (this.start && !event.pressedUi && interaction.roomPointerActive) {
          if (hit && this.path.length < 96) this.samplePath(hit);
          const s = this.start;
          this.marks.push(
            this.path.length < 3
              ? s
              : { id: s.id, surface: s.surface, kind: 'area', points: [...this.path], normal: s.normal! },
          );
          this.draw();
        }
        this.clearTrace();
      }
    } else if (this.start) this.clearTrace();
  }

  private surface(app: Entity, ray: AimRay = interaction.ray, asking = false): SurfaceHit | null {
    this.rayOrigin.copy(ray.origin);
    this.rayDirection.copy(ray.direction);
    const { session, transform } = appContext();
    const plan = session.review.effectivePlan(session.store.plan);
    this.markPlan = plan;
    this.markBoxes = layerShown(app, 'fixtures');
    this.markRects = layerShown(app, 'pictures');
    this.markSoffits = layerShown(app, 'ceilings');
    const planned = layerShown(app, 'planWalls');
    const start = asking ? null : this.start;
    // During a floor stroke, project the ray onto the original floor plane
    // and clip every segment at the nearest real/planned wall face.
    if (start?.surface === 'floor' && Math.abs(start.z) < 3) {
      const floorDistance = this.rayDirection.y < -0.0001 ? -this.rayOrigin.y / this.rayDirection.y : Infinity;
      if (floorDistance <= 0 || floorDistance > 15) return null;
      this.hit.p.copy(this.rayOrigin).addScaledVector(this.rayDirection, floorDistance);
      const raw = worldToPlan(transform, this.hit.p),
        last = this.path.at(-1);
      const radial = clampFloorMark(plan, start, raw, planned);
      const point = last ? clampFloorMark(plan, { x: last[0], y: last[1] }, radial, planned) : radial;
      const world = planToWorld(transform, point);
      this.hit.p.set(world.x, 0, world.z);
      this.hit.n.set(0, 1, 0);
      return this.hit;
    }
    this.hideRemoved = layerShown(app, 'hiddenRegions');
    const surface = pickMarkTarget(plan, transform, this.markRay, planned, this.acceptsMarkFixture);
    this.subject = null;
    // The hardware probe belongs to the right ray, never to head gaze.
    if (ray === interaction.ray && surfaceProbe.hit && (!surface || surfaceProbe.p.distanceTo(this.rayOrigin) < surface.distance - 0.015)) {
      this.hit.p.copy(surfaceProbe.p);
      this.hit.n.copy(surfaceProbe.n);
    } else if (surface) {
      if (asking) {
        if (surface.fixture) this.subject = { kind: 'fixture', id: surface.fixture.id };
        else if (surface.wall) this.subject = { kind: 'wall', id: surface.wall.id };
      }
      this.hit.p.copy(this.rayOrigin).addScaledVector(this.rayDirection, surface.distance);
      this.hit.n.copy(surface.normal);
    } else return null;
    if (this.hit.n.y > 0.5 && Math.abs(this.hit.p.y) < 0.0762) {
      const point = clampFloorMark(plan, worldToPlan(transform, this.rayOrigin), worldToPlan(transform, this.hit.p), planned);
      const world = planToWorld(transform, point);
      this.hit.p.set(world.x, 0, world.z);
    }
    return this.hit;
  }

  private samplePath(hit: SurfaceHit): void {
    const p = worldToPlan(appContext().transform, hit.p);
    const z = hit.p.y / INCH_M;
    const last = this.path.at(-1)!;
    if (Math.hypot(last[0] - p.x, last[1] - p.y, last[2] - z) < 2) return;
    const s = this.start!;
    const n = s.normal!;
    const off = (p.x - s.x) * n[0] + (p.y - s.y) * n[1] + (z - s.z) * n[2];
    if (Math.abs(off) < 3) {
      this.path.push([p.x - off * n[0], p.y - off * n[1], z - off * n[2]]);
      this.drawTrace();
    }
  }

  /** Redraw the finished marks. */
  draw(): void {
    this.setStroke(this.savedStrokes, markStrokePositions(this.marks));
  }

  private drawTrace(): void {
    const normal = this.start?.normal;
    if (!normal || !this.path.length) return;
    const n = this.traceNormal.set(normal[0], normal[2], normal[1]).normalize();
    const path = this.path;
    this.tracePoints.length = 0;
    if (path.length < 3) {
      for (const p of path) this.traceVertex(p[0], p[1], p[2], n);
    } else {
      const first = path[0]!;
      this.traceVertex(first[0], first[1], first[2], n);
      for (let i = 0; i < path.length - 1; i++) {
        const a = path[i]!,
          b = path[i + 1]!;
        const dx = b[0] - a[0],
          dy = b[1] - a[1],
          dz = b[2] - a[2];
        const distance = Math.hypot(dx, dy, dz),
          t = distance > 8 ? 2 / distance : 0.25;
        this.traceVertex(a[0] + dx * t, a[1] + dy * t, a[2] + dz * t, n);
        this.traceVertex(b[0] - dx * t, b[1] - dy * t, b[2] - dz * t, n);
      }
      const last = path[path.length - 1]!;
      this.traceVertex(last[0], last[1], last[2], n);
    }
    this.traceRibbon.reset();
    this.traceRibbon.append(this.tracePoints, 0.012, false, n);
    this.traceRibbon.finish();
    this.activeStroke.visible = true;
  }

  private traceVertex(x: number, y: number, z: number, normal: Vector3): void {
    const p = this.traceVectors[this.tracePoints.length]!;
    this.tracePoints.push(p.set(x, z, y).multiplyScalar(INCH_M).addScaledVector(normal, 0.014));
  }

  /** Forget every mark (a new plan, or a new conversation). */
  clear(): void {
    this.clearCalibration();
    this.setRuler();
    this.clearTrace();
    if (!this.marks.length) return;
    this.marks.length = 0;
    this.draw();
  }

  /** Drop the stroke being drawn, keeping finished marks. */
  clearTrace(): void {
    if (!this.start) return;
    this.start = null;
    this.path.length = 0;
    this.activeStroke.visible = false;
  }

  private setStroke(mesh: Mesh<BufferGeometry, MeshBasicMaterial>, positions: Float32Array): void {
    mesh.geometry.dispose();
    mesh.geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(positions, 3));
    mesh.visible = positions.length > 0;
  }
}
