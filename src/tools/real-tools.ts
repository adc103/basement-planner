import { ROOM_COLOR } from '../ui/room-colors.js';
import { Placing } from '../app/active-tool.js';
import { say } from '../app/say.js';
import { RENDER_ORDER } from '../plan/surface-style.js';
import { registerSpatialTool, registerSurfaceProbe, type ToolContext } from './tool-host.js';
import type { DimensionHUD } from '../ui/dimension-hud.js';
import { fixtureMarkers, objectPreset } from '../core/fixtures.js';
import { interaction } from '../input/interaction-router.js';
import {
  XRPlane,
  BufferAttribute,
  BufferGeometry,
  createSystem,
  EnvironmentRaycastTarget,
  Group,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  RaycastSpace,
  SphereGeometry,
  Vector3,
  Quaternion,
  type Entity,
  type Sprite,
} from '@iwsdk/core';
import { appContext } from '../app/context.js';
import { AppState, Tool } from '../app-state-component.js';
import { PLAN_SPACE, planSpace, planSpaceEntity } from '../app/plan-space.js';
import { planToWorld, worldToPlan } from '../core/alignment.js';
import { distToSegment, type Vec2 } from '../core/geom2d.js';
import { SOFFIT_WIDTH_IN } from '../core/ceiling.js';
import { surfaceProbe } from './surface-probe.js';
import {
  addPin,
  addMeasure,
  addOpening,
  addSoffitAlong,
  setJoistHeight,
  addWallBetween,
  deleteMeasure,
  findNodeNear,
  placeDoorBetween,
  meetRealWalls, squareToRealWalls,
  addReturnWall,
  OPENING_END_CLEARANCE,
  nameNewRooms,
  wallEnds,
} from '../core/ops.js';
import { produce } from 'immer';
import { noteClosedRooms, openClosedRoom } from './closed-room.js';
import { ROUND_HINT, RoundTracer } from './round-tracer.js';
import { readWall, type WallPick } from '../core/wall-round.js';
import { detectWall, doorwayAt, wallBetween } from '../core/wallDetect.js';
import { scanWalls, spaceSetupSegments } from '../capture/room-walls.js';
import type { Plan } from '../core/plan.js';

/** A point on the plan in meters. */
type Vec2M = { x: number; y: number };
import { pickMeasure, pickWall, type Ray3 } from '../core/pick.js';
import { MARKER_INFO } from '../core/plan2d.js';
import { formatLength, INCH_M, mToIn } from '../core/units.js';
import { RightSelectTracker } from '../input/right-select.js';
import { disposeTextSprite, makeTextSprite } from '../ui/text-sprite.js';
import { setPositions, reservePositions } from '../ui/dynamic-geometry.js';
import { layerShown, reportDrawn } from '../app/show-layers.js';
import { DOOR_HEIGHT } from '../core/openings.js';

const FAN_DEG = [-18, -11, -5, 5, 11, 18];
const UP = new Vector3(0, 1, 0);
const AHEAD_UP = new Vector3(1, 0, 0);

class DoorError extends Error {}

const DOOR_BY_HAND = 'Pinch the wall just beside the doorway, then just past its other side.';

interface SurfaceHit {
  /** Room meters. */
  p: Vector3;
  /** Surface normal, room space. */
  n: Vector3;
  /** The wall there on the plan, read across several spots. */
  read?: WallPick;
}

/** Real-wall ends within this distance of an existing corner join it, inches. */
/** How much a scanned wall may stray from flat, rms: Hyperscape's own are 3 to 5 cm. */
const SCAN_ROUGH_M = 0.06;
/** Wider than this is one space, not an opening in a wall. */
const WIDEST_OPENING_M = 3.7;
const CORNER_JOIN_IN = 6;
/** How far short of a corner a real wall can stop and still be meant to meet the next one: the scan rounds corners off. */
const MEET_IN = 20;
/** The longest step between two walls filled in from the scan. */
const STEP_IN = 40;
/** A real door's jamb points must be within this distance of a wall's centerline, inches. */
const DOOR_WALL_TOL_IN = 12;
/** Pinching within this distance of a saved measurement line removes it, meters. */
/** Avoid placing a second pin within this distance of an existing pin, meters. */
const PIN_HIT_M = 0.1;

