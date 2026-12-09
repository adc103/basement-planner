import { layerShown } from '../app/show-layers.js';
import { deleteFixture, deleteMeasure, locateOnWall, moveFixtureOnSurface, placeFixture } from '../core/ops.js';
import { resolveFixtureModel } from '../core/builtinModels.js';
import { fixtureFootprint, fixtureTop, fixtureMarkers, objectPreset, objectPresetDimensions } from '../core/fixtures.js';
import { faceAt, findRoomFaces, resolveRooms } from '../core/rooms.js';
import {
  BufferAttribute,
  BufferGeometry,
  createSystem,
  Group,
  DoubleSide,
  Mesh,
  SphereGeometry,
  MeshBasicMaterial,
  Quaternion,
  Vector3,
  VisibilityState,
  type Entity,
  type Sprite,
  ShapeUtils,
  Vector2,
} from '@iwsdk/core';
import { appContext } from '../app/context.js';
import { AppState, Selection, Tool } from '../app-state-component.js';
import { planToWorld, worldToPlan, type PlanTransform } from '../core/alignment.js';
import type { Cutout, Fixture, Plan } from '../core/plan.js';
import { doorClearances, handlesFor, type Handle } from '../core/handles.js';
import { disposeTextSprite, makeTextSprite } from '../ui/text-sprite.js';
import { sub, type Vec2 } from '../core/geom2d.js';
import { detentYaw, snapBoxToWall, surfaceSnap, wallFaces, type Surface, type BoxWallSnap } from '../core/surfaceSnap.js';
import { roomState } from '../app/plan-space.js';
import { FINE_STEP_IN, planeDistance, REACH_MAX_M, REACH_MIN_M, smoothFactor, softReach, stickReach } from '../core/dragReach.js';

/** Up to this far (or 1.5 times the grab distance) the held point is exactly where the ray meets the handle's level, meters. */
const SOFT_REACH_M = 6;
import {
  addOpening,
  clampOpeningOffset,
  deleteCutout,
  deleteOpening,
  deleteWall,
  moveMarker,
  mergeNode,
  moveNode,
  moveOpening,
  moveWall,
  openingOverlaps,
  wallEnds,
  wallLength,
  wallClearLength,
} from '../core/ops.js';
import { pickFixture, pickMeasure, pickWall, type FixturePick, type Ray3, type WallPick } from '../core/pick.js';
import type { Opening } from '../core/plan.js';
import { prismPositions } from '../core/prismMesh.js';
import { slideWallTo } from '../core/slide.js';
import { defaultSnapOptions, primaryAxis, slideSnap, snap } from '../core/snapping.js';
import { SnapVisuals } from '../ui/snap-visuals.js';
import { insideOutline } from '../core/wallFace.js';
import { interaction } from '../input/interaction-router.js';
import { stickAxis } from '../input/manipulation-system.js';
import { formatLength, INCH_M } from '../core/units.js';
import { computeFootprints, footprintPoly, wallPrisms, type WallPrism } from '../core/wallGeometry.js';
import { RibbonStroke } from '../ui/ribbon-stroke.js';
import { setPositions } from '../ui/dynamic-geometry.js';

const COLOR = { select: 0x38bdf8, delete: 0xef4444, door: 0x22c55e, blocked: 0xef4444 };
const DOOR_HEIGHT = 80;
/** A press that moves less than this is a click (select), not a drag. */
const DRAG_START_IN = 1;
/** Frames a press must be held (with no panel pressed) before it becomes a drag. */
const HOLD_FRAMES = 3;
/** Snap reach grows with how far away you hold the thing: about 1.5 in per meter, at least 2 in. */
const snapTolerance = (reachM: number) => Math.max(2, (reachM / INCH_M) * 0.04);
/** Handle radius, meters; aiming tolerance grows with distance. */
const HANDLE_R_M = 0.035;
const HANDLE_COLOR = 0x38bdf8;
const HANDLE_HOVER = 0xfacc15;

/**
 * Shared by every drag: how far away it was grabbed (sets the snap reach and
 * the soft limit), the thumbstick's push or pull (meters), and where the
 * grabbed handle started (plan inches, height inches).
 */
interface DragBase {
  moved: boolean;
  reach: number;
  extra: number;
  grab: Vec2;
  grabZ: number;
}
type FixtureDrag = DragBase & {
  kind: 'fixture'; id: string; shape: 'rect' | 'box';
  offset: Vec2; bottom: number; plane: { point: Vector3; normal: Vector3 } | null;
  pointerZ: number;
  yaw: number;
  rotated: boolean;
  floorBox: boolean;
  flush: BoxWallSnap | null;
};

type Drag =
  | (DragBase & { kind: 'node'; nodeId: string; from?: Vec2; alsoFrom: Vec2[]; offset: Vec2; axis: number; fine: Vec2 })
  | (DragBase & { kind: 'wall'; wallId: string; start: Vec2; ends: { a: Vec2; b: Vec2; thickness: number }; across: number; fine: number })
  | (DragBase & { kind: 'door'; openingId: string; wallId: string; grabAlong: number; startOffset: number; fine: number })
  | FixtureDrag
  | (DragBase & { kind: 'pin'; markerId: string; offset: { x: number; y: number; z: number }; on: Surface | null; faces: ReturnType<typeof wallFaces>; z: number });

interface ArmedPick {
  wall: WallPick | null;
  handle: Handle | null;
  pin: { id: string; reach: number } | null;
  fixture: FixturePick | null;
  measure: ReturnType<typeof pickMeasure>;
}

/**
 * Doors, Select and Delete tools. All aim with the right ray at walls,
 * doors and corners:
 * - Doors: preview a door where the ray meets a wall; pinch to add it.
 * - Select: pinch a wall or door to select it. A selected wall shows a
 *   handle at each end (move that corner) and one in the middle (slide the
 *   wall); a selected door shows one at its center. Only handles drag, so a
 *   stray pinch never moves anything. Moves snap to whole inches and show
 *   live dimensions; the thumbstick nudges the selection an inch at a time.
 * - Delete: pinch a wall or door to remove it.
 */
