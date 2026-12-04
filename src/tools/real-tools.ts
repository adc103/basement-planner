import { uiFocus } from '../ui/ui-focus.js';
import {
  BufferAttribute,
  BufferGeometry,
  createSystem,
  EnvironmentRaycastTarget,
  Group,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  Pressed,
  Quaternion,
  RaycastSpace,
  SphereGeometry,
  Vector3,
  VisibilityState,
  type Entity,
  type Sprite,
} from '@iwsdk/core';
import { appContext } from '../app/context.js';
import { AppState, Tool } from '../app-state-component.js';
import { planToWorld, worldToPlan } from '../core/alignment.js';
import { distToSegment, type Vec2 } from '../core/geom2d.js';
import { SOFFIT_WIDTH_IN } from '../core/ceiling.js';
import { surfaceProbe } from './surface-probe.js';
import { addMarker, addMeasure, addSoffitAlong, setJoistHeight, addWallBetween, deleteMarker, deleteMeasure, findNodeNear, placeDoorBetween, wallEnds } from '../core/ops.js';
import { pickWall, raySegmentMiss, type Ray3 } from '../core/pick.js';
import { MARKER_TYPES, type Marker } from '../core/plan.js';
import { MARKER_INFO } from '../core/plan2d.js';
import { formatLength, INCH_M, mToIn } from '../core/units.js';
import { RightSelectTracker } from '../input/right-select.js';
import { disposeTextSprite, makeTextSprite } from '../ui/text-sprite.js';
import { setPositions } from '../ui/dynamic-geometry.js';

class DoorError extends Error {}

interface SurfaceHit {
  /** Room meters. */
  p: Vector3;
  /** Surface normal, room space. */
  n: Vector3;
}

/** Real-wall ends within this distance of an existing corner join it, inches. */
const CORNER_JOIN_IN = 6;
/** A real door's jamb points must be within this distance of a wall's centerline, inches. */
const DOOR_WALL_TOL_IN = 12;
/** Pinching within this distance of a saved measurement line removes it, meters. */
const MEASURE_HIT_M = 0.05;
const DOOR_HEIGHT = 80;
/** Standard mounting heights for wall pins, inches to the center. */
const PIN_HEIGHT: Partial<Record<Marker['type'], number>> = { outlet: 12, switch: 48, panel: 54 };
/** Pinching within this distance of a pin removes it, meters. */
const PIN_HIT_M = 0.1;

/**
 * Tools that aim at real surfaces through WebXR hit-test (the right ray
 * landing on walls and floors the headset knows about):
 * - Real wall: pinch two spots on a real wall's face; a real wall is added
 *   behind that face, its ends joined to nearby corners.
 * - Real door: pinch the wall face just left and right of a real doorway;
 *   a real door of that width is added to the wall.
 * - Measure: pinch two points; the distance is saved and shown.
 * Saved measurements are drawn whatever tool is active.
 */