/** Whether two picks are on walls facing different ways: the line between them leaves one face head on, or both at a slant. */
function acrossRoom(a: SurfaceHit, b: SurfaceHit): boolean {
  const x = b.p.x - a.p.x, z = b.p.z - a.p.z, len = Math.hypot(x, z) || 1;
  const [s, t] = [a, b].map(({ n }) => Math.abs(x * n.x + z * n.z) / len / (Math.hypot(n.x, n.z) || 1)) as [number, number];
  return Math.max(s, t) > 0.85 || Math.min(s, t) > 0.45;
}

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
  planes: { required: [XRPlane] },
}) {
  private reticle!: Entity;
  private select = new RightSelectTracker();
  private picks: SurfaceHit[] = [];
  private pending: SurfaceHit | null = null;
  /** One pinch through this doorway found nothing: its two sides are being pinched instead. */
  private doorByHand = false;
  /** Real walls with nothing known about the room: pinch each once, going around. */
  private readonly round = new RoundTracer();
  private around = false;
  /** The last few spots aimed at, so one shaky reading of which way a wall faces does not count for much. */
  private readonly recent = Array.from({ length: 10 }, () => ({ p: new Vector3(Infinity), n: new Vector3() }));
  private recentAt = 0;
  private readonly steady = new Vector3();
  /** Rays either side of the one you point, to read which way a wall runs from more than one spot. */
  private readonly fan: Entity[] = [];
  private fanOn = false;
  /** A ray up and ahead of the head, and the ceiling heights it has read, inches: no need to point up at it. */
  private overhead!: Entity;
  private readonly ceilings: number[] = [];
  private readonly drawnFor = new Vector3(Infinity);
  private targeting = false;
  private dots!: Group;
  private dotGeo!: SphereGeometry;
  private dotMat!: MeshBasicMaterial;
  private live!: LineSegments;
  private hud!: DimensionHUD;
  private labelPos = new Vector3();
  private measureLines!: LineSegments;
  private measureLabels: Sprite[] = [];
  private pins!: Group;
  private drawnFixtures?: Plan['fixtures'];
  private pinGeo!: SphereGeometry;
  private pinMats = new Map<string, MeshBasicMaterial>();
  private measuresKey = '';
  private tmp = new Vector3();
  private readonly wallHitCache: SurfaceHit = { p: new Vector3(), n: new Vector3() };
  private readonly realHitCache: SurfaceHit = { p: new Vector3(), n: new Vector3() };
  private readonly hitRotation = new Quaternion();
  private ray: Ray3 = { origin: { x: 0, y: 0, z: 0 }, dir: { x: 0, y: 0, z: -1 } };
  /** Where the ray meets a wall in the plan, when that is nearer than any real surface. */
  private wallPoint: SurfaceHit | null = null;
  private wallDot!: Mesh;

  private reticleMat!: MeshBasicMaterial;
  private pendingMeasure: string | null = null;

  init(): void {
    this.reticleMat = new MeshBasicMaterial({ color: ROOM_COLOR.pick, depthTest: false, transparent: true });
    const mesh = new Mesh(new SphereGeometry(0.012, 16, 12), this.reticleMat);
    mesh.renderOrder = RENDER_ORDER.surfaceReticle;
    mesh.name = 'SurfaceReticle';
    mesh.visible = false;
    this.reticle = this.world.createTransformEntity(mesh);

    for (const _ of FAN_DEG) this.fan.push(this.world.createTransformEntity(new Group()));
    this.overhead = this.world.createTransformEntity(new Group());
    this.wallDot = new Mesh(
      new SphereGeometry(0.014, 16, 12),
      new MeshBasicMaterial({ color: ROOM_COLOR.held, depthTest: false, transparent: true }),
    );
    this.wallDot.renderOrder = RENDER_ORDER.planWallReticle;
    this.wallDot.name = 'PlanWallReticle';
    this.wallDot.visible = false;
    this.world.createTransformEntity(this.wallDot);

    this.dotGeo = new SphereGeometry(0.01, 12, 8);
    this.dotMat = new MeshBasicMaterial({ color: ROOM_COLOR.held, depthTest: false, transparent: true });
    this.dots = new Group();
    this.dots.name = 'RealToolPicks';
    this.world.createTransformEntity(this.dots);

    const lineMat = new LineBasicMaterial({ color: ROOM_COLOR.held, depthTest: false, transparent: true });
    this.live = new LineSegments(new BufferGeometry(), lineMat);
    reservePositions(this.live, 256);
    this.live.frustumCulled = false;
    this.live.renderOrder = RENDER_ORDER.measureLine;
    this.live.visible = false;
    this.world.createTransformEntity(this.live);

    this.pins = new Group();
    this.pins.name = 'Pins';
    planSpace.add(this.pins); // built in plan space
    this.pinGeo = new SphereGeometry(0.03, 16, 12);

    this.measureLines = new LineSegments(new BufferGeometry(), new LineBasicMaterial({ color: ROOM_COLOR.held }));
    this.measureLines.name = 'Measures';
    this.measureLines.frustumCulled = false;
    this.world.createTransformEntity(this.measureLines);
    this.cleanupFuncs.push(
      registerSpatialTool(this.world, ['measure', 'real-surface'], {
        id: 'real-surface',
        onEnter: (ctx) => this.onEnter(ctx),
        onUpdate: (ctx) => this.onUpdate(ctx),
        onExit: (ctx) => {
          this.onExit();
          openClosedRoom(ctx.app);
        },
      }),
    );
    this.cleanupFuncs.push(appContext().session.store.subscribe((_plan, reason, source) => {
      this.round.changed(reason, source);
      this.drawnFor.setScalar(Infinity);
    }));
    this.cleanupFuncs.push(registerSurfaceProbe(this.world, (ctx) => this.syncProbe(ctx)));
    this.cleanupFuncs.push(() => {
      this.setTargeting(false);
      this.clearPicks();
      this.spreadRays(false);
      for (const e of this.fan) e.dispose();
      this.overhead.dispose();
      this.reticle.dispose();
      this.wallDot.geometry.dispose();
      (this.wallDot.material as MeshBasicMaterial).dispose();
      this.dotGeo.dispose();
      this.dotMat.dispose();
      this.live.geometry.dispose();
      (this.live.material as LineBasicMaterial).dispose();
      this.measureLines.geometry.dispose();
      (this.measureLines.material as LineBasicMaterial).dispose();
      for (const label of this.measureLabels) disposeTextSprite(label);
      for (const c of [...this.pins.children]) if ((c as Sprite).isSprite) disposeTextSprite(c as Sprite);
      this.pinGeo.dispose();
      for (const mat of this.pinMats.values()) mat.dispose();
      this.pins.removeFromParent();
    });
  }

  update(): void {
    const app = this.queries.app.entities.values().next().value;
    if (!app) return;
    this.drawMeasures();
    this.measureLines.visible = this.measureLabels.length > 0 && layerShown(app, 'measures');
    reportDrawn('measures', this.measureLines.visible ? 1 : 0);
    this.drawPins();
  }

  /** With no Quest room and no scan there is nothing to look a wall or doorway up in: say how it goes by hand. */
  private onEnter({ app, tool }: ToolContext): void {
    this.doorByHand = this.around = false;
    this.round.reset();
    if ((tool !== Tool.RealWall && tool !== Tool.RealDoor) || this.hasRoomModel(app)) return;
    this.doorByHand = tool === Tool.RealDoor;
    this.around = tool === Tool.RealWall;
    this.spreadRays(this.around);
    say(app, this.around ? ROUND_HINT : DOOR_BY_HAND);
  }

  private onExit(): void {
    this.select.reset();
    this.pending = this.wallPoint = null;
    this.pendingMeasure = null;
    this.clearPicks();
    this.spreadRays(false);
    this.round.reset();
    this.reticleMat.visible = false;
    this.wallDot.visible = false;
    this.setTargeting(false);
  }

  /** Passive physical-surface feed for scan alignment and AI markup, not a tool input handler. */
  private syncProbe(ctx: ToolContext): void {
    surfaceProbe.hit = false;
    const probing =
      this.world.renderer.xr.getSession() !== null && (ctx.tool === Tool.Scan || ctx.mode === 'size' || ctx.mode === 'workspace-mark' || ctx.mode === 'workspace-camera');
    const active =
      ctx.mode === 'measure' ||
      (ctx.mode === 'real-surface' && ctx.tool !== Placing.rect && ctx.tool !== Placing.box);
    this.setTargeting(active || probing);
    if (!probing) return;
    this.reticleMat.visible = ctx.mode === 'size' && interaction.roomPointerActive;
    this.wallDot.visible = false;
    if (interaction.roomPointerActive && this.reticle.getValue(EnvironmentRaycastTarget, 'xrHitTestResult') != null) {
      const h = this.currentHit();
      surfaceProbe.hit = true;
      surfaceProbe.p.copy(h.p);
      surfaceProbe.n.copy(h.n);
    }
  }

  private onUpdate(ctx: ToolContext): void {
    const { app, tool, dimensionHud } = ctx;
    this.hud = dimensionHud;
    const envHit = this.reticle.getValue(EnvironmentRaycastTarget, 'xrHitTestResult') != null;
    this.updateRay();
    // Planned and traced walls count as surfaces too (not for Real wall,
    // which traces the real room).
    this.wallPoint =
      tool === Tool.RealWall || tool === Tool.Ceiling || tool === Placing.soffit ? null : this.planWallHit(envHit, ctx);
    // Pointing at a panel: hide the dots and previews (the hit-test still runs).
    const onPanel = !interaction.roomPointerActive;
    this.reticleMat.visible = !onPanel;
    this.dots.visible = !onPanel;
    this.wallDot.visible = this.wallPoint !== null && !onPanel;
    if (this.wallPoint) this.wallDot.position.copy(this.wallPoint.p);
    const hitting = (envHit || this.wallPoint !== null) && !onPanel;
    if (this.around) this.noteCeiling();
    if (this.around && envHit) this.noteAim();
    const ev = this.select.update(this.input.xr, this.world.renderer.xr.getSession(), () => {
      const hit = this.wallPoint ?? (envHit ? this.currentHit() : null);
      // A pick must own its snapshot; the live probe is reused every frame.
      this.pending = hit ? { p: hit.p.clone(), n: hit.n.clone(), read: this.around ? this.wallPick(hit.p, this.steadyNormal(hit)) : undefined } : null;
      this.pendingMeasure = tool === Tool.Measure && !this.picks.length ? this.measureUnderRay() : null;
    });
    if (ev && !ev.pressedUi) this.pick(app, tool);
    if (this.around) this.drawRound(app, hitting);
    else this.drawLive(hitting, tool);
  }

  private spreadRays(on: boolean): void {
    if (on === this.fanOn) return;
    this.fanOn = on;
    this.ceilings.length = 0;
    if (on) this.overhead.addComponent(EnvironmentRaycastTarget, { space: RaycastSpace.Viewer, offsetQuaternion: new Quaternion().setFromAxisAngle(AHEAD_UP, (35 * Math.PI) / 180) });
    else if (this.overhead.hasComponent(EnvironmentRaycastTarget)) this.overhead.removeComponent(EnvironmentRaycastTarget);
    this.fan.forEach((e, i) => {
      if (on) e.addComponent(EnvironmentRaycastTarget, { space: RaycastSpace.Right, offsetQuaternion: new Quaternion().setFromAxisAngle(UP, (FAN_DEG[i]! * Math.PI) / 180) });
      else if (e.hasComponent(EnvironmentRaycastTarget)) e.removeComponent(EnvironmentRaycastTarget);
    });
  }

  private noteCeiling(): void {
    if (this.overhead.getValue(EnvironmentRaycastTarget, 'xrHitTestResult') == null) return;
    const o = this.overhead.object3D!;
    if (this.tmp.set(0, 1, 0).applyQuaternion(o.getWorldQuaternion(this.hitRotation)).y > -0.9) return;
    const h = mToIn(o.getWorldPosition(this.tmp).y);
    if (h < 72 || h > 240) return;
    if (this.ceilings.length >= 240) this.ceilings.shift();
    this.ceilings.push(h);
  }

  /** The middle reading, so a lamp or a beam passed over does not count. Null until there are enough. */
  private ceilingSeen(): number | null {
    if (this.ceilings.length < 12) return null;
    return Math.round([...this.ceilings].sort((a, b) => a - b)[this.ceilings.length >> 1]!);
  }

  private noteAim(): void {
    const h = this.currentHit(), slot = this.recent[this.recentAt = (this.recentAt + 1) % this.recent.length]!;
    slot.p.copy(h.p);
    slot.n.copy(h.n);
  }

  private steadyNormal(hit: SurfaceHit): Vector3 {
    this.steady.copy(hit.n);
    for (const r of this.recent) if (r.p.distanceTo(hit.p) < 0.1 && r.n.dot(hit.n) > 0.7) this.steady.add(r.n);
    return this.steady.normalize();
  }

  private wallPick(p: Vector3, n: Vector3): WallPick {
    const { transform } = appContext();
    const a = worldToPlan(transform, { x: p.x, z: p.z }), b = worldToPlan(transform, { x: p.x + n.x, z: p.z + n.z });
    const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const spots: Vec2[] = [];
    for (const e of this.fan) {
      if (e.getValue(EnvironmentRaycastTarget, 'xrHitTestResult') == null) continue;
      const q = e.object3D!.getWorldPosition(this.tmp);
      spots.push(worldToPlan(transform, { x: q.x, z: q.z }));
    }
    return readWall({ p: a, n: { x: (b.x - a.x) / l, y: (b.y - a.y) / l } }, spots);
  }

  private pointedFrom(): Vec2 {
    return worldToPlan(appContext().transform, this.ray.origin);
  }

  /** The room so far, and what a pinch here would make of it. */
  private drawRound(app: Entity, hitting: boolean): void {
    const hit = hitting ? this.currentHit() : null;
    if (!hit || Math.abs(hit.n.y) >= 0.5) {
      this.live.visible = false;
      this.drawnFor.setScalar(Infinity);
      this.hud.clearFrom(0);
      return;
    }
    // Worked out again only when the aim has moved.
    if (this.drawnFor.distanceTo(hit.p) < 0.01) return;
    this.drawnFor.copy(hit.p);
    const shown = this.round.preview(app, this.wallPick(hit.p, this.steadyNormal(hit)), this.pointedFrom());
    this.live.visible = !!shown?.points.length;
    if (shown?.points.length) setPositions(this.live, shown.points);
    if (shown?.label) this.hud.show(0, shown.label, this.labelPos.set(shown.at.x, hit.p.y - 0.08, shown.at.z));
    else this.hud.clearFrom(0);
  }

  private setTargeting(on: boolean): void {
    if (on === this.targeting) return;
    this.targeting = on;
    if (on) this.reticle.addComponent(EnvironmentRaycastTarget, { space: RaycastSpace.Right });
    else if (this.reticle.hasComponent(EnvironmentRaycastTarget))
      this.reticle.removeComponent(EnvironmentRaycastTarget);
    if (!on) {
      this.reticle.object3D!.visible = false;
      this.wallDot.visible = false;
    }
  }

  private updateRay(): void {
    this.ray = interaction.ray;
  }

  /** The plan wall the ray hits, if nearer than the real surface (or there is none). */
  private planWallHit(envHit: boolean, ctx: ToolContext): SurfaceHit | null {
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
    const p = this.wallHitCache.p.set(
      r.origin.x + r.dir.x * hit.distance,
      r.origin.y + r.dir.y * hit.distance,
      r.origin.z + r.dir.z * hit.distance,
    );
    const n = this.wallHitCache.n.set(hit.normal.x, 0, hit.normal.z);
    if (n.x * r.dir.x + n.z * r.dir.z > 0) n.negate();
    if (interaction.roomPointerActive && layerShown(ctx.app,'realWalls')) {
      const shown = session.review.effectivePlan(plan);
      // The measurement picker targets the base plan. Never light a different
      // preview wall using the base hit, even if the two still share an ID.
      if (shown.walls === plan.walls && shown.nodes === plan.nodes)
        ctx.contact?.aim(shown, hit, transform.theta);
    }
    return this.wallHitCache;
  }

  /** The saved measurement the ray passes closest to, within reach. */
  private measureUnderRay(): string | null {
    const { session, transform } = appContext();
    return pickMeasure(session.store.plan, transform, this.ray)?.measure.id ?? null;
  }

  /** Reticle position and surface normal (the hit pose's +Y axis). */
  private currentHit(): SurfaceHit {
    const obj = this.reticle.object3D!;
    obj.getWorldPosition(this.realHitCache.p);
    this.realHitCache.n.set(0, 1, 0).applyQuaternion(obj.getWorldQuaternion(this.hitRotation));
    return this.realHitCache;
  }

  private pick(app: Entity, tool: string): void {
    const hit = this.pending;
    this.pending = null;
    const measureId = this.pendingMeasure;
    this.pendingMeasure = null;
    if (measureId) {
      appContext().session.store.edit('Remove measurement', (d) => deleteMeasure(d, measureId));
      return say(app, 'Measurement removed.', 'deleted');
    }
    // Real door: one pinch in the doorway, found from Space Setup or the scan.
    // A second try after a miss gets the same chance (the miss is dropped).
    if (tool === Tool.RealDoor && this.picks.length <= 1 && this.autoDoor(app)) {
      this.clearPicks();
      return;
    }
    // That pinch went through the doorway, so it is neither of its sides.
    if (tool === Tool.RealDoor && !this.doorByHand) {
      this.doorByHand = true;
      return say(app, `No doorway found there. ${DOOR_BY_HAND}`);
    }
    if (!hit) return say(app, 'Aim at a real surface: the dot shows where the ray lands.');
    if (tool === Placing.point) return this.placePin(app, hit);
    if (tool === Tool.Ceiling) return this.setCeiling(app, hit);
    if (tool === Placing.soffit && hit.n.y > -0.5)
      return say(app, 'Aim at the underside of the duct or beam (the dot should be on its bottom face).');
    const vertical = Math.abs(hit.n.y) < 0.5;
    if (tool !== Tool.Measure && tool !== Placing.soffit && !vertical)
      return say(app, 'That is a floor or ceiling. Aim at the wall itself.');
    // Quest's room can arrive a moment after the tool was picked.
    if (this.around && !this.round.now && this.hasRoomModel(app)) {
      this.around = false;
      this.spreadRays(false);
    }
    if (tool === Tool.RealWall && this.around) {
      this.drawnFor.setScalar(Infinity);
      return this.round.pinch(app, hit.read ?? this.wallPick(hit.p, hit.n), this.pointedFrom(), this.ceilingSeen());
    }
    // Real wall: one pinch finds the whole wall from Space Setup or the scan.
    if (tool === Tool.RealWall && this.picks.length <= 1 && this.autoWall(app, hit)) {
      this.clearPicks();
      return;
    }
    this.picks.push(hit);
    const dot = new Mesh(this.dotGeo, this.dotMat);
    dot.position.copy(hit.p);
    dot.renderOrder = RENDER_ORDER.surfaceReticle;
    this.dots.add(dot);
    if (this.picks.length < 2) {
      // Space Setup or a scan is there but knew nothing at this spot (furniture?): say so.
      const known = tool === Tool.RealWall && this.hasRoomModel(app);
      const next = {
        [Tool.RealWall]: known
          ? 'No wall known there (Space Setup or the scan): furniture? Pinch the wall itself, or if it is a wall they missed, pinch near its other end.'
          : 'Now pinch the same wall near its other end.',
        [Tool.RealDoor]: 'Now pinch the wall just past the other side of the doorway.',
        [Tool.Measure]: 'Now pinch the second point.',
        [Placing.soffit]: 'Now pinch its underside near the other end.',
      }[tool as 'realwall' | 'realdoor' | 'measure' | 'place:soffit'];
      return say(app, next);
    }
    const [a, b] = this.picks;
    // The second pinch was on another wall (the first one missed): a wall between the two would cut the room.
    if (tool === Tool.RealWall && acrossRoom(a, b)) {
      this.dots.remove(this.dots.children[0]!);
      this.picks.shift();
      return say(app, 'That is a different wall. Now pinch this one near its other end.');
    }
    this.clearPicks();
    if (tool === Tool.RealWall) this.addRealWall(app, a, b);
    else if (tool === Tool.RealDoor) this.addRealDoor(app, a, b);
    else if (tool === Placing.soffit) this.addSoffit(app, a, b);
    else this.addMeasureLine(app, a, b);
  }

  /** Ceiling tool: the joist underside you pointed at becomes the structure height. */
  private setCeiling(app: Entity, hit: SurfaceHit): void {
    if (hit.n.y > -0.5)
      return say(app, 'Aim up at the ceiling or the bottom of a joist (the dot should be on a surface facing down).');
    const h = Math.round(mToIn(hit.p.y) * 4) / 4;
    appContext().session.store.edit('Measure ceiling', (d) => setJoistHeight(d, h));
    say(app, `Ceiling at ${formatLength(h)}. New walls now go up to it. Pick each room's ceiling in its panel.`);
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
    if (!id) return say(app, 'Those points are too close. Pinch near each end of the duct.');
    say(
      app,
      `Soffit added: ${formatLength(Math.hypot(pb.x - pa.x, pb.y - pa.y))} long, ${formatLength(bottom)} off the floor. Select it to change its width.`,
      'done',
    );
  }

  /**
   * The whole wall at the spot pinched: a Space Setup wall there, or the wall
   * the lined-up scan shows there (followed both ways, across doorways, which
   * come in as doors). False when neither knows the wall: then it's two pinches.
   */
  private autoWall(app: Entity, hit: SurfaceHit): boolean {
    const { session } = appContext();
    const { store } = session;
    const plan = store.plan;
    const pm = this.toPlanM(hit.p);
    let face: {
      a: Vec2M;
      b: Vec2M;
      source: string;
      height?: number;
      doors: { from: number; to: number; height: number; sill?: number; open?: boolean }[];
    } | null = null;
    const room = app.getValue(AppState, 'spaceSetupIgnored') ? [] : spaceSetupSegments(this.queries.planes.entities);
    for (const s of room) {
      if (s.label !== 'wall') continue;
      const len = Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
      const ux = (s.b.x - s.a.x) / len;
      const uy = (s.b.y - s.a.y) / len;
      const t = (pm.x - s.a.x) * ux + (pm.y - s.a.y) * uy;
      const off = Math.abs((pm.x - s.a.x) * -uy + (pm.y - s.a.y) * ux);
      if (off > 0.15 || t < -0.2 || t > len + 0.2) continue;
      // Space Setup doors and windows on this wall.
      const doors = room
        .filter((d) => d.label !== 'wall')
        .map((d) => {
          const ta = (d.a.x - s.a.x) * ux + (d.a.y - s.a.y) * uy;
          const tb = (d.b.x - s.a.x) * ux + (d.b.y - s.a.y) * uy;
          const o = Math.abs((d.a.x - s.a.x) * -uy + (d.a.y - s.a.y) * ux);
          return o < 0.2 ? { from: Math.min(ta, tb), to: Math.max(ta, tb), height: d.y1 - (d.label === 'window' ? d.y0 : 0), sill: d.label === 'window' ? d.y0 : undefined } : null;
        })
        .filter((d): d is NonNullable<typeof d> => !!d && d.to > 0 && d.from < len);
      face = { a: s.a, b: s.b, source: 'Space Setup', height: Math.round(s.y1 / INCH_M), doors };
      break;
    }
    if (!face) {
      const scan = scanWalls();
      const ahead = this.toPlanM({ x: hit.p.x + hit.n.x, z: hit.p.z + hit.n.z });
      const facing = { x: ahead.x - pm.x, y: ahead.y - pm.y };
      const w = scan && detectWall(scan.walls, pm, { square: scan.square, facing }, scan.rows);
      if (w && w.support >= 10 && w.rms < SCAN_ROUGH_M) {
        const doors = w.gaps
          .filter((g) => g.to - g.from >= 0.55 && g.to - g.from <= WIDEST_OPENING_M)
          // The scan sees through it, so there is an opening; whether a door hangs there it cannot say.
          .map((g) => ({ ...g, height: g.top ?? DOOR_HEIGHT * INCH_M, open: true }));
        face = { a: w.a, b: w.b, source: 'the scan', height: scan!.height === null ? undefined : Math.round(scan!.height / INCH_M), doors };
      }
    }
    if (!face) return false;
    // The wall's middle line sits half its thickness behind the face you see.
    const thickness = plan.settings.captureThickness;
    const fx = face.b.x - face.a.x;
    const fy = face.b.y - face.a.y;
    const fl = Math.hypot(fx, fy);
    let nx = -fy / fl;
    let ny = fx / fl;
    this.player.head.getWorldPosition(this.tmp);
    const head = this.toPlanM(this.tmp);
    if ((head.x - face.a.x) * nx + (head.y - face.a.y) * ny < 0) {
      nx = -nx;
      ny = -ny;
    }
    const back = (thickness / 2) * INCH_M;
    const inch = (p: Vec2M): Vec2 => ({ x: (p.x - nx * back) / INCH_M, y: (p.y - ny * back) / INCH_M });
    // Worked out on a copy first: the same wall twice is refused before anything moves.
    let ends = { a: inch(face.a), b: inch(face.b) };
    produce(plan, (d) => {
      ends = meetRealWalls(d, ends.a, ends.b, MEET_IN);
    });
    const length = Math.hypot(ends.b.x - ends.a.x, ends.b.y - ends.a.y);
    if (length < 12) return false;
    // Already traced?
    const dup = plan.walls.some((w) => {
      if (w.kind !== 'existing') return false;
      const e = wallEnds(plan, w);
      const near = (p: Vec2) => {
        const ex = e.b.x - e.a.x,
          ey = e.b.y - e.a.y,
          el = Math.hypot(ex, ey) || 1;
        const t = ((p.x - e.a.x) * ex + (p.y - e.a.y) * ey) / el;
        return Math.abs(((p.x - e.a.x) * -ey + (p.y - e.a.y) * ex) / el) < 6 && t > -6 && t < el + 6;
      };
      return near(ends.a) && near(ends.b);
    });
    if (dup) {
      say(app, 'That wall is already in the plan.');
      return true;
    }
    let doorCount = 0;
    let windowCount = 0;
    let stepped = false;
    let rooms: string[] = [];
    store.edit('Add real wall', (d) => {
      // Space Setup knows how tall the wall is; otherwise the plan's wall height.
      const height = face!.height && face!.height > 48 ? face!.height : plan.settings.wallHeight;
      meetRealWalls(d, inch(face!.a), inch(face!.b), MEET_IN);
      const id = addWallBetween(d, ends.a, ends.b, {
        height,
        thickness,
        kind: 'existing',
        source: 'capture',
        evidence: 'measured',
      });
      if (!id) return;
      // Doorways along it (measured from the face's a end; the wall runs the same way).
      const start = { x: inch(face!.a).x, y: inch(face!.a).y };
      const ux = (ends.b.x - ends.a.x) / length;
      const uy = (ends.b.y - ends.a.y) / length;
      const shift = (start.x - ends.a.x) * ux + (start.y - ends.a.y) * uy;
      for (const g of face!.doors) {
        // One that runs to the corner stops just short of it, where the next wall is.
        const from = Math.max(OPENING_END_CLEARANCE, shift + g.from / INCH_M), to = Math.min(length - OPENING_END_CLEARANCE, shift + g.to / INCH_M);
        const width = Math.round(to - from);
        const offset = (from + to) / 2;
        if (width < 20) continue;
        const window = g.sill !== undefined;
        const added = addOpening(d, {
          wallId: id,
          type: window ? 'window' : g.open ? 'opening' : 'door',
          sill: window ? Math.round(g.sill! / INCH_M) : 0,
          offset,
          width,
          height: Math.min(Math.round(g.height / INCH_M), plan.settings.wallHeight),
          kind: 'existing',
          evidence: face!.source === 'Space Setup' ? 'measured' : 'inferred',
        });
        if (added) window ? windowCount++ : doorCount++;
      }
      // Where the wall steps in or out to the next one, the scan shows the piece between.
      const scanned = scanWalls();
      if (face!.source === 'the scan' && scanned)
        stepped = !!addReturnWall(d, id, STEP_IN, (p, q) => wallBetween(scanned.walls, { x: p.x * INCH_M, y: p.y * INCH_M }, { x: q.x * INCH_M, y: q.y * INCH_M }));
      // The scan saw the ceiling too: no need to point up at it.
      if (face!.source === 'the scan' && face!.height && plan.settings.joistHeight === null) setJoistHeight(d, face!.height);
      rooms = nameNewRooms(d, plan);
    });
    const made = noteClosedRooms(rooms);
    const count = (n: number, what: string) => (n ? [`${n} ${what}${n > 1 ? 's' : ''}`] : []);
    const found = [...count(doorCount, face.source === 'the scan' ? 'opening' : 'doorway'), ...count(windowCount, 'window')];
    const doorsText = found.length ? `, with ${found.join(' and ')} (delete any that are not)` : '';
    say(
      app,
      `Real wall found from ${face.source}: ${formatLength(Math.round(length))}${doorsText}${stepped ? ', and the step to the next wall' : ''}. ${made ? `${made} Tap Done to name and finish it.` : 'Undo if it is wrong.'}`,
      'done',
    );
    return true;
  }

  /**
   * The doorway the ray points through, on a real wall in the plan: from a
   * Space Setup door there, or the gap the scan shows in that wall.
   */
  private autoDoor(app: Entity): boolean {
    const { session, transform } = appContext();
    const plan = session.store.plan;
    const real = { ...plan, walls: plan.walls.filter((w) => w.kind === 'existing' && !w.demolish) } as Plan;
    const hit = pickWall(real, transform, this.ray, 15);
    if (!hit) return false;
    const { a, b } = wallEnds(plan, hit.wall);
    const len = hit.length;
    const ux = (b.x - a.x) / len;
    const uy = (b.y - a.y) / len;
    const along = hit.along;
    let gap: { from: number; to: number; height: number } | null = null;
    // Space Setup's door on this wall at that spot.
    for (const s of app.getValue(AppState, 'spaceSetupIgnored')
      ? []
      : spaceSetupSegments(this.queries.planes.entities)) {
      if (s.label !== 'door') continue;
      const t = (p: Vec2M) => (p.x / INCH_M - a.x) * ux + (p.y / INCH_M - a.y) * uy;
      const off = Math.abs((s.a.x / INCH_M - a.x) * -uy + (s.a.y / INCH_M - a.y) * ux);
      const [t0, t1] = [t(s.a), t(s.b)].sort((p, q) => p - q);
      if (off < hit.wall.thickness / 2 + 8 && along >= t0! - 4 && along <= t1! + 4) {
        gap = { from: t0!, to: t1!, height: s.y1 / INCH_M };
        break;
      }
    }
    // Else the gap in the scan's points along this wall.
    if (!gap) {
      const scan = scanWalls();
      if (scan) {
        // Seed on the wall a little to one side of the doorway, where the scan has wall.
        for (const side of [-1, 1])
          for (const k of [0.8, 1.2, 1.6]) {
            const t = along + side * (k / INCH_M);
            const seed = { x: (a.x + ux * t) * INCH_M, y: (a.y + uy * t) * INCH_M };
            // The seed is on the wall's middle line; the scan sees its face, half a thickness away.
            const w = detectWall(scan.walls, seed, { search: Math.max(0.3, (hit.wall.thickness * INCH_M) / 2 + 0.2), square: scan.square }, scan.rows);
            if (!w) continue;
            const wl = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
            const wux = (w.b.x - w.a.x) / wl;
            const wuy = (w.b.y - w.a.y) / wl;
            const spot = { x: (a.x + ux * along) * INCH_M, y: (a.y + uy * along) * INCH_M };
            const g = doorwayAt(w, (spot.x - w.a.x) * wux + (spot.y - w.a.y) * wuy);
            if (!g) continue;
            const toWall = (m: number) =>
              ((w.a.x + wux * m) / INCH_M - a.x) * ux + ((w.a.y + wuy * m) / INCH_M - a.y) * uy;
            const [t0, t1] = [toWall(g.from), toWall(g.to)].sort((p, q) => p - q);
            gap = { from: t0!, to: t1!, height: g.top === null ? DOOR_HEIGHT : Math.round(g.top / INCH_M) };
            break;
          }
      }
    }
    if (!gap) return false;
    const pa = { x: a.x + ux * gap.from, y: a.y + uy * gap.from };
    const pb = { x: a.x + ux * gap.to, y: a.y + uy * gap.to };
    try {
      session.store.edit('Add real door', (d) => {
        const r = placeDoorBetween(
          d,
          pa,
          pb,
          {
            type: 'door',
            height: Math.round(Math.min(gap!.height, hit.wall.height)),
            kind: 'existing',
            evidence: 'measured',
          },
          DOOR_WALL_TOL_IN,
        );
        if ('error' in r) throw new DoorError(r.error);
      });
    } catch (err) {
      if (err instanceof DoorError) {
        say(app, err.message);
        return true;
      }
      throw err;
    }
    say(app, `Real door found: ${formatLength(Math.round(gap.to - gap.from))} wide. Undo if it is wrong.`, 'done');
    return true;
  }

  /** Space Setup walls or a lined-up scan exist, so one pinch was expected to find things. */
  private hasRoomModel(app: Entity): boolean {
    const room =
      !app.getValue(AppState, 'spaceSetupIgnored') &&
      spaceSetupSegments(this.queries.planes.entities).some((s) => s.label === 'wall');
    return room || scanWalls() !== null;
  }

  private toPlanM(p: { x: number; z: number }): Vec2M {
    const q = worldToPlan(appContext().transform, { x: p.x, z: p.z });
    return { x: q.x * INCH_M, y: q.y * INCH_M };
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
    const picked = { a: toPlan(a), b: toPlan(b) };
    const corner = (p: Vec2) => plan.nodes.some((n) => n.x === p.x && n.y === p.y);
    const onCorner = { a: corner(picked.a), b: corner(picked.b) };
    // Each pick can be an inch or two off, which would leave the wall a few degrees crooked.
    const { a: pa, b: pb } = onCorner.a && onCorner.b ? picked : squareToRealWalls(plan, picked.a, picked.b, onCorner.a ? 'a' : onCorner.b ? 'b' : null);
    if (Math.hypot(pb.x - pa.x, pb.y - pa.y) < 6) return say(app, 'Those points are too close. Pinch near both ends of the wall.');
    let rooms: string[] = [];
    let length = 0;
    const id = store.edit('Add real wall', (d) => {
      const ends = meetRealWalls(d, pa, pb, MEET_IN);
      length = Math.hypot(ends.b.x - ends.a.x, ends.b.y - ends.a.y);
      const wall = addWallBetween(d, ends.a, ends.b, { height: plan.settings.wallHeight, thickness, kind: 'existing', source: 'capture' });
      rooms = wall ? nameNewRooms(d, plan) : [];
      return wall;
    });
    const room = noteClosedRooms(rooms);
    say(
      app,
      id ? `Real wall added: ${formatLength(length)}.${room ? ` ${room} Tap Done to name and finish it.` : ''}` : 'That wall is already in the plan.',
      id ? 'done' : 'info',
    );
  }

  private addRealDoor(app: Entity, a: SurfaceHit, b: SurfaceHit): void {
    const { session, transform } = appContext();
    const pa = worldToPlan(transform, { x: a.p.x, z: a.p.z });
    const pb = worldToPlan(transform, { x: b.p.x, z: b.p.z });
    this.doorByHand = !this.hasRoomModel(app);
    // Throwing out of the edit discards any wall stretching when the door fails.
    try {
      session.store.edit('Add real door', (d) => {
        const r = placeDoorBetween(
          d,
          pa,
          pb,
          { type: 'door', height: DOOR_HEIGHT, kind: 'existing', evidence: 'measured' },
          DOOR_WALL_TOL_IN,
        );
        if ('error' in r) throw new DoorError(r.error);
      });
    } catch (err) {
      if (err instanceof DoorError) return say(app, err.message);
      throw err;
    }
    say(app, `Real door added: ${formatLength(Math.round(Math.hypot(pb.x - pa.x, pb.y - pa.y)))} wide.`, 'done');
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
    say(app, `Measured ${formatLength(mToIn(a.p.distanceTo(b.p)))}. Saved to the plan.`, 'done');
  }

  /** Add a pin of the chosen type where the ray landed, without deleting existing pins. */
  private placePin(app: Entity, hit: SurfaceHit): void {
    const { session, transform } = appContext();
    const { store } = session;
    const plan = store.plan;
    const near = fixtureMarkers(plan).find((m) => {
      const w = planToWorld(transform, m);
      return Math.hypot(w.x - hit.p.x, m.z * INCH_M - hit.p.y, w.z - hit.p.z) < PIN_HIT_M;
    });
    if (near) return say(app, 'Pin already here. Use Select or the Inspector to edit it, or Delete to remove it.');
    const selected = objectPreset(app.getValue(AppState, 'objectPreset'));
    const preset = selected?.shape === 'point' ? selected : objectPreset('outlet');
    if (preset?.shape !== 'point') return;
    const type = preset.category;
    const p = worldToPlan(transform, { x: hit.p.x, z: hit.p.z });
    const vertical = Math.abs(hit.n.y) < 0.5;
    if (preset.surface === 'wall' && !vertical)
      return say(app, `Point at a wall to place the ${preset.label.toLowerCase()}.`);
    if (preset.surface === 'ceiling' && hit.n.y > -0.5)
      return say(app, 'Point up at the ceiling to place the light.');
    if ((preset.surface === 'floor' && hit.n.y < 0.5) || (preset.surface === 'floor-or-wall' && hit.n.y <= -0.5)) {
      return say(
        app,
        preset.surface === 'floor'
          ? 'Point at the floor to place the drain.'
          : 'Point at the floor or a wall to place the pipe.',
      );
    }
    let wallId: string | null = null;
    if (vertical) {
      let best = DOOR_WALL_TOL_IN;
      for (const w of plan.walls) {
        if (w.demolish) continue;
        const { a, b } = wallEnds(plan, w);
        const d = distToSegment(p, a, b);
        if (d < best) {
          best = d;
          wallId = w.id;
        }
      }
    }
    const height =
      preset.elevation === 'joists'
        ? (plan.settings.joistHeight ?? plan.settings.wallHeight)
        : preset.elevation === 'hit'
          ? mToIn(hit.p.y)
          : preset.elevation;
    store.edit(
      `Add ${preset.label}`,
      (d) => void addPin(d, { category: type, x: p.x, y: p.y, z: height, wallId, label: preset.label }),
    );
    say(
      app,
      `${preset.label} added${height > 0 ? ` at ${formatLength(height)} high` : ''}. Select it to edit or delete it.`,
      'done',
    );
  }

  /** Line and length from the first pick to the reticle while choosing the second. */
  private drawLive(hitting: boolean, tool = ''): void {
    if (!this.picks.length && hitting && (tool === Tool.Ceiling || tool === Placing.soffit)) {
      // Height readout at the dot, so you can see what you are about to measure.
      this.live.visible = false;
      this.reticle.object3D!.getWorldPosition(this.tmp);
      const text = `${formatLength(Math.round(mToIn(this.tmp.y)))} up`;
      this.labelPos.copy(this.tmp);
      this.labelPos.y -= 0.08;
      this.hud.show(0, text, this.labelPos);
      return;
    }
    if (!this.picks.length || !hitting) {
      this.live.visible = false;
      this.hud.clearFrom(0);
      return;
    }
    const a = this.picks[0].p;
    if (this.wallPoint) this.tmp.copy(this.wallPoint.p);
    else this.reticle.object3D!.getWorldPosition(this.tmp);
    let pts = [a.x, a.y, a.z, this.tmp.x, this.tmp.y, this.tmp.z];
    if (tool === Placing.soffit) {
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
    setPositions(this.live, pts);
    this.live.visible = true;
    const text = formatLength(mToIn(a.distanceTo(this.tmp)));
    this.labelPos.copy(a).add(this.tmp).multiplyScalar(0.5);
    this.labelPos.y += 0.04;
    if (mToIn(a.distanceTo(this.tmp)) >= 1) this.hud.show(0, text, this.labelPos);
    else this.hud.clearFrom(0);
  }

  /** Saved measurements: one line batch plus a label each, rebuilt when they change. */
  private drawMeasures(): void {
    const { session, transform } = appContext();
    const plan = session.review.effectivePlan(session.store.plan);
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
      label.userData.through = 1;
      this.measureLines.add(label);
      this.measureLabels.push(label);
    }
    setPositions(this.measureLines, new Float32Array(pts));
    this.measureLines.visible = pts.length > 0;
  }

  /** One coloured dot and short label per pin; rebuilt when pins or alignment change. */
  private drawPins(): void {
    const { session } = appContext();
    const transform = PLAN_SPACE;
    const plan = session.displayPlan;
    if (plan.fixtures === this.drawnFixtures) return;
    this.drawnFixtures = plan.fixtures;
    const marks = fixtureMarkers(plan);
    // For tests and the CLI: every pin's spot and the wall it is on.
    this.queries.app.entities
      .values()
      .next()
      .value?.setValue(AppState, 'pinsInfo', marks.map((m) => `${m.x},${m.y},${m.z}@${m.wallId ?? 'floor'}`).join('|'));
    for (const c of [...this.pins.children]) {
      if ((c as Sprite).isSprite) disposeTextSprite(c as Sprite);
      else c.removeFromParent();
    }
    for (const m of marks) {
      const fixture = plan.fixtures.find((f) => f.id === m.id)!;
      const info = MARKER_INFO[m.type];
      let mat = this.pinMats.get(info.color);
      if (!mat) {
        mat = new MeshBasicMaterial({ color: info.color });
        this.pinMats.set(info.color, mat);
      }
      const w = planToWorld(transform, m);
      const dot = new Mesh(this.pinGeo, mat);
      dot.position.set(w.x, m.z * INCH_M, w.z);
      dot.scale.set(fixture.width / 4, fixture.height / 4, fixture.depth / 4);
      this.pins.add(dot);
      const label = makeTextSprite(info.name, 0.035);
      label.position.set(w.x, m.z * INCH_M + 0.06, w.z);
      this.pins.add(label);
    }
  }

  private clearPicks(): void {
    this.picks.length = 0;
    this.hud?.clearFrom(0);
    for (const c of [...this.dots.children]) {
      if ((c as Sprite).isSprite) disposeTextSprite(c as Sprite);
      else c.removeFromParent();
    }
    this.live.visible = false;
  }
}