export class EditToolsSystem extends createSystem({
  app: { required: [AppState] },
}) {
  private highlight!: Mesh;
  private highlightMat!: MeshBasicMaterial;
  private ray: Ray3 = { origin: { x: 0, y: 0, z: 0 }, dir: { x: 0, y: 0, z: -1 } };
  private q = new Quaternion();
  private hoverKey = '';
  private hoverApp?: Entity;
  private readonly acceptsHoverFixture = (f: Fixture) => !!this.hoverApp && this.fixtureVisible(this.hoverApp, f);
  private fixtureHit: FixturePick | null = null;
  private readonly fixtureRibbon = new RibbonStroke(32);
  private readonly fixtureOutline = new Mesh(this.fixtureRibbon.geometry, new MeshBasicMaterial({ color: COLOR.select, side: DoubleSide, depthTest: false, depthWrite: false }));
  private readonly selectionRibbon = new RibbonStroke(32);
  private readonly selectionOutline = new Mesh(this.selectionRibbon.geometry, new MeshBasicMaterial({ color: 0xa2e9ff, side: DoubleSide, depthTest: false, depthWrite: false }));
  private outlinePlan?: Plan;
  private readonly outlineBottom = Array.from({ length: 4 }, () => new Vector3());
  private readonly outlineTop = Array.from({ length: 4 }, () => new Vector3());
  private readonly outlineEdge = [new Vector3(), new Vector3()];
  private readonly outlineTransform = new Vector3(Infinity, Infinity, Infinity);
  private outlineFixture = '';
  private outlineSelected = '';
  private wallHit: WallPick | null = null;
  private snapVis!: SnapVisuals;
  private pHand = new Vector3();
  private pHeld = new Vector3();
  /** What was under the ray when the press began; acted on at release or as a drag. */
  private armed: ArmedPick | null = null;
  private handles: Handle[] = [];
  private handlesKey = '';
  private handleGroup!: Group;
  private handleGeo!: SphereGeometry;
  private handleMats: MeshBasicMaterial[] = [];
  private hoverHandle: Handle | null = null;
  private labels!: Group;
  private labelsKey = '';
  private right = new Vector3();
  private drag: Drag | null = null;
  private pressUi = false;
  private held = 0;

  init(): void {
    this.highlightMat = new MeshBasicMaterial({ color: COLOR.select, transparent: true, opacity: 0.32, depthWrite: false });
    this.highlight = new Mesh(new BufferGeometry(), this.highlightMat);
    this.highlight.name = 'EditHighlight';
    this.highlight.frustumCulled = false;
    this.highlight.renderOrder = 5;
    this.highlight.visible = false;
    this.world.createTransformEntity(this.highlight);
    this.fixtureOutline.name = 'FixtureHoverOutline';
    this.selectionOutline.name = 'FixtureSelectionOutline';
    for (const outline of [this.fixtureOutline, this.selectionOutline]) {
      outline.frustumCulled = false;
      outline.visible = false;
      outline.renderOrder = 20;
      this.world.createTransformEntity(outline);
    }
    this.cleanupFuncs.push(() => {
      this.fixtureRibbon.dispose();
      this.selectionRibbon.dispose();
      this.fixtureOutline.material.dispose();
      this.selectionOutline.material.dispose();
      this.highlight.geometry.dispose();
      this.highlightMat.dispose();
    });
    this.snapVis = new SnapVisuals(this.world, 'EditSnap');
    this.cleanupFuncs.push(() => this.snapVis.dispose());
    this.handleGroup = new Group();
    this.handleGroup.name = 'SelectionHandles';
    this.world.createTransformEntity(this.handleGroup);
    this.handleGeo = new SphereGeometry(HANDLE_R_M, 20, 14);
    this.labels = new Group();
    this.labels.name = 'DragDimensions';
    this.world.createTransformEntity(this.labels);
    // A changed plan can change what the highlight should show.
    const unsubscribe = appContext().session.store.subscribe(() => {
      this.hoverKey = '';
    });
    this.cleanupFuncs.push(unsubscribe);
  }

  update(delta: number): void {
    this.dt = delta;
    const app = this.queries.app.entities.values().next().value;
    if (!app) return;
    // Nothing to point at while the plan's place in the room is being restored (or is lost).
    if (!roomState.ready) {
      this.setHandles([]);
      this.snapVis.hide();
      this.highlight.visible = this.fixtureOutline.visible = this.selectionOutline.visible = false;
      if (this.drag) this.cancelDrag();
      return;
    }
    // With no tool on, a pinch selects (selecting is the default, not a tool you pick).
    const picked = app.getValue(AppState, 'tool');
    const tool = picked === Tool.None || (picked === Tool.Workspace && !app.getValue(AppState, 'workspaceMarking') && !app.getValue(AppState, 'workspaceCamera')) ? Tool.Select : picked;
    const inXR = this.world.visibilityState.peek() !== VisibilityState.NonImmersive;
    if (!inXR || (tool !== Tool.Doors && tool !== Tool.Select && tool !== Tool.Delete && tool !== Tool.FixtureRect && tool !== Tool.FixtureBox)) {
      this.cancelDrag();
      this.snapVis.hideHeld();
      this.setHighlight('', null);
      this.fixtureOutline.visible = this.selectionOutline.visible = false;
      this.setHandles([]);
      this.setLabels('', []);
      return;
    }

    if (tool !== Tool.Select) this.cancelDrag();
    this.updateRay();
    const { session, transform } = appContext();
    const plan = session.store.plan;
    if (tool === Tool.Select) this.refreshHandles(app);
    else this.setHandles([]);
    if (!this.drag) {
      // Pointing at a panel: nothing in the room is aimed at.
      this.wallHit = !interaction.roomPointerActive ? null : pickWall(plan, transform, this.ray, 20, tool === Tool.Select);
      this.setHover(tool === Tool.Select && interaction.roomPointerActive ? this.handleUnderRay() : null);
      // Handles and point pins are explicit visible grab targets (drawn on
      // top of surfaces). Keep them accessible even when a scanned box spans
      // the ray in front; otherwise pick the nearest fixture/wall surface.
      this.pinHit = tool === Tool.Select && interaction.roomPointerActive && !this.hoverHandle ? this.pinUnderRay() : null;
      this.hoverApp = app;
      this.fixtureHit = interaction.roomPointerActive && !this.hoverHandle && !this.pinHit && (tool === Tool.Select || tool === Tool.Delete)
        ? pickFixture(plan, transform, this.ray, (this.wallHit?.distance ?? 15) + 0.04, this.acceptsHoverFixture) : null;
      if (tool === Tool.Select && interaction.roomPointerActive) this.nudge(app);
    }

    const sel = this.input.xr.getSelectState('right');
    const pressed = interaction.selectBlocked;
    if (sel.start) {
      this.pressUi = pressed || !interaction.roomPointerActive;
      this.held = 0;
      const picking = !this.pressUi && (tool === Tool.Select || tool === Tool.Delete);
      const maxDistance = this.wallHit ? this.wallHit.distance + 0.04 : 15;
      const fixture = picking ? this.fixtureHit : null;
      const measure = picking && layerShown(app, 'measures') ? pickMeasure(plan, transform, this.ray, maxDistance) : null;
      this.armed = {
        wall: this.wallHit,
        handle: this.hoverHandle,
        pin: this.pinHit,
        fixture: measure && fixture && measure.distance < fixture.distance ? null : fixture,
        measure,
      };
    }
    if (sel.active || sel.end) {
      if (pressed) this.pressUi = true;
      this.held += 1;
      // Holding a handle (not a panel press) starts its drag after a few frames.
      if (this.armed?.handle && !this.pressUi && tool === Tool.Select && sel.active && this.held >= HOLD_FRAMES) {
        this.beginDrag(this.armed.handle);
        this.armed = null;
      } else if (this.armed?.pin && !this.pressUi && tool === Tool.Select && sel.active && this.held >= HOLD_FRAMES) {
        this.beginPinDrag(this.armed.pin.id, this.armed.pin.reach);
        this.armed = null;
      } else if (this.armed?.fixture && !this.pressUi && tool === Tool.Select && sel.active && this.held >= HOLD_FRAMES) {
        if (this.beginFixtureDrag(this.armed.fixture)) {
          const f = this.armed.fixture.fixture;
          // While chat is open, update the scene context immediately. Outside
          // chat defer a new Inspector until release so it cannot steal the drag.
          if (app.getValue(AppState, 'workspaceOpen')) this.selectItem(app, f.category === 'soffit' ? Selection.Soffit : Selection.Fixture, f.id);
          this.armed = null;
        }
      }
    }
    interaction.objectDrag = this.drag !== null;
    if (this.drag && sel.active && interaction.roomPointerActive) {
      this.dragStick(this.drag);
      this.continueDrag(app);
      this.dragLabels();
      this.showPointer();
    }
    if (sel.end) {
      if (this.drag) this.endDrag(app);
      else if (this.armed && !this.pressUi && !this.armed.handle) {
        if (this.armed.pin) this.selectItem(app, Selection.Pin, this.armed.pin.id);
        else this.click(app, tool, this.armed);
      }
      this.armed = null;
    }

    this.refreshFixtureOutlines(app, tool);
    this.handleGroup.visible = interaction.roomPointerActive;
    if (!interaction.roomPointerActive) {
      this.setHighlight('', null);
      this.snapVis.hide();
      this.setLabels('', []);
    } else {
      this.drawHover(tool);
      if (!this.drag) this.aimPointer();
    }
  }

  /**
   * Not dragging: a line from the hand to what the ray is on (a handle or a
   * wall), so you can see what a pinch will pick. Hidden on a panel, where
   * the panel ray shows instead, and when the ray is on nothing.
   */
  private aimPointer(): void {
    if (!interaction.roomPointerActive) return this.snapVis.hideHeld();
    let reach = 0;
    if (this.hoverHandle) reach = this.reachTo(this.hoverHandle);
    else if (this.pinHit) reach = this.pinHit.reach;
    else if (this.fixtureHit) reach = this.fixtureHit.distance;
    else if (this.wallHit) reach = this.wallHit.distance;
    if (reach <= 0) return this.snapVis.hideHeld();
    this.pHand.set(this.ray.origin.x, this.ray.origin.y, this.ray.origin.z);
    if (this.hoverHandle) {
      // Onto the handle itself (the ray only passes near it).
      const w = planToWorld(appContext().transform, this.hoverHandle);
      this.pHeld.set(w.x, this.hoverHandle.z * INCH_M, w.z);
    } else this.pHeld.set(this.ray.origin.x + this.ray.dir.x * reach, this.ray.origin.y + this.ray.dir.y * reach, this.ray.origin.z + this.ray.dir.z * reach);
    this.pDir.set(this.ray.dir.x, this.ray.dir.y, this.ray.dir.z);
    this.snapVis.showHeld(this.pHand, this.pHeld, this.pDir);
  }

  /**
   * While dragging, the pointer: a curve leaving the hand along the ray and
   * landing on the handle where it really is, after snapping and limits (not
   * where the hand points), so what you see is what you hold.
   */
  private showPointer(): void {
    const drag = this.drag;
    if (!drag) return;
    const p = this.heldHandle(drag);
    if (!p) return;
    const w = planToWorld(appContext().transform, p);
    this.pHand.set(this.ray.origin.x, this.ray.origin.y, this.ray.origin.z);
    this.pHeld.set(w.x, (drag.kind === 'pin' ? drag.z : drag.kind === 'fixture' ? drag.pointerZ : drag.grabZ) * INCH_M, w.z);
    this.pDir.set(this.ray.dir.x, this.ray.dir.y, this.ray.dir.z);
    this.snapVis.showHeld(this.pHand, this.pHeld, this.pDir);
  }

  /** Where the grabbed handle is now (plan inches). */
  private heldHandle(drag: Drag): Vec2 | null {
    const plan = appContext().session.store.plan;
    if (drag.kind === 'node') {
      const n = plan.nodes.find((x) => x.id === drag.nodeId);
      return n ? { x: n.x, y: n.y } : null;
    }
    if (drag.kind === 'wall') {
      const { a, b } = drag.ends;
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      return { x: drag.grab.x - ((b.y - a.y) / len) * drag.across, y: drag.grab.y + ((b.x - a.x) / len) * drag.across };
    }
    if (drag.kind === 'pin') {
      const m = fixtureMarkers(plan).find((x) => x.id === drag.markerId);
      return m ? { x: m.x, y: m.y } : null;
    }
    if (drag.kind === 'fixture') {
      const fixture = plan.fixtures.find((f) => f.id === drag.id);
      return fixture ? this.fixtureCenter(plan, fixture) : null;
    }
    const door = plan.openings.find((o) => o.id === drag.openingId);
    const wall = plan.walls.find((w) => w.id === drag.wallId);
    if (!door || !wall) return null;
    const { a, b } = wallEnds(plan, wall);
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const k = door.offset - drag.startOffset;
    return { x: drag.grab.x + ((b.x - a.x) / len) * k, y: drag.grab.y + ((b.y - a.y) / len) * k };
  }

  /**
   * Thumbstick while holding: forward/back pushes the held thing away or
   * pulls it in (the reach), left/right steps it a quarter inch along what it
   * can move along, toward that side of your view.
   */
  private dragStick(drag: Drag): void {
    const pad = this.input.gamepads?.right;
    if (!pad) return;
    const axes = pad.getAxesValues('xr-standard-thumbstick') as { x: number; y: number } | undefined;
    if (axes) {
      drag.extra = stickReach(drag.extra, axes.y, this.dt, -drag.reach, REACH_MAX_M);
      if (drag.kind === 'fixture' && drag.floorBox) {
        const rotation = stickAxis(axes.x) * this.dt * 1.8;
        if (rotation !== 0) {
          drag.rotated = true;
          drag.yaw += rotation;
        }
      }
    }
    const left = pad.getAxesEnteringLeft('xr-standard-thumbstick');
    const right = pad.getAxesEnteringRight('xr-standard-thumbstick');
    if (!left && !right) return;
    const step = (right ? 1 : -1) * FINE_STEP_IN;
    const rv = this.viewRight();
    const plan = appContext().session.store.plan;
    if (drag.kind === 'pin' || drag.kind === 'fixture') return;
    if (drag.kind === 'node') {
      // Along the room axis nearest your view's right.
      const ax = { x: Math.cos(drag.axis), y: Math.sin(drag.axis) };
      const ay = { x: -ax.y, y: ax.x };
      const use = Math.abs(rv.x * ax.x + rv.y * ax.y) >= Math.abs(rv.x * ay.x + rv.y * ay.y) ? ax : ay;
      const sgn = rv.x * use.x + rv.y * use.y >= 0 ? 1 : -1;
      drag.fine = { x: drag.fine.x + use.x * step * sgn, y: drag.fine.y + use.y * step * sgn };
    } else if (drag.kind === 'wall') {
      const { a, b } = drag.ends;
      const n = { x: -(b.y - a.y), y: b.x - a.x };
      drag.fine += (n.x * rv.x + n.y * rv.y >= 0 ? 1 : -1) * step;
    } else {
      const wall = plan.walls.find((w) => w.id === drag.wallId);
      if (!wall) return;
      const { a, b } = wallEnds(plan, wall);
      drag.fine += ((b.x - a.x) * rv.x + (b.y - a.y) * rv.y >= 0 ? 1 : -1) * step;
    }
  }

  /** Your view's right, as a plan direction. */
  private viewRight(): Vec2 {
    const transform = appContext().transform;
    this.player.head.getWorldQuaternion(this.q);
    this.right.set(1, 0, 0).applyQuaternion(this.q);
    const o0 = worldToPlan(transform, { x: 0, z: 0 });
    const r1 = worldToPlan(transform, { x: this.right.x, z: this.right.z });
    return { x: r1.x - o0.x, y: r1.y - o0.y };
  }

  private updateRay(): void { this.ray = interaction.ray; }

  /**
   * The point held at the grab distance along the ray, in plan inches: the
   * grabbed thing follows your hand like it is on the end of a stick, instead
   * of following the ray's far-off floor hit (which swings metres for a small
   * wrist turn when aiming at something waist high).
   */
  /**
   * Where the dragged handle is now: where the ray meets the level plane at
   * the handle's height, so pointing further away pushes it further (no need
   * to walk or reach). Falls back to holding it at its grab distance when the
   * ray runs nearly level or that point is very far off.
   */
  /** Height of the handle about to be grabbed, inches (before the drag exists). */
  private grabZ = 0;

  private heldPoint(reach: number): Vec2 {
    const o = this.ray.origin;
    const d = this.ray.dir;
    // Where the ray meets the handle's level, eased far off (see dragReach), plus the thumbstick's push.
    const planeY = (this.drag?.grabZ ?? this.grabZ) * INCH_M;
    const soft = Math.max(SOFT_REACH_M, reach * 1.5);
    // A pin moves up and down a wall too: held on the end of the ray (a stick), not on a level.
    const along = this.drag?.kind === 'pin' ? reach : softReach(planeDistance(o.y, d.y, planeY), soft);
    const t = Math.max(REACH_MIN_M, along + (this.drag?.extra ?? 0));
    const tx = o.x + d.x * t, ty = o.y + d.y * t, tz = o.z + d.z * t;
    if (!this.drag || !this.smoothOn) {
      // First frame of a drag (and outside drags): exactly on the ray.
      this.held3.set(tx, ty, tz);
      this.smoothOn = !!this.drag;
    } else {
      const dx = tx - this.held3.x, dy = ty - this.held3.y, dz = tz - this.held3.z;
      const speed = Math.hypot(dx, dy, dz) / Math.max(1e-3, this.dt);
      const k = smoothFactor(this.dt, speed);
      this.held3.set(this.held3.x + dx * k, this.held3.y + dy * k, this.held3.z + dz * k);
    }
    return worldToPlan(appContext().transform, { x: this.held3.x, z: this.held3.z });
  }

  /** The held point along the ray, smoothed while dragging (world meters). */
  private held3 = new Vector3();
  private smoothOn = false;
  private dt = 1 / 72;
  private pDir = new Vector3();

  private reachTo(h: Handle): number {
    const w = planToWorld(appContext().transform, h);
    return Math.hypot(w.x - this.ray.origin.x, h.z * INCH_M - this.ray.origin.y, w.z - this.ray.origin.z);
  }

  /** Where the ray meets the floor, in plan inches. */
  private floorPoint(): Vec2 | null {
    if (this.ray.dir.y > -0.02) return null;
    const t = -this.ray.origin.y / this.ray.dir.y;
    if (t <= 0 || t > 15) return null;
    return worldToPlan(appContext().transform, {
      x: this.ray.origin.x + this.ray.dir.x * t,
      z: this.ray.origin.z + this.ray.dir.z * t,
    });
  }

  // --- Clicks ----------------------------------------------------------------

  private fixtureVisible(app: Entity, fixture: Fixture): boolean {
    if (fixture.shape === 'rect') {
      const modeled = fixture.assetId && resolveFixtureModel(appContext().session.store.plan.models, fixture.assetId);
      return layerShown(app, 'pictures') && (!modeled || layerShown(app, 'fixtures'));
    }
    if (fixture.shape !== 'box') return false;
    return layerShown(app, fixture.category === 'soffit' ? 'ceilings' : 'fixtures');
  }

  private click(app: Entity, tool: string, at: ArmedPick): void {
    const { store } = appContext().session;
    const plan = store.plan;
    const hit = at.wall;
    if (tool === Tool.FixtureRect || tool === Tool.FixtureBox) {
      const shape = tool === Tool.FixtureRect ? 'rect' : 'box';
      const selected = objectPreset(app.getValue(AppState, 'objectPreset'));
      const preset = selected?.shape === shape ? selected : objectPreset(shape === 'rect' ? 'wall-frame' : 'custom-box');
      if (preset?.shape !== 'rect' && preset?.shape !== 'box') return;
      const dims = objectPresetDimensions(plan.settings, preset);
      const common = { ...dims, kind: 'new' as const, category: preset.category, label: preset.label, assetId: preset.assetId };
      let id: string | undefined;
      if (preset.shape === 'rect') {
        if (!hit) return this.say(app, 'Point at a wall.');
        if (dims.width > hit.length || dims.height > hit.wall.height) return this.say(app, `${preset.label} does not fit on that wall.`);
        const offset = Math.max(dims.width / 2, Math.min(hit.length - dims.width / 2, hit.along));
        const elevation = preset.elevation === 'aim' ? hit.height - dims.height / 2 : preset.elevation;
        const z = Math.max(0, Math.min(hit.wall.height - dims.height, elevation));
        const here = worldToPlan(appContext().transform, this.ray.origin);
        const side = locateOnWall(plan, hit.wall, here).across < 0 ? -1 : 1;
        id = store.edit(`Place ${preset.label}`, (draft) => placeFixture(draft, {
          ...common, shape: 'rect', x: 0, y: 0, z, attachment: { kind: 'wall', wallId: hit.wall.id, offset, side },
        }));
      } else {
        const floor = this.floorPoint();
        if (!floor) return this.say(app, 'Point at the floor.');
        id = store.edit(`Place ${preset.label}`, (draft) => placeFixture(draft, {
          ...common, ...floor, shape: 'box', z: 0, attachment: { kind: 'floor' },
        }));
      }
      if (id) {
        app.setValue(AppState, 'tool', Tool.None);
        this.selectItem(app, Selection.Fixture, id);
        this.say(app, `${preset.label} added.`);
      }
      return;
    }
    if (tool === Tool.Select || tool === Tool.Delete) {
      const { fixture, measure } = at;
      if (measure && (!fixture || measure.distance < fixture.distance)) {
        const id = measure.measure.id;
        if (tool === Tool.Select) return this.selectItem(app, Selection.Measure, id);
        store.edit('Delete measurement', (d) => deleteMeasure(d, id));
        return this.clearSelection(app, id);
      }
      if (fixture) {
        const id = fixture.fixture.id;
        if (tool === Tool.Select) return this.selectItem(app, fixture.fixture.category === 'soffit' ? Selection.Soffit : Selection.Fixture, id);
        store.edit('Delete fixture', (d) => deleteFixture(d, id));
        this.clearSelection(app, id);
        return this.say(app, 'Fixture deleted.');
      }
    }
    // A cut-out under the ray in a real wall comes before the wall itself.
    const cut = hit && (tool === Tool.Select || tool === Tool.Delete) ? plan.cutouts.find((c) => c.wallId === hit.wall.id && insideOutline({ u: hit.along, v: hit.height }, c.points)) : undefined;
    if (cut) {
      const id = cut.id;
      if (tool === Tool.Delete) {
        store.edit('Delete cut-out', (d) => deleteCutout(d, id));
        this.clearSelection(app, id);
        return this.say(app, 'Cut-out deleted.');
      }
      return this.selectItem(app, Selection.Cutout, id);
    }
    if (tool === Tool.Delete) {
      if (!hit) return this.say(app, 'Point at a wall, door, cut-out or soffit to delete it.');
      if (hit.opening) {
        const id = hit.opening.id;
        store.edit('Delete door', (d) => deleteOpening(d, id));
        return this.say(app, 'Door deleted.');
      }
      const id = hit.wall.id;
      store.edit('Delete wall', (d) => deleteWall(d, id));
      this.clearSelection(app, id);
      return this.say(app, 'Wall deleted.');
    }
    if (tool === Tool.Doors) {
      if (!hit) return this.say(app, 'Point at a wall to add a door.');
      const width = app.getValue(AppState, 'doorWidth') ?? 32;
      const isDoor = app.getValue(AppState, 'doorIsDoor') ?? true;
      const wallId = hit.wall.id;
      const offset = hit.along;
      const id = store.edit(isDoor ? 'Add door' : 'Add opening', (d) =>
        addOpening(d, { wallId, type: isDoor ? 'door' : 'opening', offset, width, height: DOOR_HEIGHT }),
      );
      return this.say(app, id ? `${formatLength(width)} ${isDoor ? 'door' : 'opening'} added.` : 'No room for it there.');
    }
    if (tool === Tool.Select) {
      if (hit?.opening) return this.selectItem(app, Selection.Door, hit.opening.id);
      if (hit) return this.selectItem(app, Selection.Wall, hit.wall.id);
      const floor = this.floorPoint();
      if (floor && plan.rooms.length) {
        const faces = findRoomFaces(plan);
        const face = faceAt(faces, floor);
        const named = face && resolveRooms(plan, faces).find((room) => room.face?.key === face.key);
        if (named) return this.selectItem(app, Selection.Room, named.room.id);
      }
      this.selectItem(app, Selection.None, '');
    }
  }

  private selectItem(app: Entity, kind: (typeof Selection)[keyof typeof Selection], id: string): void {
    app.setValue(AppState, 'selectedKind', kind);
    app.setValue(AppState, 'selectedId', id);
    if (kind === Selection.None) this.say(app, 'Nothing selected.');
  }

  private clearSelection(app: Entity, removedId: string): void {
    if (app.getValue(AppState, 'selectedId') === removedId) this.selectItem(app, Selection.None, '');
  }

  // --- Handles ----------------------------------------------------------------

  /** Rebuild the handle spheres when the selection, plan or alignment changes. */
  private refreshHandles(app: Entity): void {
    const { session, transform } = appContext();
    const plan = session.store.plan;
    const kind = app.getValue(AppState, 'selectedKind') ?? Selection.None;
    const id = app.getValue(AppState, 'selectedId') ?? '';
    const key = `${kind}:${id}:${plan.updatedAt}:${transform.theta},${transform.tx},${transform.tz}`;
    if (key === this.handlesKey) return;
    this.handlesKey = key;
    this.setHandles(handlesFor(plan, kind, id));
    let info = '';
    let yaw = 0;
    const w = kind === Selection.Wall ? plan.walls.find((x) => x.id === id) : undefined;
    if (w) {
      const { a, b } = wallEnds(plan, w);
      info = [a.x, a.y, b.x, b.y].map((v) => v.toFixed(2)).join(',');
    }
    const o = kind === Selection.Door ? plan.openings.find((x) => x.id === id) : undefined;
    if (o) info = `${o.wallId}@${o.offset.toFixed(2)}`;
    if (kind === Selection.Fixture || kind === Selection.Soffit) {
      const f = plan.fixtures.find((item) => item.id === id);
      if (f?.shape === 'rect') info = [f.attachment.offset, f.z].map((v) => v.toFixed(2)).join(',');
      if (f?.shape === 'box') { info = [f.x, f.y, f.z].map((v) => v.toFixed(2)).join(','); yaw = f.yaw; }
    }
    app.setValue(AppState, 'selectionInfo', info);
    app.setValue(AppState, 'selectedYaw', yaw);
  }

  private setHandles(handles: Handle[]): void {
    if (!handles.length && !this.handles.length) return;
    if (!handles.length) this.handlesKey = '';
    this.handles = handles;
    const { transform } = appContext();
    while (this.handleGroup.children.length > handles.length) this.handleGroup.children.at(-1)!.removeFromParent();
    while (this.handleGroup.children.length < handles.length) {
      const mat = this.handleMats[this.handleGroup.children.length] ??= new MeshBasicMaterial({ color: HANDLE_COLOR, depthTest: false, transparent: true, opacity: 0.9 });
      const m = new Mesh(this.handleGeo, mat);
      m.renderOrder = 20;
      this.handleGroup.add(m);
    }
    handles.forEach((h, i) => {
      const w = planToWorld(transform, h);
      const m = this.handleGroup.children[i] as Mesh;
      m.position.set(w.x, h.z * INCH_M, w.z);
      // The wall's slide handle is a flatter disc-like blob so it reads differently from corners.
      m.scale.set(1, h.kind === 'wall' ? 0.6 : 1, 1);
    });
    this.setHover(this.hoverHandle && handles.includes(this.hoverHandle) ? this.hoverHandle : null);
  }

  /** The handle the ray passes closest to, within reach (more forgiving far away). */
  private handleUnderRay(): Handle | null {
    const r = this.ray;
    let best: { h: Handle; miss: number } | null = null;
    this.handles.forEach((h, i) => {
      const p = (this.handleGroup.children[i] as Mesh).position;
      const vx = p.x - r.origin.x;
      const vy = p.y - r.origin.y;
      const vz = p.z - r.origin.z;
      const t = vx * r.dir.x + vy * r.dir.y + vz * r.dir.z;
      if (t <= 0) return;
      const miss = Math.hypot(vx - r.dir.x * t, vy - r.dir.y * t, vz - r.dir.z * t);
      const reach = HANDLE_R_M * 1.6 + t * 0.02;
      if (miss < reach && (!best || miss < best.miss)) best = { h, miss };
    });
    return (best as { h: Handle } | null)?.h ?? null;
  }

  private setHover(h: Handle | null): void {
    this.hoverHandle = h;
    this.handles.forEach((x, i) => {
      const m = this.handleGroup.children[i] as Mesh | undefined;
      if (!m) return;
      (m.material as MeshBasicMaterial).color.setHex(x === h ? HANDLE_HOVER : HANDLE_COLOR);
      const s = x === h ? 1.35 : 1;
      m.scale.set(s, (x.kind === 'wall' ? 0.6 : 1) * s, s);
    });
  }

  /** Thumbstick left/right moves the selected wall or door one inch, toward that side of your view. */
  private nudge(app: Entity): void {
    const pad = this.input.gamepads?.right;
    if (!pad) return;
    const left = pad.getAxesEnteringLeft('xr-standard-thumbstick');
    const right = pad.getAxesEnteringRight('xr-standard-thumbstick');
    if (!left && !right) return;
    const kind = app.getValue(AppState, 'selectedKind');
    const id = app.getValue(AppState, 'selectedId') ?? '';
    const { session, transform } = appContext();
    const { store } = session;
    const plan = store.plan;
    // Your view's right, in plan space.
    this.player.head.getWorldQuaternion(this.q);
    this.right.set(1, 0, 0).applyQuaternion(this.q);
    const o0 = worldToPlan(transform, { x: 0, z: 0 });
    const r1 = worldToPlan(transform, { x: this.right.x, z: this.right.z });
    const rv = { x: r1.x - o0.x, y: r1.y - o0.y };
    const step = right ? 1 : -1;
    if (kind === Selection.Wall) {
      const wall = plan.walls.find((w) => w.id === id);
      if (!wall) return;
      const { a, b } = wallEnds(plan, wall);
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      let n = { x: -(b.y - a.y) / len, y: (b.x - a.x) / len };
      if (n.x * rv.x + n.y * rv.y < 0) n = { x: -n.x, y: -n.y };
      store.edit('Nudge wall', (d) => moveWall(d, id, { x: n.x * step, y: n.y * step }));
      this.say(app, `Wall nudged 1 in. ${this.wallSummary(id)}`);
    } else if (kind === Selection.Door) {
      const door = plan.openings.find((o) => o.id === id);
      const wall = door && plan.walls.find((w) => w.id === door.wallId);
      if (!door || !wall) return;
      const { a, b } = wallEnds(plan, wall);
      const along = (b.x - a.x) * rv.x + (b.y - a.y) * rv.y >= 0 ? step : -step;
      const ok = store.edit('Nudge door', (d) => moveOpening(d, id, door.offset + along));
      const c = doorClearances(store.plan, id);
      this.say(app, ok && c ? `Door: ${formatLength(c.fromA)} | ${formatLength(c.fromB)} to the corners.` : 'The door is at the end of its wall.');
    }
  }

  private alongWall(wallId: string, p: Vec2): number {
    const plan = appContext().session.store.plan;
    const w = plan.walls.find((x) => x.id === wallId);
    if (!w) return 0;
    const { a, b } = wallEnds(plan, w);
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / len;
  }

  private wallSummary(wallId: string): string {
    const plan = appContext().session.store.plan;
    const w = plan.walls.find((x) => x.id === wallId);
    if (!w) return '';
    return `${formatLength(wallClearLength(plan, w))} long.`;
  }

  // --- Drags -----------------------------------------------------------------

  private beginDrag(h: Handle): void {
    this.smoothOn = false;
    this.grabZ = h.z;
    const { store } = appContext().session;
    const plan = store.plan;
    if (h.kind === 'node') {
      // A corner moves like drawing its walls: angle (90 degree) and length snaps from every wall's other end.
      const walls = plan.walls.filter((w) => w.a === h.nodeId || w.b === h.nodeId);
      const others: Vec2[] = [];
      for (const w of walls) {
        const other = plan.nodes.find((n) => n.id === (w.a === h.nodeId ? w.b : w.a));
        if (other) others.push({ x: other.x, y: other.y });
      }
      const reach = this.reachTo(h);
      const held = this.heldPoint(reach);
      // The room's axis as it was: the dragged walls must not tilt their own guides.
      this.drag = { kind: 'node', nodeId: h.nodeId, moved: false, from: others[0], alsoFrom: others.slice(1), reach, extra: 0, offset: { x: h.x - held.x, y: h.y - held.y }, axis: primaryAxis(plan), grab: { x: h.x, y: h.y }, grabZ: h.z, fine: { x: 0, y: 0 } };
      store.begin('Move corner');
    } else if (h.kind === 'door') {
      const reach = this.reachTo(h);
      const door = plan.openings.find((o) => o.id === h.openingId);
      if (!door) return;
      this.drag = { kind: 'door', openingId: h.openingId, wallId: h.wallId, moved: false, reach, extra: 0, grabAlong: this.alongWall(h.wallId, this.heldPoint(reach)), startOffset: door.offset, grab: { x: h.x, y: h.y }, grabZ: h.z, fine: 0 };
      store.begin('Move door');
    } else {
      const reach = this.reachTo(h);
      const wall = plan.walls.find((w) => w.id === h.wallId);
      if (!wall) return;
      this.drag = { kind: 'wall', wallId: h.wallId, start: this.heldPoint(reach), moved: false, reach, extra: 0, ends: { ...wallEnds(plan, wall), thickness: wall.thickness }, across: 0, grab: { x: h.x, y: h.y }, grabZ: h.z, fine: 0 };
      store.begin('Move wall');
    }
  }

  /** Live dimensions while dragging: wall lengths at a moving corner, distance slid, door clearances. */
  private dragLabels(): void {
    const drag = this.drag;
    if (!drag || !drag.moved) return this.setLabels('', []);
    const { session, transform } = appContext();
    const plan = session.store.plan;
    const items: { text: string; at: Vec2; z: number }[] = [];
    const wallLabel = (wallId: string) => {
      const w = plan.walls.find((x) => x.id === wallId);
      if (!w) return;
      const { a, b } = wallEnds(plan, w);
      items.push({ text: formatLength(wallClearLength(plan, w)), at: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, z: 50 });
    };
    if (drag.kind === 'node') for (const w of plan.walls) if (w.a === drag.nodeId || w.b === drag.nodeId) wallLabel(w.id);
    if (drag.kind === 'wall') {
      wallLabel(drag.wallId);
      for (const w of plan.walls) {
        const own = plan.walls.find((x) => x.id === drag.wallId);
        if (own && w.id !== own.id && (w.a === own.a || w.b === own.a || w.a === own.b || w.b === own.b)) wallLabel(w.id);
      }
    }
    if (drag.kind === 'door') {
      const c = doorClearances(plan, drag.openingId);
      const h = handlesFor(plan, 'door', drag.openingId)[0];
      if (c && h) items.push({ text: `${formatLength(c.fromA)} | ${formatLength(c.fromB)}`, at: h, z: 90 });
    }
    const key = items.map((i) => `${i.text}@${Math.round(i.at.x)},${Math.round(i.at.y)}`).join(';');
    this.setLabels(key, items.map((i) => ({ ...i, world: planToWorld(transform, i.at) })));
  }

  private setLabels(key: string, items: { text: string; z: number; world: { x: number; z: number } }[]): void {
    if (key === this.labelsKey) return;
    this.labelsKey = key;
    for (const c of [...this.labels.children]) disposeTextSprite(c as Sprite);
    for (const i of items) {
      const s = makeTextSprite(i.text, 0.06);
      s.position.set(i.world.x, i.z * INCH_M, i.world.z);
      this.labels.add(s);
    }
  }

  private continueDrag(app: Entity): void {
    const drag = this.drag!;
    const { session, transform } = appContext();
    const { store } = session;
    const plan = store.plan;
    if (drag.kind === 'pin') return this.continuePinDrag(app, drag);
    if (drag.kind === 'fixture') return this.continueFixtureDrag(app, drag);
    if (drag.kind === 'node') {
      const held = this.heldPoint(drag.reach);
      const raw = { x: held.x + drag.offset.x, y: held.y + drag.offset.y };
      const node = plan.nodes.find((n) => n.id === drag.nodeId);
      if (!node) return this.cancelDrag();
      const result = snap(plan, raw, {
        ...defaultSnapOptions,
        tolerance: snapTolerance(drag.reach),
        grid: 1,
        from: drag.from,
        alsoFrom: drag.alsoFrom,
        axisAngle: drag.axis,
        excludeNodeId: drag.nodeId,
        drawThickness: plan.settings.wallThickness,
      });
      const fine = drag.fine.x !== 0 || drag.fine.y !== 0;
      const snapped = { x: Math.round((result.point.x + drag.fine.x) * 4) / 4, y: Math.round((result.point.y + drag.fine.y) * 4) / 4 };
      if (snapped.x === node.x && snapped.y === node.y) return;
      if (!drag.moved && !fine && Math.hypot(snapped.x - node.x, snapped.y - node.y) < DRAG_START_IN) return;
      drag.moved = true;
      const ok = store.edit('Move corner', (d) => {
        moveNode(d, drag.nodeId, snapped);
        return true;
      });
      // Refused (a door would not fit): no snap shown for a spot the corner never reached.
      if (!ok) return this.snapVis.hideSnap();
      this.snapVis.showSnap(result);
      app.setValue(AppState, 'message', result.kind === 'endpoint' ? 'Release to join these corners.' : 'Moving corner. Drop it on another corner to join them.');
    } else if (drag.kind === 'wall') {
      const delta = sub(this.heldPoint(drag.reach), drag.start);
      // Slide only across the wall so it stays parallel; it lines up with other
      // corners and wall faces when close, whole inches otherwise.
      if (!plan.walls.some((w) => w.id === drag.wallId)) return this.cancelDrag();
      const { a, b } = drag.ends;
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const n = { x: -(b.y - a.y) / len, y: (b.x - a.x) / len };
      const raw = delta.x * n.x + delta.y * n.y;
      if (!drag.moved && drag.fine === 0 && Math.abs(raw) < DRAG_START_IN) return;
      drag.moved = true;
      const snapped = slideSnap(plan, drag.wallId, drag.ends, raw, snapTolerance(drag.reach));
      // Quarter-inch steps from the thumbstick go on top (and leave any line-up behind).
      const s = drag.fine === 0 ? snapped : { across: snapped.across + drag.fine, guide: null };
      const step = s.across - drag.across;
      if (step === 0) return;
      // Only a slide the plan accepted moves our idea of where the wall is:
      // after a refused one (a door would not fit) the next frame measures
      // from where the wall really stands, so backing off works as expected.
      const now = slideWallTo(store, drag.wallId, n, drag.across, s.across);
      if (now !== s.across) {
        this.snapVis.hideSnap();
        return; // the refusal's reason is already on screen
      }
      drag.across = now;
      if (s.guide) {
        const mid = { x: (a.x + b.x) / 2 + n.x * s.across, y: (a.y + b.y) / 2 + n.y * s.across };
        this.snapVis.showGuides(mid, [{ origin: s.guide.p, d: s.guide.d }]);
      } else this.snapVis.hideSnap();
      app.setValue(AppState, 'message', s.guide ? 'Lined up. Release to keep it here.' : 'Sliding wall.');
    } else {
      const door = plan.openings.find((o) => o.id === drag.openingId);
      if (!door) return this.cancelDrag();
      let offset = Math.round(drag.startOffset + this.alongWall(drag.wallId, this.heldPoint(drag.reach)) - drag.grabAlong) + drag.fine;
      // Centred on its wall when close.
      const host = plan.walls.find((w) => w.id === drag.wallId);
      const mid = host ? wallLength(plan, host) / 2 : null;
      if (drag.fine === 0 && mid !== null && Math.abs(offset - mid) <= snapTolerance(drag.reach)) offset = Math.round(mid * 4) / 4;
      if (offset === door.offset) return;
      if (!drag.moved && Math.abs(offset - door.offset) < DRAG_START_IN) return;
      drag.moved = true;
      store.edit('Move door', (d) => void moveOpening(d, drag.openingId, offset));
      app.setValue(AppState, 'message', 'Sliding door.');
    }
  }

  /** The pin under the ray (its marker within a few centimeters of it, nearer than any wall hit). */
  private pinUnderRay(): { id: string; reach: number } | null {
    const { session, transform } = appContext();
    const r = this.ray;
    let best: { id: string; reach: number; miss: number } | null = null;
    for (const m of fixtureMarkers(session.store.plan)) {
      const w = planToWorld(transform, m);
      const vx = w.x - r.origin.x;
      const vy = m.z * INCH_M - r.origin.y;
      const vz = w.z - r.origin.z;
      const t = vx * r.dir.x + vy * r.dir.y + vz * r.dir.z;
      if (t <= 0) continue;
      const miss = Math.hypot(vx - r.dir.x * t, vy - r.dir.y * t, vz - r.dir.z * t);
      if (miss > 0.05 + t * 0.015) continue;
      if (this.wallHit && this.wallHit.distance < t - 0.15) continue;
      if (!best || miss < best.miss) best = { id: m.id, reach: t, miss };
    }
    return best ? { id: best.id, reach: best.reach } : null;
  }
  private pinHit: { id: string; reach: number } | null = null;

  /** Hold a pin and move it: its back snaps onto a wall face or its bottom onto the floor (see surfaceSnap). */
  private beginPinDrag(id: string, reach: number): void {
    this.smoothOn = false;
    const { store } = appContext().session;
    const plan = store.plan;
    const m = fixtureMarkers(plan).find((x) => x.id === id);
    if (!m) return;
    this.grabZ = m.z;
    const faces = wallFaces(plan);
    // Already on a wall face (or the floor)? Start attached, so it doesn't jump.
    const start = surfaceSnap({ x: m.x, y: m.y, z: m.z }, null, faces);
    const on = start.on && (start.on.kind === 'floor' ? m.z < 0.5 : start.on.wallId === m.wallId) ? start.on : null;
    this.drag = { kind: 'pin', markerId: id, moved: false, reach, extra: 0, grab: { x: m.x, y: m.y }, grabZ: m.z, offset: { x: 0, y: 0, z: 0 }, on, faces, z: m.z };
    const held = this.heldPoint(reach);
    this.drag.offset = { x: m.x - held.x, y: m.y - held.y, z: m.z - this.held3.y / INCH_M };
    store.begin('Move pin');
  }

  private continuePinDrag(app: Entity, drag: Extract<Drag, { kind: 'pin' }>): void {
    const { store } = appContext().session;
    const held2 = this.heldPoint(drag.reach);
    const raw = { x: held2.x + drag.offset.x, y: held2.y + drag.offset.y, z: this.held3.y / INCH_M + drag.offset.z };
    const r = surfaceSnap(raw, drag.on, drag.faces);
    if (r.changed) {
      // Onto another surface (or off one): carry on from here, relative to the hand, rather than jump.
      drag.offset = { x: drag.offset.x + (r.p.x - raw.x), y: drag.offset.y + (r.p.y - raw.y), z: drag.offset.z + (r.p.z - raw.z) };
      drag.on = r.on;
      const where = r.on?.kind === 'floor' ? 'on the floor' : r.on ? 'on the wall' : 'free (pull back to a wall or the floor to set it on one)';
      app.setValue(AppState, 'message', `Pin ${where}.`);
    }
    const m = fixtureMarkers(store.plan).find((x) => x.id === drag.markerId);
    if (!m) return this.cancelDrag();
    const p = { x: Math.round(r.p.x * 4) / 4, y: Math.round(r.p.y * 4) / 4, z: Math.round(r.p.z * 4) / 4 };
    if (p.x === m.x && p.y === m.y && p.z === m.z) return;
    if (!drag.moved && Math.hypot(p.x - drag.grab.x, p.y - drag.grab.y, p.z - drag.grabZ) < DRAG_START_IN) return;
    drag.moved = true;
    drag.z = p.z;
    const wallId = r.on?.kind === 'wall' ? r.on.wallId : null;
    store.edit('Move pin', (d) => moveMarker(d, drag.markerId, p, wallId));
  }

  private fixtureCenter(plan: Plan, fixture: Fixture): Vec2 | null {
    if (fixture.shape !== 'rect') return fixture;
    const poly = fixtureFootprint(plan, fixture);
    if (!poly.length) return null;
    return { x: poly.reduce((sum, p) => sum + p.x / poly.length, 0), y: poly.reduce((sum, p) => sum + p.y / poly.length, 0) };
  }

  private rectHeldPoint(plane: NonNullable<FixtureDrag['plane']>): { x: number; y: number; z: number } | null {
    const { origin, dir } = this.ray;
    const n = plane.normal;
    const dot = dir.x * n.x + dir.z * n.z;
    if (Math.abs(dot) < 0.02) return null;
    const reach = ((plane.point.x - origin.x) * n.x + (plane.point.z - origin.z) * n.z) / dot;
    if (reach <= 0 || reach > REACH_MAX_M) return null;
    const p = worldToPlan(appContext().transform, { x: origin.x + dir.x * reach, z: origin.z + dir.z * reach });
    return { ...p, z: (origin.y + dir.y * reach) / INCH_M };
  }

  private beginFixtureDrag(hit: FixturePick): boolean {
    const { session: { store }, transform } = appContext();
    const plan = store.plan;
    const f = plan.fixtures.find((item) => item.id === hit.fixture.id);
    if (!f || f.locked || f.shape === 'point') return false;
    const center = this.fixtureCenter(plan, f);
    if (!center) return false;
    this.smoothOn = false;
    this.grabZ = (this.ray.origin.y + this.ray.dir.y * hit.distance) / INCH_M;
    let plane: FixtureDrag['plane'] = null;
    let baseZ = this.grabZ;
    let held: Vec2;
    if (f.shape === 'rect') {
      const wall = plan.walls.find((item) => item.id === f.attachment.wallId);
      if (!wall || wall.demolish) return false;
      const { a, b } = wallEnds(plan, wall);
      const aw = planToWorld(transform, a), bw = planToWorld(transform, b);
      const at = planToWorld(transform, center);
      plane = { point: new Vector3(at.x, 0, at.z), normal: new Vector3(aw.z - bw.z, 0, bw.x - aw.x).normalize() };
      const point = this.rectHeldPoint(plane);
      if (!point) return false;
      held = point;
      baseZ = point.z;
    } else {
      held = this.heldPoint(hit.distance);
    }
    this.drag = {
      kind: 'fixture', shape: f.shape, id: f.id, plane,
      moved: false, reach: hit.distance, extra: 0, grab: center, grabZ: baseZ,
      offset: { x: center.x - held.x, y: center.y - held.y }, bottom: f.z, pointerZ: f.z + f.height / 2, yaw: f.shape === 'box' ? f.yaw : 0, rotated: false, floorBox: f.shape === 'box' && f.category !== 'soffit', flush: null,
    };
    store.begin('Move fixture');
    return true;
  }

  private continueFixtureDrag(app: Entity, drag: FixtureDrag): void {
    const { store } = appContext().session;
    const plan = store.plan;
    const f = plan.fixtures.find((item) => item.id === drag.id);
    if (!f || f.locked || f.shape !== drag.shape) return this.cancelDrag();
    const wallPoint = drag.plane ? this.rectHeldPoint(drag.plane) : null;
    if (drag.plane && !wallPoint) return;
    const point = wallPoint ?? this.heldPoint(drag.reach);
    const raw = {
      x: point.x + drag.offset.x,
      y: point.y + drag.offset.y,
      z: wallPoint ? drag.bottom + wallPoint.z - drag.grabZ : drag.bottom,
    };
    const rotation = f.shape === 'box' ? drag.rotated ? detentYaw(drag.yaw) : f.yaw : 0;
    if (!drag.moved && Math.hypot(raw.x - drag.grab.x, raw.y - drag.grab.y, raw.z - drag.bottom) < DRAG_START_IN
        && (f.shape !== 'box' || Math.abs(rotation - f.yaw) < 0.001)) return;
    const flush = drag.floorBox && f.shape === 'box' ? snapBoxToWall(plan, raw, f, drag.flush) : null;
    if (flush) drag.yaw = flush.yaw;
    drag.flush = flush;
    const snapped = f.shape === 'box' && !flush ? snap(plan, raw, {
      ...defaultSnapOptions, axisAngle: primaryAxis(plan), tolerance: snapTolerance(drag.reach), ignoreFixtures: true,
    }) : null;
    const round = (n: number) => Math.round(n * 4) / 4;
    const next = flush ? { x: flush.x, y: flush.y, z: raw.z, yaw: flush.yaw }
      : snapped ? { ...snapped.point, z: raw.z, yaw: rotation } : { x: round(raw.x), y: round(raw.y), z: round(raw.z), ...(f.shape === 'box' ? { yaw: rotation } : {}) };
    if (!store.edit('Move fixture', (d) => moveFixtureOnSurface(d, drag.id, next))) return;
    drag.moved = true;
    const moved = store.plan.fixtures.find((item) => item.id === drag.id)!;
    drag.pointerZ = moved.z + moved.height / 2;
    app.setValue(AppState, 'message', flush ? 'Flush against wall.' : 'Moving fixture.');
  }

  private endDrag(app: Entity): void {
    const drag = this.drag!;
    const { store } = appContext().session;
    if (drag.kind === 'node' && drag.moved) {
      // Dropped on another corner: join them.
      const node = store.plan.nodes.find((n) => n.id === drag.nodeId);
      const other = node && store.plan.nodes.find((n) => n.id !== drag.nodeId && Math.hypot(n.x - node.x, n.y - node.y) < 0.5);
      if (other) store.edit('Join corners', (d) => mergeNode(d, drag.nodeId, other.id));
    }
    store.end();
    this.drag = null;
    interaction.objectDrag = false;
    this.snapVis.hide();
    this.setLabels('', []);
    if (drag.kind === 'fixture') {
      const f = store.plan.fixtures.find((item) => item.id === drag.id);
      if (f) this.selectItem(app, f.category === 'soffit' ? Selection.Soffit : Selection.Fixture, f.id);
    }
    if (!drag.moved) {
      // A press with no movement is a click: select what was under the ray.
      if (drag.kind === 'pin') this.selectItem(app, Selection.Pin, drag.markerId);
      else if (drag.kind === 'door') this.selectItem(app, Selection.Door, drag.openingId);
      else if (drag.kind === 'wall') this.selectItem(app, Selection.Wall, drag.wallId);
    } else {
      const summary =
        drag.kind === 'pin' ? (drag.on?.kind === 'wall' ? ' On the wall.' : drag.on ? ' On the floor.' : '') : drag.kind === 'door' ? '' : drag.kind === 'wall' ? ` ${this.wallSummary(drag.wallId)}` : '';
      app.setValue(AppState, 'message', `Moved.${summary} Undo puts it back.`);
    }
  }

  private cancelDrag(): void {
    interaction.objectDrag = false;
    if (!this.drag) return;
    appContext().session.store.end();
    this.drag = null;
    interaction.objectDrag = false;
    this.snapVis.hide();
  }

  // --- Hover highlight -------------------------------------------------------

  private drawHover(tool: string): void {
    const plan = appContext().session.store.plan;
    const app = this.queries.app.entities.values().next().value;
    const hit = this.wallHit;
    if (this.fixtureHit || this.drag?.kind === 'fixture') return this.setHighlight('', null);
    if (tool === Tool.Doors && hit && !this.drag) {
      const width = app?.getValue(AppState, 'doorWidth') ?? 32;
      const offset = clampOpeningOffset(hit.length, width, hit.along);
      const blocked = offset === null || openingOverlaps(plan, hit.wall.id, offset, width);
      const key = `door:${hit.wall.id}:${Math.round(offset ?? hit.along)}:${width}:${blocked}`;
      if (key !== this.hoverKey) {
        const prism = offset === null ? null : this.openingPrism(hit.wall.id, offset, width, DOOR_HEIGHT);
        this.setHighlight(key, prism ? [prism] : null, blocked ? COLOR.blocked : COLOR.door);
      }
      return;
    }
    const color = tool === Tool.Delete ? COLOR.delete : COLOR.select;
    const corner = this.drag?.kind === 'node' ? this.drag.nodeId : null;
    if (corner) {
      const id = corner;
      const node = plan.nodes.find((n) => n.id === id);
      const key = `node:${id}:${node?.x}:${node?.y}`;
      if (node && key !== this.hoverKey) {
        const r = 4;
        const post: WallPrism = {
          wallId: id,
          poly: [
            { x: node.x - r, y: node.y - r },
            { x: node.x + r, y: node.y - r },
            { x: node.x + r, y: node.y + r },
            { x: node.x - r, y: node.y + r },
          ],
          z0: 0,
          z1: 100,
        };
        this.setHighlight(key, [post], color);
      }
      return;
    }
    if (!hit) return this.setHighlight('', null);
    // A cut-out under the ray is what a pinch would pick: light it, not its wall.
    if ((tool === Tool.Select || tool === Tool.Delete) && !hit.opening) {
      const cut = plan.cutouts.find((c) => c.wallId === hit.wall.id && insideOutline({ u: hit.along, v: hit.height }, c.points));
      if (cut) {
        const key = `cut:${cut.id}:${color}:${plan.updatedAt}`;
        if (key !== this.hoverKey) {
          this.hoverKey = key;
          setPositions(this.highlight, cutoutFill(plan, cut, appContext().transform), true);
          this.highlightMat.color.setHex(color);
          this.highlight.visible = true;
        }
        return;
      }
    }
    if (hit.opening) {
      const o: Opening = hit.opening;
      const key = `open:${o.id}:${o.offset}:${color}`;
      if (key !== this.hoverKey) this.setHighlight(key, [this.openingPrism(o.wallId, o.offset, o.width, o.sill + o.height)!], color);
      return;
    }
    const key = `wall:${hit.wall.id}:${color}:${plan.updatedAt}`;
    if (key !== this.hoverKey) {
      const fp = computeFootprints(plan).get(hit.wall.id);
      this.setHighlight(key, fp ? wallPrisms(fp, hit.wall, plan.openings) : null, color);
    }
  }

  private openingPrism(wallId: string, offset: number, width: number, height: number): WallPrism | null {
    const plan = appContext().session.store.plan;
    const fp = computeFootprints(plan).get(wallId);
    if (!fp) return null;
    const pad = 0.5; // a hair thicker than the wall so it shows on both faces
    const poly = footprintPoly(fp, offset - width / 2, offset + width / 2).map((p, i, arr) => {
      const c = arr.reduce((s, q) => ({ x: s.x + q.x / arr.length, y: s.y + q.y / arr.length }), { x: 0, y: 0 });
      const dx = p.x - c.x;
      const dy = p.y - c.y;
      const l = Math.hypot(dx, dy) || 1;
      return { x: p.x + (dx / l) * pad, y: p.y + (dy / l) * pad };
    });
    return { wallId, poly, z0: 0, z1: height };
  }

  private refreshFixtureOutlines(app: Entity, tool: string): void {
    const plan = appContext().session.store.plan;
    const { theta, tx, tz } = appContext().transform;
    const changed = this.outlinePlan !== plan || theta !== this.outlineTransform.x || tx !== this.outlineTransform.y || tz !== this.outlineTransform.z;
    if (changed) this.outlineTransform.set(theta, tx, tz);
    const active = this.drag?.kind === 'fixture' ? this.drag : null;
    const hover = interaction.roomPointerActive && (tool === Tool.Select || tool === Tool.Delete)
      ? active?.id ?? this.fixtureHit?.fixture.id ?? '' : '';
    const kind = app.getValue(AppState, 'selectedKind');
    const selected = tool === Tool.Select && (kind === Selection.Fixture || kind === Selection.Soffit)
      ? app.getValue(AppState, 'selectedId') ?? '' : '';
    const hoverFixture = hover ? plan.fixtures.find((f) => f.id === hover) : undefined;
    const selectedFixture = selected ? plan.fixtures.find((f) => f.id === selected) : undefined;
    this.fixtureOutline.visible = !!hoverFixture && this.fixtureVisible(app, hoverFixture);
    this.selectionOutline.visible = selected !== hover && !!selectedFixture && this.fixtureVisible(app, selectedFixture);
    this.fixtureOutline.material.color.setHex(active ? active.flush ? 0x46e2bc : 0xfacc15 : tool === Tool.Delete ? COLOR.delete : COLOR.select);
    if (changed || this.outlineFixture !== hover) {
      this.outlineFixture = hover;
      if (hoverFixture) this.writeFixtureOutline(plan, hoverFixture, this.fixtureRibbon);
    }
    if (changed || this.outlineSelected !== selected) {
      this.outlineSelected = selected;
      if (selectedFixture) this.writeFixtureOutline(plan, selectedFixture, this.selectionRibbon);
    }
    this.outlinePlan = plan;
  }

  private writeFixtureOutline(plan: Plan, fixture: Fixture, ribbon: RibbonStroke): void {
    const { transform } = appContext();
    const poly = fixtureFootprint(plan, fixture);
    if (poly.length < 3) { ribbon.reset(); ribbon.finish(); return; }
    // Scans can have irregular outlines. Draw the bounds of those
    // outlines using the same four reusable corner vectors as regular boxes.
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    if (poly.length !== 4) {
      for (const p of poly) {
        minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
        minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
      }
    }
    const bottom = this.outlineBottom, top = this.outlineTop;
    const c = Math.cos(transform.theta), s = Math.sin(transform.theta);
    const height = fixtureTop(plan, fixture) * INCH_M;
    for (let i = 0; i < 4; i++) {
      const px = poly.length === 4 ? poly[i]!.x : i < 2 ? minX : maxX;
      const py = poly.length === 4 ? poly[i]!.y : i === 0 || i === 3 ? minY : maxY;
      const x = (c * px - s * py) * INCH_M + transform.tx;
      const z = (s * px + c * py) * INCH_M + transform.tz;
      bottom[i]!.set(x, fixture.z * INCH_M, z);
      top[i]!.set(x, height, z);
    }
    ribbon.reset();
    ribbon.append(bottom, 0.006, true);
    ribbon.append(top, 0.006, true);
    for (let i = 0; i < 4; i++) {
      this.outlineEdge[0]!.copy(bottom[i]!);
      this.outlineEdge[1]!.copy(top[i]!);
      ribbon.append(this.outlineEdge, 0.006);
    }
    ribbon.finish();
  }

  private setHighlight(key: string, prisms: WallPrism[] | null, color = COLOR.select): void {
    this.hoverKey = key;
    if (!prisms || !prisms.length) {
      this.highlight.visible = false;
      return;
    }
    setPositions(this.highlight, prismPositions(prisms, appContext().transform), true);
    this.highlightMat.color.setHex(color);
    this.highlight.visible = true;
  }

  private say(app: Entity, message: string): void {
    app.setValue(AppState, 'message', message);
  }
}

/** A cut-out filled in on both faces of its wall (room meters), for the hover highlight. */
function cutoutFill(plan: Plan, c: Cutout, t: PlanTransform): Float32Array {
  const w = plan.walls.find((x) => x.id === c.wallId);
  if (!w) return new Float32Array(0);
  const { a, b } = wallEnds(plan, w);
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const dx = (b.x - a.x) / len;
  const dy = (b.y - a.y) / len;
  const pts = c.points.map((p) => new Vector2(p.u, p.v));
  const tris = ShapeUtils.triangulateShape(pts, []);
  const out: number[] = [];
  for (const side of [-1, 1]) {
    const off = side * (w.thickness / 2 + 0.3);
    for (const tri of tris)
      for (const i of tri) {
        const p = c.points[i]!;
        const q = planToWorld(t, { x: a.x + dx * p.u - dy * off, y: a.y + dy * p.u + dx * off });
        out.push(q.x, p.v * INCH_M, q.z);
      }
  }
  return new Float32Array(out);
}