export class RealToolsSystem extends createSystem({
  app: { required: [AppState] },
  pressed: { required: [Pressed] },
}) {
  private reticle!: Entity;
  private select = new RightSelectTracker();
  private picks: SurfaceHit[] = [];
  private pending: SurfaceHit | null = null;
  private targeting = false;
  private dots!: Group;
  private dotGeo!: SphereGeometry;
  private dotMat!: MeshBasicMaterial;
  private live!: LineSegments;
  private liveLabel: Sprite | null = null;
  private liveText = '';
  private measureLines!: LineSegments;
  private measureLabels: Sprite[] = [];
  private pins!: Group;
  private pinsKey = '';
  private pinGeo!: SphereGeometry;
  private pinMats = new Map<string, MeshBasicMaterial>();
  private measuresKey = '';
  private tmp = new Vector3();
  private ray: Ray3 = { origin: { x: 0, y: 0, z: 0 }, dir: { x: 0, y: 0, z: -1 } };
  private q = new Quaternion();
  /** Where the ray meets a wall in the plan, when that is nearer than any real surface. */
  private wallPoint: SurfaceHit | null = null;
  private wallDot!: Mesh;
  private reticleMat!: MeshBasicMaterial;
  private pendingMeasure: string | null = null;

  init(): void {
    this.reticleMat = new MeshBasicMaterial({ color: 0x22d3ee, depthTest: false, transparent: true });
    const mesh = new Mesh(new SphereGeometry(0.012, 16, 12), this.reticleMat);
    mesh.renderOrder = 25;
    mesh.name = 'SurfaceReticle';
    mesh.visible = false;
    this.reticle = this.world.createTransformEntity(mesh);

    this.wallDot = new Mesh(
      new SphereGeometry(0.014, 16, 12),
      new MeshBasicMaterial({ color: 0xfacc15, depthTest: false, transparent: true }),
    );
    this.wallDot.renderOrder = 26;
    this.wallDot.name = 'PlanWallReticle';
    this.wallDot.visible = false;
    this.world.createTransformEntity(this.wallDot);

    this.dotGeo = new SphereGeometry(0.01, 12, 8);
    this.dotMat = new MeshBasicMaterial({ color: 0xfacc15, depthTest: false, transparent: true });
    this.dots = new Group();
    this.dots.name = 'RealToolPicks';
    this.world.createTransformEntity(this.dots);

    const lineMat = new LineBasicMaterial({ color: 0xfacc15, depthTest: false, transparent: true });
    this.live = new LineSegments(new BufferGeometry(), lineMat);
    this.live.frustumCulled = false;
    this.live.renderOrder = 24;
    this.live.visible = false;
    this.world.createTransformEntity(this.live);

    this.pins = new Group();
    this.pins.name = 'Pins';
    this.world.createTransformEntity(this.pins);
    this.pinGeo = new SphereGeometry(0.03, 16, 12);

    this.measureLines = new LineSegments(new BufferGeometry(), new LineBasicMaterial({ color: 0xfacc15 }));
    this.measureLines.name = 'Measures';
    this.measureLines.frustumCulled = false;
    this.world.createTransformEntity(this.measureLines);
  }

  update(): void {
    const app = this.queries.app.entities.values().next().value;
    if (!app) return;
    this.drawMeasures();
    this.drawPins();
    const tool = app.getValue(AppState, 'tool');
    const inXR = this.world.visibilityState.peek() !== VisibilityState.NonImmersive;
    const active = inXR && (tool === Tool.RealWall || tool === Tool.RealDoor || tool === Tool.Measure || tool === Tool.Pins || tool === Tool.Ceiling || tool === Tool.Soffit);
    // Aligning a scan and X-ray only need the hit-test: it reads surfaceProbe.
    const probing = inXR && (tool === Tool.Scan || tool === Tool.Xray);
    this.setTargeting(active || probing);
    surfaceProbe.hit = false;
    if (probing) {
      if (this.reticle.getValue(EnvironmentRaycastTarget, 'xrHitTestResult') != null) {
        const h = this.currentHit();
        surfaceProbe.hit = true;
        surfaceProbe.p.copy(h.p);
        surfaceProbe.n.copy(h.n);
      }
      return;
    }
    if (!active) {
      this.clearPicks();
      return;
    }

    const envHit = this.reticle.getValue(EnvironmentRaycastTarget, 'xrHitTestResult') != null;
    this.updateRay();
    // Planned and traced walls count as surfaces too (not for Real wall,
    // which traces the real room).
    this.wallPoint = tool === Tool.RealWall || tool === Tool.Ceiling || tool === Tool.Soffit ? null : this.planWallHit(envHit);
    // Pointing at a panel: hide the dots and previews (the hit-test still runs).
    const onPanel = uiFocus.onPanel;
    this.reticleMat.visible = !onPanel;
    this.wallDot.visible = this.wallPoint !== null && !onPanel;
    if (this.wallPoint) this.wallDot.position.copy(this.wallPoint.p);
    const hitting = (envHit || this.wallPoint !== null) && !onPanel;
    const ev = this.select.update(this.input.xr, this.queries.pressed.entities.size, this.world.renderer.xr.getSession(), () => {
      this.pending = this.wallPoint ?? (envHit ? this.currentHit() : null);
      this.pendingMeasure = tool === Tool.Measure && !this.picks.length ? this.measureUnderRay() : null;
    });
    if (ev && !ev.pressedUi) this.pick(app, tool);
    this.drawLive(hitting, tool);
  }

  private setTargeting(on: boolean): void {
    if (on === this.targeting) return;
    this.targeting = on;
    if (on) this.reticle.addComponent(EnvironmentRaycastTarget, { space: RaycastSpace.Right });
    else if (this.reticle.hasComponent(EnvironmentRaycastTarget)) this.reticle.removeComponent(EnvironmentRaycastTarget);
    if (!on) {
      this.reticle.object3D!.visible = false;
      this.wallDot.visible = false;
    }
  }

  private updateRay(): void {
    const space = this.player.raySpaces.right;
    space.getWorldPosition(this.tmp);
    space.getWorldQuaternion(this.q);
    this.ray.origin.x = this.tmp.x;
    this.ray.origin.y = this.tmp.y;
    this.ray.origin.z = this.tmp.z;
    this.tmp.set(0, 0, -1).applyQuaternion(this.q);
    this.ray.dir.x = this.tmp.x;
    this.ray.dir.y = this.tmp.y;
    this.ray.dir.z = this.tmp.z;
  }

  /** The plan wall the ray hits, if nearer than the real surface (or there is none). */
  private planWallHit(envHit: boolean): SurfaceHit | null {
    const { session, transform } = appContext();
    const plan = session.store.plan;
    const hit = pickWall(plan, transform, this.ray, 15);
    if (!hit) return null;
    const r = this.ray;
    if (envHit) {
      const e = this.reticle.object3D!.position;
      const envDist = Math.hypot(e.x - r.origin.x, e.y - r.origin.y, e.z - r.origin.z);
      if (envDist < hit.distance - 0.02) return null;
    }
    const p = new Vector3(r.origin.x + r.dir.x * hit.distance, r.origin.y + r.dir.y * hit.distance, r.origin.z + r.dir.z * hit.distance);
    const { a, b } = wallEnds(plan, hit.wall);
    const wa = planToWorld(transform, a);
    const wb = planToWorld(transform, b);
    const n = new Vector3(-(wb.z - wa.z), 0, wb.x - wa.x).normalize();
    if (n.x * r.dir.x + n.z * r.dir.z > 0) n.negate();
    return { p, n };
  }

  /** The saved measurement the ray passes closest to, within reach. */
  private measureUnderRay(): string | null {
    const { session, transform } = appContext();
    let best: { id: string; miss: number } | null = null;
    for (const m of session.store.plan.measures) {
      const a = planToWorld(transform, m.a);
      const b = planToWorld(transform, m.b);
      const { miss } = raySegmentMiss(this.ray, { x: a.x, y: m.a.z * INCH_M, z: a.z }, { x: b.x, y: m.b.z * INCH_M, z: b.z });
      if (miss < MEASURE_HIT_M && (!best || miss < best.miss)) best = { id: m.id, miss };
    }
    return best?.id ?? null;
  }

  /** Reticle position and surface normal (the hit pose's +Y axis). */
  private currentHit(): SurfaceHit {
    const obj = this.reticle.object3D!;
    const p = new Vector3();
    obj.getWorldPosition(p);
    const n = new Vector3(0, 1, 0).applyQuaternion(obj.getWorldQuaternion(obj.quaternion.clone()));
    return { p, n };
  }

  private pick(app: Entity, tool: string): void {
    const hit = this.pending;
    this.pending = null;
    const measureId = this.pendingMeasure;
    this.pendingMeasure = null;
    if (measureId) {
      appContext().session.store.edit('Remove measurement', (d) => deleteMeasure(d, measureId));
      return this.say(app, 'Measurement removed.');
    }
    if (!hit) return this.say(app, 'Aim at a real surface: the dot shows where the ray lands.');
    if (tool === Tool.Pins) return this.placePin(app, hit);
    if (tool === Tool.Ceiling) return this.setCeiling(app, hit);
    if (tool === Tool.Soffit && hit.n.y > -0.5) return this.say(app, 'Aim at the underside of the duct or beam (the dot should be on its bottom face).');
    const vertical = Math.abs(hit.n.y) < 0.5;
    if (tool !== Tool.Measure && tool !== Tool.Soffit && !vertical) return this.say(app, 'That is a floor or ceiling. Aim at the wall itself.');
    this.picks.push(hit);
    const dot = new Mesh(this.dotGeo, this.dotMat);
    dot.position.copy(hit.p);
    dot.renderOrder = 25;
    this.dots.add(dot);
    if (this.picks.length < 2) {
      const next = {
        [Tool.RealWall]: 'Now pinch the same wall near its other end.',
        [Tool.RealDoor]: 'Now pinch the wall just past the other side of the doorway.',
        [Tool.Measure]: 'Now pinch the second point.',
        [Tool.Soffit]: 'Now pinch its underside near the other end.',
      }[tool as 'realwall' | 'realdoor' | 'measure' | 'soffit'];
      return this.say(app, next);
    }
    const [a, b] = this.picks;
    this.clearPicks();
    if (tool === Tool.RealWall) this.addRealWall(app, a, b);
    else if (tool === Tool.RealDoor) this.addRealDoor(app, a, b);
    else if (tool === Tool.Soffit) this.addSoffit(app, a, b);
    else this.addMeasureLine(app, a, b);
  }

  /** Ceiling tool: the joist underside you pointed at becomes the structure height. */
  private setCeiling(app: Entity, hit: SurfaceHit): void {
    if (hit.n.y > -0.5) return this.say(app, 'Aim up at the bottom of a joist (the dot should be on a surface facing down).');
    const h = Math.round(mToIn(hit.p.y) * 4) / 4;
    appContext().session.store.edit('Measure ceiling', (d) => setJoistHeight(d, h));
    this.say(app, `Joists at ${formatLength(h)}. New walls now go up to them. Pick each room's ceiling in its panel.`);
  }

  /** Soffit tool: two points on a duct or beam's underside make a box around it. */
  private addSoffit(app: Entity, a: SurfaceHit, b: SurfaceHit): void {
    const { session, transform } = appContext();
    const pa = worldToPlan(transform, { x: a.p.x, z: a.p.z });
    const pb = worldToPlan(transform, { x: b.p.x, z: b.p.z });
    const bottom = Math.round(mToIn(Math.min(a.p.y, b.p.y)) * 4) / 4;
    let id: string | null = null;
    session.store.edit('Add soffit', (d) => {
      id = addSoffitAlong(d, pa, pb, SOFFIT_WIDTH_IN, bottom);
    });
    if (!id) return this.say(app, 'Those points are too close. Pinch near each end of the duct.');
    this.say(app, `Soffit added: ${formatLength(Math.hypot(pb.x - pa.x, pb.y - pa.y))} long, ${formatLength(bottom)} off the floor. Select it to change its width.`);
  }

  private addRealWall(app: Entity, a: SurfaceHit, b: SurfaceHit): void {
    const { session, transform } = appContext();
    const { store } = session;
    const plan = store.plan;
    const thickness = plan.settings.captureThickness;
    // The wall body sits behind the face you pointed at.
    const nx = a.n.x + b.n.x;
    const nz = a.n.z + b.n.z;
    const nl = Math.hypot(nx, nz) || 1;
    const back = (thickness / 2) * INCH_M;
    const toPlan = (h: SurfaceHit): Vec2 => {
      const p = worldToPlan(transform, { x: h.p.x - (nx / nl) * back, z: h.p.z - (nz / nl) * back });
      const near = findNodeNear(plan, p, CORNER_JOIN_IN);
      return near ? { x: near.x, y: near.y } : p;
    };
    const pa = toPlan(a);
    const pb = toPlan(b);
    const length = Math.hypot(pb.x - pa.x, pb.y - pa.y);
    if (length < 6) return this.say(app, 'Those points are too close. Pinch near both ends of the wall.');
    const id = store.edit('Add real wall', (d) =>
      addWallBetween(d, pa, pb, { height: plan.settings.wallHeight, thickness, kind: 'existing', source: 'capture' }),
    );
    this.say(app, id ? `Real wall added: ${formatLength(length)}.` : 'That wall is already in the plan.');
  }

  private addRealDoor(app: Entity, a: SurfaceHit, b: SurfaceHit): void {
    const { session, transform } = appContext();
    const pa = worldToPlan(transform, { x: a.p.x, z: a.p.z });
    const pb = worldToPlan(transform, { x: b.p.x, z: b.p.z });
    // Throwing out of the edit discards any wall stretching when the door fails.
    try {
      session.store.edit('Add real door', (d) => {
        const r = placeDoorBetween(d, pa, pb, { type: 'door', height: DOOR_HEIGHT, kind: 'existing', evidence: 'measured' }, DOOR_WALL_TOL_IN);
        if ('error' in r) throw new DoorError(r.error);
      });
    } catch (err) {
      if (err instanceof DoorError) return this.say(app, err.message);
      throw err;
    }
    this.say(app, `Real door added: ${formatLength(Math.round(Math.hypot(pb.x - pa.x, pb.y - pa.y)))} wide.`);
  }

  private addMeasureLine(app: Entity, a: SurfaceHit, b: SurfaceHit): void {
    const { session, transform } = appContext();
    const toPlan3 = (h: SurfaceHit) => {
      const p = worldToPlan(transform, { x: h.p.x, z: h.p.z });
      return { x: p.x, y: p.y, z: mToIn(h.p.y) };
    };
    const pa = toPlan3(a);
    const pb = toPlan3(b);
    session.store.edit('Measure', (d) => void addMeasure(d, pa, pb));
    this.say(app, `Measured ${formatLength(mToIn(a.p.distanceTo(b.p)))}. Saved to the plan.`);
  }

  /** Add a pin of the chosen type where the ray landed, or remove the pin already there. */
  private placePin(app: Entity, hit: SurfaceHit): void {
    const { session, transform } = appContext();
    const { store } = session;
    const plan = store.plan;
    const near = plan.markers.find((m) => {
      const w = planToWorld(transform, m);
      return Math.hypot(w.x - hit.p.x, m.z * INCH_M - hit.p.y, w.z - hit.p.z) < PIN_HIT_M;
    });
    if (near) {
      store.edit('Remove pin', (d) => deleteMarker(d, near.id));
      return this.say(app, `${MARKER_INFO[near.type].name} removed.`);
    }
    const typeName = app.getValue(AppState, 'pinType') ?? 'outlet';
    const type = (MARKER_TYPES as readonly string[]).includes(typeName) ? (typeName as Marker['type']) : 'outlet';
    const p = worldToPlan(transform, { x: hit.p.x, z: hit.p.z });
    const vertical = Math.abs(hit.n.y) < 0.5;
    let wallId: string | null = null;
    if (vertical) {
      let best = DOOR_WALL_TOL_IN;
      for (const w of plan.walls) {
        const { a, b } = wallEnds(plan, w);
        const d = distToSegment(p, a, b);
        if (d < best) {
          best = d;
          wallId = w.id;
        }
      }
    }
    const height = vertical && PIN_HEIGHT[type] !== undefined ? PIN_HEIGHT[type]! : mToIn(hit.p.y);
    store.edit('Add pin', (d) => void addMarker(d, { type, x: p.x, y: p.y, z: height, wallId }));
    this.say(app, `${MARKER_INFO[type].name} added${vertical && PIN_HEIGHT[type] ? ` at ${formatLength(height)} high` : ''}. Pinch it again to remove it.`);
  }

  /** Line and length from the first pick to the reticle while choosing the second. */
  private drawLive(hitting: boolean, tool = ''): void {
    if (!this.picks.length && hitting && (tool === Tool.Ceiling || tool === Tool.Soffit)) {
      // Height readout at the dot, so you can see what you are about to measure.
      this.live.visible = false;
      this.reticle.object3D!.getWorldPosition(this.tmp);
      const text = `${formatLength(Math.round(mToIn(this.tmp.y)))} up`;
      if (text !== this.liveText || !this.liveLabel) {
        this.liveText = text;
        if (this.liveLabel) disposeTextSprite(this.liveLabel);
        this.liveLabel = makeTextSprite(text);
        this.dots.add(this.liveLabel);
      }
      this.liveLabel.position.copy(this.tmp);
      this.liveLabel.position.y -= 0.08;
      this.liveLabel.visible = true;
      return;
    }
    if (!this.picks.length || !hitting) {
      this.live.visible = false;
      if (this.liveLabel) this.liveLabel.visible = false;
      return;
    }
    const a = this.picks[0].p;
    this.reticle.object3D!.getWorldPosition(this.tmp);
    let pts = [a.x, a.y, a.z, this.tmp.x, this.tmp.y, this.tmp.z];
    if (tool === Tool.Soffit) {
      // Preview the box outline the soffit will get, at the first point's height.
      const dx = this.tmp.x - a.x;
      const dz = this.tmp.z - a.z;
      const l = Math.hypot(dx, dz) || 1;
      const hw = (SOFFIT_WIDTH_IN / 2) * INCH_M;
      const nx = (-dz / l) * hw;
      const nz = (dx / l) * hw;
      const y = a.y;
      const c = [
        [a.x + nx, a.z + nz],
        [this.tmp.x + nx, this.tmp.z + nz],
        [this.tmp.x - nx, this.tmp.z - nz],
        [a.x - nx, a.z - nz],
      ];
      pts = [];
      for (let i = 0; i < 4; i++) {
        const p = c[i];
        const q = c[(i + 1) % 4];
        pts.push(p[0], y, p[1], q[0], y, q[1]);
      }
    }
    setPositions(this.live, new Float32Array(pts));
    this.live.visible = true;
    const text = formatLength(mToIn(a.distanceTo(this.tmp)));
    if (text !== this.liveText || !this.liveLabel) {
      this.liveText = text;
      if (this.liveLabel) disposeTextSprite(this.liveLabel);
      this.liveLabel = makeTextSprite(text);
      this.dots.add(this.liveLabel);
    }
    this.liveLabel.position.copy(a).add(this.tmp).multiplyScalar(0.5);
    this.liveLabel.position.y += 0.04;
    this.liveLabel.visible = true;
  }

  /** Saved measurements: one line batch plus a label each, rebuilt when they change. */
  private drawMeasures(): void {
    const { session, transform } = appContext();
    const plan = session.store.plan;
    const key = `${plan.measures.map((m) => m.id).join(',')}|${transform.theta},${transform.tx},${transform.tz}`;
    if (key === this.measuresKey) return;
    this.measuresKey = key;
    for (const s of this.measureLabels) disposeTextSprite(s);
    this.measureLabels = [];
    const pts: number[] = [];
    for (const m of plan.measures) {
      const a = planToWorld(transform, m.a);
      const b = planToWorld(transform, m.b);
      const ay = m.a.z * INCH_M;
      const by = m.b.z * INCH_M;
      pts.push(a.x, ay, a.z, b.x, by, b.z);
      const len = Math.hypot(m.b.x - m.a.x, m.b.y - m.a.y, m.b.z - m.a.z);
      const label = makeTextSprite(formatLength(len));
      label.position.set((a.x + b.x) / 2, (ay + by) / 2 + 0.04, (a.z + b.z) / 2);
      this.measureLines.add(label);
      this.measureLabels.push(label);
    }
    setPositions(this.measureLines, new Float32Array(pts));
    this.measureLines.visible = pts.length > 0;
  }

  /** One coloured dot and short label per pin; rebuilt when pins or alignment change. */
  private drawPins(): void {
    const { session, transform } = appContext();
    const plan = session.store.plan;
    const key = `${plan.markers.map((m) => `${m.id}:${m.x}:${m.y}:${m.z}`).join(',')}|${transform.theta},${transform.tx},${transform.tz}`;
    if (key === this.pinsKey) return;
    this.pinsKey = key;
    for (const c of [...this.pins.children]) {
      if ((c as Sprite).isSprite) disposeTextSprite(c as Sprite);
      else c.removeFromParent();
    }
    for (const m of plan.markers) {
      const info = MARKER_INFO[m.type];
      let mat = this.pinMats.get(info.color);
      if (!mat) {
        mat = new MeshBasicMaterial({ color: info.color });
        this.pinMats.set(info.color, mat);
      }
      const w = planToWorld(transform, m);
      const dot = new Mesh(this.pinGeo, mat);
      dot.position.set(w.x, m.z * INCH_M, w.z);
      this.pins.add(dot);
      const label = makeTextSprite(info.name, 0.035);
      label.position.set(w.x, m.z * INCH_M + 0.06, w.z);
      this.pins.add(label);
    }
  }

  private clearPicks(): void {
    if (!this.picks.length && !this.dots.children.length) return;
    this.picks.length = 0;
    this.liveLabel = null;
    for (const c of [...this.dots.children]) {
      if ((c as Sprite).isSprite) disposeTextSprite(c as Sprite);
      else c.removeFromParent();
    }
    this.live.visible = false;
  }

  private say(app: Entity, message: string): void {
    app.setValue(AppState, 'message', message);
  }
}
