import { pickHiddenRegion, type HiddenRegionHit } from '../core/hidden-regions.js';
import { dragClearanceWarning } from '../core/takeoff.js';
import { RENDER_ORDER } from '../plan/surface-style.js';
import { feedback } from '../input/feedback.js';
import { statusBus } from '../app/status-bus.js';
import { registerSpatialTool, type ToolContext } from './tool-host.js';
import type { DimensionHUD } from '../ui/dimension-hud.js';
import { SelectionVisuals, SELECTION_COLOR } from '../ui/selection-visuals.js';
import { editTarget } from '../app/edit-target.js';
import { layerShown, saveShowPrefs } from '../app/show-layers.js';
import {
  moveCutoutVertex,
  CUTOUT_MIN_IN,
  OPENING_END_CLEARANCE,
  cutoutBounds,
  moveCutout,
  setCutoutBounds,
  slideOpening,
  setOpeningSill,
  setOpeningBounds,
  deleteFixture,
  deleteMeasure,
  locateOnWall,
  moveFixtureOnSurface,
  placeFixture,
  updateFixture,
} from '../core/ops.js';
import { resolveFixtureModel } from '../core/builtinModels.js';
import {
  fixtureFootprint,
  fixtureTop,
  fixtureMarkers,
  objectPreset,
  objectPresetDimensions,
} from '../core/fixtures.js';
import { faceAt, findRoomFaces, resolveRooms } from '../core/rooms.js';
import {
  BufferAttribute,
  BufferGeometry,
  createSystem,
  InputComponent,
  Group,
  DoubleSide,
  Mesh,
  SphereGeometry,
  MeshBasicMaterial,
  Quaternion,
  Vector3,
  type Entity,
} from '@iwsdk/core';
import { appContext } from '../app/context.js';
import { AppState, Selection, Tool } from '../app-state-component.js';
import { planToWorld, worldToPlan, type PlanTransform } from '../core/alignment.js';
import { HiddenRegionSchema, newId, type Fixture, type HiddenRegion, type Plan } from '../core/plan.js';
import {
  angleAround,
  doorClearances,
  handlesFor,
  rotatedYaw,
  volumeBounds,
  volumeHandlePoint,
  volumeRotatePoint,
  resizeVolume,
  type RotateHandle,
  type VolumeHandle,
  type VolumeBounds,
  type Handle,
} from '../core/handles.js';
import { sub, type Vec2 } from '../core/geom2d.js';
import {
  detentYaw,
  snapBoxToWall,
  surfaceSnap,
  wallFaces,
  type Surface,
  type BoxWallSnap,
} from '../core/surfaceSnap.js';
import {
  dragStartIn,
  FINE_STEP_IN,
  planeDistance,
  RayHistory,
  RELEASE_REWIND_MS,
  REACH_MAX_M,
  REACH_MIN_M,
  smoothFactor,
  softReach,
  stickReach,
} from '../core/dragReach.js';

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
import { insideOutline, wallFaceSide } from '../core/wallFace.js';
import { footprintFacePoint, wallFootprints } from '../core/wallGeometry.js';
import { interaction } from '../input/interaction-router.js';
import { stickAxis } from '../input/manipulation-system.js';
import { formatLength, INCH_M } from '../core/units.js';
import { computeFootprints, footprintPoly, wallPrisms, type WallPrism } from '../core/wallGeometry.js';
import { setPositions, reservePositions } from '../ui/dynamic-geometry.js';

const COLOR = { select: 0x38bdf8, delete: 0xef4444, door: 0x22c55e, blocked: 0xef4444 };
const DOOR_HEIGHT = 80;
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
  kind: 'fixture';
  id: string;
  shape: 'rect' | 'box';
  region: boolean;
  offset: Vec2;
  bottom: number;
  plane: { point: Vector3; normal: Vector3 } | null;
  pointerZ: number;
  yaw: number;
  rotated: boolean;
  floorBox: boolean;
  flush: BoxWallSnap | null;
};

type ApertureDrag = DragBase & {
  kind: 'aperture';
  id: string;
  wallId: string;
  cutout: boolean;
  edge: string;
  plane: NonNullable<FixtureDrag['plane']>;
  startU: number;
  startV: number;
  bounds: { u: number; v: number; width: number; height: number };
  pointerZ: number;
  pointerU: number;
  grabU: number;
  grabV: number;
  faceSide: 1 | -1;
};
type VolumeDrag = DragBase & {
  kind: 'volume-resize';
  handle: VolumeHandle;
  start: VolumeBounds;
  startPoint: Vec2;
  startZ: number;
  pointerZ: number;
};
type RotateDrag = DragBase & {
  kind: 'volume-rotate';
  handle: RotateHandle;
  start: VolumeBounds;
  startAngle: number;
  pointerZ: number;
};
type Drag =
  | VolumeDrag
  | RotateDrag
  | ApertureDrag
  | (DragBase & { kind: 'node'; nodeId: string; from?: Vec2; alsoFrom: Vec2[]; offset: Vec2; axis: number; fine: Vec2 })
  | (DragBase & {
      kind: 'wall';
      wallId: string;
      start: Vec2;
      ends: { a: Vec2; b: Vec2; thickness: number };
      across: number;
      fine: number;
    })
  | (DragBase & {
      kind: 'door';
      openingId: string;
      wallId: string;
      grabAlong: number;
      startOffset: number;
      fine: number;
    })
  | FixtureDrag
  | (DragBase & {
      kind: 'pin';
      markerId: string;
      offset: { x: number; y: number; z: number };
      on: Surface | null;
      faces: ReturnType<typeof wallFaces>;
      z: number;
    });

interface ArmedPick {
  wall: WallPick | null;
  handle: Handle | null;
  pin: { id: string; reach: number } | null;
  fixture: FixturePick | null;
  measure: ReturnType<typeof pickMeasure>;
  hiddenRegionId: string;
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
  /** Recent rays, to finish a hand drag from before the pinch opened (see rewindForRelease). */
  private readonly rays = new RayHistory();
  private readonly rewindRay: Ray3 = { origin: { x: 0, y: 0, z: 0 }, dir: { x: 0, y: 0, z: -1 } };
  private trackedDrag: Drag | null = null;
  private dragStartedAt = 0;
  private q = new Quaternion();
  private hoverKey = '';
  private hoverApp?: Entity;
  private readonly acceptsHoverFixture = (f: Fixture) => !!this.hoverApp && this.fixtureVisible(this.hoverApp, f);
  private fixtureHit: FixturePick | null = null;
  private hiddenHit: HiddenRegionHit | null = null;
  private readonly hiddenHitBuffer: HiddenRegionHit = { region: undefined as unknown as HiddenRegion, distance: 0 };
  private readonly floorWorld = { x: 0, z: 0 };
  private readonly floorPlan = { x: 0, y: 0 };
  private readonly hoverVisual = new SelectionVisuals('FixtureHoverOutline');
  private readonly selectedVisual = new SelectionVisuals('FixtureSelectionOutline');
  private measureHit: ReturnType<typeof pickMeasure> = null;
  private dragSnapped = false;
  private gripDragging = false;
  private wallHit: WallPick | null = null;
  private snapVis!: SnapVisuals;
  private pHand = new Vector3();
  private pHeld = new Vector3();
  private readonly feedbackPosition = new Vector3();
  private readonly pointerA = new Vector3();
  private readonly pointerB = new Vector3();
  private readonly pinSurface = new Vector3();
  /** What was under the ray when the press began; acted on at release or as a drag. */
  private armed: ArmedPick | null = null;
  private handles: Handle[] = [];
  private handlesKey = '';
  private handlesPlan?: Plan;
  private handleGroup!: Group;
  private handleGeo!: SphereGeometry;
  private handleMeshes: Mesh[] = [];
  private handleMat!: MeshBasicMaterial;
  private handleHoverMat!: MeshBasicMaterial;
  private hoverHandle: Handle | null = null;
  private hud!: DimensionHUD;
  private labelPos = new Vector3();
  private labelCount = 0;
  private right = new Vector3();
  private drag: Drag | null = null;
  private pressUi = false;
  private held = 0;

  init(): void {
    this.highlightMat = new MeshBasicMaterial({
      color: COLOR.select,
      transparent: true,
      opacity: 0.32,
      depthWrite: false,
    });
    this.highlight = new Mesh(new BufferGeometry(), this.highlightMat);
    reservePositions(this.highlight, 144);
    this.highlight.name = 'EditHighlight';
    this.highlight.frustumCulled = false;
    this.highlight.renderOrder = RENDER_ORDER.doorPreview;
    this.highlight.visible = false;
    this.world.createTransformEntity(this.highlight);
    this.world.createTransformEntity(this.hoverVisual.mesh);
    this.world.createTransformEntity(this.selectedVisual.mesh);
    this.cleanupFuncs.push(() => {
      this.hoverVisual.dispose();
      this.selectedVisual.dispose();
      this.highlight.geometry.dispose();
      this.highlightMat.dispose();
    });
    this.snapVis = new SnapVisuals(this.world, 'EditSnap');
    this.cleanupFuncs.push(() => this.snapVis.dispose());
    this.handleGroup = new Group();
    this.handleGroup.name = 'SelectionHandles';
    this.world.createTransformEntity(this.handleGroup);
    this.handleGeo = new SphereGeometry(HANDLE_R_M, 20, 14);
    // Freehand cutouts support up to 256 vertices plus the move handle.
    this.handleMat = new MeshBasicMaterial({
      color: HANDLE_COLOR,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      opacity: 1,
    });
    this.handleHoverMat = new MeshBasicMaterial({
      color: HANDLE_HOVER,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      opacity: 1,
    });
    for (let i = 0; i < 257; i++) {
      const mesh = new Mesh(this.handleGeo, this.handleMat);
      mesh.renderOrder = RENDER_ORDER.selection + 1;
      this.handleMeshes.push(mesh);
    }
    this.cleanupFuncs.push(
      registerSpatialTool(this.world, ['select', 'delete', 'doors', Tool.FixtureRect, Tool.FixtureBox, Tool.HideArea], {
        id: 'edit',
        onUpdate: (ctx, dt) => this.onUpdate(ctx, dt),
        onExit: () => this.onExit(),
      }),
    );
    this.cleanupFuncs.push(() => {
      this.handleGeo.dispose();
      this.handleMat.dispose();
      this.handleHoverMat.dispose();
    });
    // A changed plan can change what the highlight should show.
    const unsubscribe = appContext().session.store.subscribe(() => {
      this.hoverKey = '';
    });
    this.cleanupFuncs.push(unsubscribe);
  }

  private onExit(): void {
    this.cancelDrag();
    feedback.edge('hover', null);
    feedback.edge('snap', null);
    feedback.edge('flush', null);
    feedback.edge('detent', null);
    this.armed = null;
    this.held = 0;
    this.pressUi = false;
    this.wallHit = null;
    this.pinHit = null;
    this.fixtureHit = null;
    this.measureHit = null;
    this.hiddenHit = null;
    interaction.hoveredHiddenRegion = '';
    this.setHover(null);
    this.snapVis.hide();
    this.setHighlight('', null);
    this.hoverVisual.hide();
    this.selectedVisual.hide();
    this.setHandles([]);
    this.hud?.clearFrom(0);
  }

  private onUpdate(ctx: ToolContext, delta: number): void {
    this.dt = delta;
    const app = ctx.app;
    const tool = ctx.mode === 'select' ? Tool.Select : ctx.tool;
    this.hud = ctx.dimensionHud;
    const target = editTarget();
    if (tool !== Tool.Select || (this.drag && !target.editing)) this.cancelDrag();
    this.updateRay();
    this.rays.push(performance.now(), this.ray.origin, this.ray.dir);
    const { session, transform } = appContext();
    const plan = target.plan;
    if (tool === Tool.Select) this.refreshHandles(app);
    else this.setHandles([]);
    if (!this.drag) {
      // Pointing at a panel: nothing in the room is aimed at.
      this.wallHit = !interaction.roomPointerActive
        ? null
        : pickWall(plan, transform, this.ray, 20, tool === Tool.Select);
      this.setHover(tool === Tool.Select && interaction.roomPointerActive ? this.handleUnderRay() : null);
      // Handles and point pins are explicit visible grab targets (drawn on
      // top of surfaces). Keep them accessible even when a scanned box spans
      // the ray in front; otherwise pick the nearest fixture/wall surface.
      this.pinHit =
        (tool === Tool.Select || tool === Tool.Delete) && interaction.roomPointerActive && !this.hoverHandle
          ? this.pinUnderRay()
          : null;
      this.hoverApp = app;
      this.fixtureHit =
        interaction.roomPointerActive &&
        !this.hoverHandle &&
        !this.pinHit &&
        (tool === Tool.Select || tool === Tool.Delete)
          ? pickFixture(plan, transform, this.ray, (this.wallHit?.distance ?? 15) + 0.04, this.acceptsHoverFixture)
          : null;
      this.measureHit =
        interaction.roomPointerActive &&
        !this.hoverHandle &&
        !this.pinHit &&
        (tool === Tool.Select || tool === Tool.Delete) &&
        layerShown(app, 'measures')
          ? pickMeasure(plan, transform, this.ray, this.fixtureHit?.distance ?? (this.wallHit?.distance ?? 15) + 0.04)
          : null;
      if (this.measureHit) this.fixtureHit = null;
      this.hiddenHit =
        tool === Tool.Select &&
        interaction.roomPointerActive &&
        !this.hoverHandle &&
        !this.pinHit &&
        app.getValue(AppState, 'showHiddenRegions')
          ? pickHiddenRegion(
              plan,
              transform,
              this.ray,
              Math.min(this.fixtureHit?.distance ?? 15, this.measureHit?.distance ?? 15, this.wallHit?.distance ?? 15) +
                0.04,
              this.hiddenHitBuffer,
            )
          : null;
      interaction.hoveredHiddenRegion = this.hiddenHit?.region.id ?? '';
      if (tool === Tool.Select && interaction.roomPointerActive) this.nudge(app);
    }

    const sel = this.input.xr.getSelectState('right');
    const pressed = interaction.selectBlocked;
    const pad = this.input.xr.gamepads.right;
    if (
      tool === Tool.Select &&
      !this.drag &&
      !interaction.gripHand &&
      interaction.roomPointerActive &&
      pad?.getButtonDown(InputComponent.Squeeze)
    ) {
      this.beginGripDrag();
      this.gripDragging = !!this.drag;
      if (this.gripDragging) {
        this.armed = null;
        this.dragSnapped = false;
        feedback.emit('hover');
      }
    }
    const gripHeld = this.gripDragging && !!pad?.getButtonPressed(InputComponent.Squeeze);
    if (this.gripDragging && !gripHeld) {
      if (this.drag) this.endDrag(app);
      this.gripDragging = false;
    }

    if (!this.gripDragging && sel.start) {
      this.pressUi = pressed || !interaction.roomPointerActive;
      this.held = 0;
      this.dragSnapped = false;
      const picking = !this.pressUi && (tool === Tool.Select || tool === Tool.Delete);
      const fixture = picking ? this.fixtureHit : null;
      const measure = picking ? this.measureHit : null;
      this.armed = {
        wall: this.wallHit,
        handle: this.hoverHandle,
        pin: this.pinHit,
        fixture: measure && fixture && measure.distance < fixture.distance ? null : fixture,
        measure,
        hiddenRegionId: picking ? (this.hiddenHit?.region.id ?? '') : '',
      };
    }
    if (!this.gripDragging && (sel.active || sel.end)) {
      if (pressed) this.pressUi = true;
      this.held += 1;
      // Holding a handle (not a panel press) starts its drag after a few frames.
      if (this.armed?.handle && !this.pressUi && tool === Tool.Select && sel.active && this.held >= HOLD_FRAMES) {
        this.beginDrag(this.armed.handle);
        this.armed = null;
      } else if (this.armed?.pin && !this.pressUi && tool === Tool.Select && sel.active && this.held >= HOLD_FRAMES) {
        this.beginPinDrag(this.armed.pin.id, this.armed.pin.reach);
        this.armed = null;
      } else if (
        this.armed?.hiddenRegionId &&
        !this.pressUi &&
        tool === Tool.Select &&
        sel.active &&
        this.held >= HOLD_FRAMES
      ) {
        if (this.beginHiddenRegionDrag(this.armed.hiddenRegionId, this.hiddenHit?.distance ?? 1)) this.armed = null;
      } else if (
        this.armed?.fixture &&
        !this.pressUi &&
        tool === Tool.Select &&
        sel.active &&
        this.held >= HOLD_FRAMES
      ) {
        if (this.beginFixtureDrag(this.armed.fixture)) {
          const f = this.armed.fixture.fixture;
          // While chat is open, update the scene context immediately. Outside
          // chat defer a new Inspector until release so it cannot steal the drag.
          if (app.getValue(AppState, 'workspaceOpen'))
            this.selectItem(app, f.category === 'soffit' ? Selection.Soffit : Selection.Fixture, f.id);
          this.armed = null;
        }
      } else if (
        this.armed?.wall &&
        !this.armed.measure &&
        !this.pressUi &&
        tool === Tool.Select &&
        sel.active &&
        this.held >= HOLD_FRAMES
      ) {
        const hit = this.armed.wall;
        const cut =
          !hit.opening &&
          plan.cutouts.find(
            (c) => c.wallId === hit.wall.id && insideOutline({ u: hit.along, v: hit.height }, c.points),
          );
        if (hit.opening || cut) {
          if (
            this.beginAperture(
              hit.wall.id,
              hit.opening?.id ?? (cut ? cut.id : ''),
              !!cut,
              'move',
              hit.along,
              hit.height,
              hit.distance,
            )
          )
            this.armed = null;
        }
      }
    }
    interaction.objectDrag = this.drag !== null;
    if (this.drag !== this.trackedDrag) {
      this.trackedDrag = this.drag;
      if (this.drag) this.dragStartedAt = performance.now();
    }
    if (this.drag && (sel.active || gripHeld) && interaction.roomPointerActive) {
      if (!statusBus.context.activeDragText)
        statusBus.context.activeDragText =
          this.drag.kind === 'volume-resize'
            ? 'Resizing volume'
            : this.drag.kind === 'volume-rotate'
              ? 'Turning'
            : this.drag.kind === 'fixture'
              ? this.drag.region
                ? 'Moving hidden area'
                : 'Moving fixture'
              : this.drag.kind === 'aperture'
                ? this.drag.cutout
                  ? 'Moving cut-out'
                  : 'Sliding door'
                : this.drag.kind === 'wall'
                  ? 'Sliding wall'
                  : this.drag.kind === 'node'
                    ? 'Moving corner'
                    : this.drag.kind === 'pin'
                      ? 'Moving pin'
                      : 'Sliding door';
      this.dragStick(this.drag);
      this.continueDrag(app);
      this.dragLabels();
      this.showPointer();
    }
    if (!this.gripDragging && sel.end) {
      if (this.drag) this.rewindForRelease(app);
      if (this.drag) this.endDrag(app);
      else if (this.armed && !this.pressUi && !this.armed.handle) {
        if (this.armed.pin) {
          if (tool === Tool.Delete) {
            const target = editTarget(),
              before = target.plan;
            target.edit('Delete pin', (d) => deleteFixture(d, this.armed!.pin!.id));
            if (target.plan !== before) {
              feedback.emit('delete', 'right', this.soundAtDistance(this.armed.pin.reach));
              this.clearSelection(app, this.armed.pin.id);
            }
          } else this.selectItem(app, Selection.Pin, this.armed.pin.id);
        } else this.click(app, tool, this.armed);
      }
      this.armed = null;
    }

    this.refreshSelectionVisuals(app, tool);
    this.handleGroup.visible = interaction.roomPointerActive;
    if (!interaction.roomPointerActive) {
      this.setHighlight('', null);
      this.snapVis.hide();
      this.hud?.clearFrom(0);
    } else {
      if (tool === Tool.Doors) this.drawHover(tool);
      else this.setHighlight('', null);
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
    else if (this.hiddenHit) reach = this.hiddenHit.distance;
    else if (this.measureHit) reach = this.measureHit.distance;
    else if (this.fixtureHit) reach = this.fixtureHit.distance;
    else if (this.wallHit) reach = this.wallHit.distance;
    if (reach <= 0) return this.snapVis.hideHeld();
    this.pHand.set(this.ray.origin.x, this.ray.origin.y, this.ray.origin.z);
    if (this.hoverHandle) {
      // Onto the handle itself (the ray only passes near it).
      const w = planToWorld(appContext().transform, this.hoverHandle);
      this.pHeld.set(w.x, this.hoverHandle.z * INCH_M, w.z);
    } else
      this.pHeld.set(
        this.ray.origin.x + this.ray.dir.x * reach,
        this.ray.origin.y + this.ray.dir.y * reach,
        this.ray.origin.z + this.ray.dir.z * reach,
      );
    if (!this.hoverHandle && this.pinHit) this.pHeld.copy(this.pinSurface);
    else if (!this.hoverHandle && this.measureHit) {
      const m = this.measureHit.measure,
        t = appContext().transform;
      const a = planToWorld(t, m.a),
        b = planToWorld(t, m.b);
      this.pointerA.set(a.x, m.a.z * INCH_M, a.z);
      this.pointerB.set(b.x, m.b.z * INCH_M, b.z).sub(this.pointerA);
      this.pHeld.sub(this.pointerA);
      const along = Math.max(0, Math.min(1, this.pHeld.dot(this.pointerB) / (this.pointerB.lengthSq() || 1)));
      this.pHeld.copy(this.pointerA).addScaledVector(this.pointerB, along);
    }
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
    this.pHeld.set(
      w.x,
      (drag.kind === 'pin'
        ? drag.z
        : drag.kind === 'fixture' || drag.kind === 'aperture' || drag.kind === 'volume-resize' || drag.kind === 'volume-rotate'
          ? drag.pointerZ
          : drag.grabZ) * INCH_M,
      w.z,
    );
    this.pDir.set(this.ray.dir.x, this.ray.dir.y, this.ray.dir.z);
    this.snapVis.showHeld(this.pHand, this.pHeld, this.pDir);
  }

  /** Where the grabbed handle is now (plan inches). */
  private heldHandle(drag: Drag): Vec2 | null {
    const plan = editTarget().plan;
    if (drag.kind === 'volume-resize') {
      const v = volumeBounds(plan, drag.handle.id, drag.handle.region);
      return v ? volumeHandlePoint(v, drag.handle) : null;
    }
    if (drag.kind === 'volume-rotate') {
      const v = volumeBounds(plan, drag.handle.id, drag.handle.region);
      return v ? volumeRotatePoint(v) : null;
    }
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
      if (drag.region) return plan.hiddenRegions.find((r) => r.id === drag.id) ?? null;
      const fixture = plan.fixtures.find((f) => f.id === drag.id);
      return fixture ? this.fixtureCenter(plan, fixture) : null;
    }
    if (drag.kind === 'aperture') {
      const w = plan.walls.find((x) => x.id === drag.wallId);
      if (!w) return null;
      const fp = wallFootprints(plan).get(w.id);
      return fp ? footprintFacePoint(fp, drag.pointerU, drag.cutout ? drag.faceSide : 0) : null;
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
      if (drag.kind === 'fixture' && drag.shape === 'box') {
        const rotation = stickAxis(axes.x) * this.dt * 1.8;
        if (rotation !== 0) {
          drag.rotated = true;
          const before = Math.round(drag.yaw / (Math.PI / 12));
          drag.yaw += rotation;
          const after = Math.round(drag.yaw / (Math.PI / 12));
          if (after !== before) feedback.emit('detent', 'right', this.held3);
        }
      }
    }
    if (
      drag.kind === 'pin' ||
      drag.kind === 'fixture' ||
      drag.kind === 'aperture' ||
      drag.kind === 'volume-resize' ||
      drag.kind === 'volume-rotate'
    )
      return;
    const left = pad.getAxesEnteringLeft('xr-standard-thumbstick');
    const right = pad.getAxesEnteringRight('xr-standard-thumbstick');
    if (!left && !right) return;
    const step = (right ? 1 : -1) * FINE_STEP_IN;
    const rv = this.viewRight();
    const plan = editTarget().plan;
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

  private updateRay(): void {
    this.ray = interaction.ray;
  }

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
    const along =
      this.drag?.kind === 'pin' || this.drag?.kind === 'volume-resize'
        ? reach
        : softReach(planeDistance(o.y, d.y, planeY), soft);
    const t = Math.max(REACH_MIN_M, along + (this.drag?.extra ?? 0));
    const tx = o.x + d.x * t,
      ty = o.y + d.y * t,
      tz = o.z + d.z * t;
    if (!this.drag || !this.smoothOn) {
      // First frame of a drag (and outside drags): exactly on the ray.
      this.held3.set(tx, ty, tz);
      this.smoothOn = !!this.drag;
    } else {
      const dx = tx - this.held3.x,
        dy = ty - this.held3.y,
        dz = tz - this.held3.z;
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
  private floorPoint(out?: Vec2): Vec2 | null {
    if (this.ray.dir.y > -0.02) return null;
    return this.horizontalPoint(0, out);
  }

  private horizontalPoint(heightM: number, out?: Vec2, fallbackReach?: number): Vec2 | null {
    const hit = Math.abs(this.ray.dir.y) > 1e-5 ? (heightM - this.ray.origin.y) / this.ray.dir.y : -1;
    const t = hit > 0 && hit <= 15 ? hit : fallbackReach;
    if (t === undefined) return null;
    this.floorWorld.x = this.ray.origin.x + this.ray.dir.x * t;
    this.floorWorld.z = this.ray.origin.z + this.ray.dir.z * t;
    return worldToPlan(appContext().transform, this.floorWorld, out);
  }

  // --- Clicks ----------------------------------------------------------------

  private fixtureVisible(app: Entity, fixture: Fixture): boolean {
    if (
      fixture.kind === 'real' &&
      app.getValue(AppState, 'showHiddenRegions') &&
      editTarget().plan.hiddenRegions.some((r) => r.fixtureId === fixture.id)
    )
      return false;
    if (fixture.shape === 'rect') {
      const modeled = fixture.assetId && resolveFixtureModel(editTarget().plan.models, fixture.assetId);
      return layerShown(app, 'pictures') && (!modeled || layerShown(app, 'fixtures'));
    }
    if (fixture.shape !== 'box') return false;
    return layerShown(app, fixture.category === 'soffit' ? 'ceilings' : 'fixtures');
  }

  private click(app: Entity, tool: string, at: ArmedPick): void {
    const store = editTarget();
    const plan = store.plan;
    const hit = at.wall;
    const distance = Math.min(
      at.fixture?.distance ?? Infinity,
      at.measure?.distance ?? Infinity,
      hit?.distance ?? Infinity,
    );
    const sound = Number.isFinite(distance) ? this.soundAtDistance(distance) : undefined;
    if (tool === Tool.HideArea) {
      const floor = this.floorPoint(this.floorPlan);
      if (!floor) return this.say(app, 'Point at the floor.');
      const region = HiddenRegionSchema.safeParse({
        ...floor,
        id: newId('hide'),
        label: 'Hidden area',
        z: 0,
        width: 36,
        depth: 24,
        height: 24,
      });
      if (!region.success) return this.say(app, 'That location is outside the plan limits.');
      store.edit('Place hidden area', (draft) => {
        draft.hiddenRegions.push(region.data);
      });
      if (!store.plan.hiddenRegions.some((item) => item.id === region.data.id)) return;
      app.setValue(AppState, 'showHiddenRegions', true);
      saveShowPrefs(app);
      app.setValue(AppState, 'tool', Tool.Select);
      this.selectItem(app, Selection.HiddenRegion, region.data.id);
      feedback.emit('commit', 'right');
      return this.say(app, 'Visual hide only. Physical objects remain.');
    }
    if (tool === Tool.FixtureRect || tool === Tool.FixtureBox) {
      const shape = tool === Tool.FixtureRect ? 'rect' : 'box';
      const selected = objectPreset(app.getValue(AppState, 'objectPreset'));
      const preset =
        selected?.shape === shape ? selected : objectPreset(shape === 'rect' ? 'wall-frame' : 'custom-box');
      if (preset?.shape !== 'rect' && preset?.shape !== 'box') return;
      const dims = objectPresetDimensions(plan.settings, preset);
      const common = {
        ...dims,
        kind: 'new' as const,
        category: preset.category,
        label: preset.label,
        assetId: preset.assetId,
      };
      let id: string | undefined;
      if (preset.shape === 'rect') {
        if (!hit) return this.say(app, 'Point at a wall.');
        if (dims.width > hit.length || dims.height > hit.wall.height)
          return this.say(app, `${preset.label} does not fit on that wall.`);
        const offset = Math.max(dims.width / 2, Math.min(hit.length - dims.width / 2, hit.along));
        const elevation = preset.elevation === 'aim' ? hit.height - dims.height / 2 : preset.elevation;
        const z = Math.max(0, Math.min(hit.wall.height - dims.height, elevation));
        const here = worldToPlan(appContext().transform, this.ray.origin);
        const side = locateOnWall(plan, hit.wall, here).across < 0 ? -1 : 1;
        id = store.edit(`Place ${preset.label}`, (draft) =>
          placeFixture(draft, {
            ...common,
            shape: 'rect',
            x: 0,
            y: 0,
            z,
            attachment: { kind: 'wall', wallId: hit.wall.id, offset, side },
          }),
        );
      } else {
        const floor = this.floorPoint();
        if (!floor) return this.say(app, 'Point at the floor.');
        id = store.edit(`Place ${preset.label}`, (draft) =>
          placeFixture(draft, {
            ...common,
            ...floor,
            shape: 'box',
            z: 0,
            attachment: { kind: 'floor' },
          }),
        );
      }
      if (id) {
        app.setValue(AppState, 'tool', Tool.Select);
        this.selectItem(app, Selection.Fixture, id);
        this.say(app, `${preset.label} added.`, sound ?? this.soundAtDistance(-this.ray.origin.y / this.ray.dir.y));
      }
      return;
    }
    if (tool === Tool.Select || tool === Tool.Delete) {
      if (tool === Tool.Select && at.hiddenRegionId)
        return this.selectItem(app, Selection.HiddenRegion, at.hiddenRegionId);
      const { fixture, measure } = at;
      if (measure && (!fixture || measure.distance < fixture.distance)) {
        const id = measure.measure.id;
        if (tool === Tool.Select) return this.selectItem(app, Selection.Measure, id);
        store.edit('Delete measurement', (d) => deleteMeasure(d, id));
        if (store.plan === plan) return;
        feedback.emit('delete', 'right', sound);
        return this.clearSelection(app, id);
      }
      if (fixture) {
        const id = fixture.fixture.id;
        if (tool === Tool.Select)
          return this.selectItem(app, fixture.fixture.category === 'soffit' ? Selection.Soffit : Selection.Fixture, id);
        if (fixture.fixture.locked) return this.say(app, 'Unlock this fixture in the Inspector first.');
        store.edit('Delete fixture', (d) => deleteFixture(d, id));
        if (store.plan === plan) return;
        this.clearSelection(app, id);
        return this.say(app, 'Fixture deleted.', sound);
      }
    }
    // A cut-out under the ray in a real wall comes before the wall itself.
    const cut =
      hit && (tool === Tool.Select || tool === Tool.Delete)
        ? plan.cutouts.find((c) => c.wallId === hit.wall.id && insideOutline({ u: hit.along, v: hit.height }, c.points))
        : undefined;
    if (cut) {
      const id = cut.id;
      if (tool === Tool.Delete) {
        if (cut.locked || hit?.wall.locked) return this.say(app, 'Unlock the wall or cut-out before deleting it.');
        store.edit('Delete cut-out', (d) => deleteCutout(d, id));
        if (store.plan === plan) return;
        this.clearSelection(app, id);
        return this.say(app, 'Cut-out deleted.', sound);
      }
      return this.selectItem(app, Selection.Cutout, id);
    }
    if (tool === Tool.Delete) {
      if (!hit) return this.say(app, 'Point at a wall, door, cut-out or soffit to delete it.');
      if (hit.wall.locked || hit.opening?.locked)
        return this.say(app, 'Unlock the wall or opening before deleting it.');
      if (hit.opening) {
        const id = hit.opening.id;
        store.edit('Delete door', (d) => deleteOpening(d, id));
        if (store.plan === plan) return;
        return this.say(app, 'Door deleted.', sound);
      }
      const id = hit.wall.id;
      store.edit('Delete wall', (d) => deleteWall(d, id));
      if (store.plan === plan) return;
      this.clearSelection(app, id);
      return this.say(app, 'Wall deleted.', sound);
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
      return this.say(
        app,
        id ? `${formatLength(width)} ${isDoor ? 'door' : 'opening'} added.` : 'No room for it there.',
        sound,
      );
    }
    if (tool === Tool.Select) {
      if (hit?.opening) return this.selectItem(app, Selection.Door, hit.opening.id);
      if (hit) return this.selectItem(app, Selection.Wall, hit.wall.id);
      const floor = this.floorPoint();
      if (floor) {
        const faces = findRoomFaces(plan);
        const face = faceAt(faces, floor);
        const named = face && resolveRooms(plan, faces).find((room) => room.face?.key === face.key);
        if (named) return this.selectItem(app, Selection.Room, named.room.id);
        if (face) this.say(app, 'To name this room, choose Add > Room name.');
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
    const plan = editTarget().plan;
    const kind = app.getValue(AppState, 'selectedKind') ?? Selection.None;
    const id = app.getValue(AppState, 'selectedId') ?? '';
    let side: 1 | -1 = 1;
    if (kind === Selection.Cutout) {
      const cut = plan.cutouts.find((c) => c.id === id),
        wall = plan.walls.find((w) => w.id === cut?.wallId);
      if (wall) {
        const { a, b } = wallEnds(plan, wall);
        side = wallFaceSide(a, b, worldToPlan(transform, { x: this.ray.origin.x, z: this.ray.origin.z }));
      }
      if (this.drag?.kind === 'aperture') side = this.drag.faceSide;
    }
    const key = `${kind}:${id}:${plan.updatedAt}:${transform.theta},${transform.tx},${transform.tz}:${side}`;
    if (key === this.handlesKey && this.handlesPlan === plan) return;
    this.handlesPlan = plan;
    this.handlesKey = key;
    this.setHandles(handlesFor(plan, kind, id, side));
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
      if (f?.shape === 'box') {
        info = [f.x, f.y, f.z].map((v) => v.toFixed(2)).join(',');
        yaw = f.yaw;
      }
    }
    app.setValue(AppState, 'selectionInfo', info);
    app.setValue(AppState, 'selectedYaw', yaw);
  }

  private setHandles(handles: Handle[]): void {
    if (!handles.length && !this.handles.length) return;
    if (handles.length > this.handleMeshes.length) handles = handles.slice(0, this.handleMeshes.length);
    if (!handles.length) this.handlesKey = '';
    this.handles = handles;
    const { transform } = appContext();
    while (this.handleGroup.children.length > handles.length) this.handleGroup.children.at(-1)!.removeFromParent();
    while (this.handleGroup.children.length < handles.length)
      this.handleGroup.add(this.handleMeshes[this.handleGroup.children.length]!);
    handles.forEach((h, i) => {
      const w = planToWorld(transform, h);
      const m = this.handleGroup.children[i] as Mesh;
      m.position.set(w.x, h.z * INCH_M, w.z);
      // The wall's slide handle is a flatter disc-like blob so it reads differently from corners;
      // the turn handle is a wide flat puck.
      if (h.kind === 'volume-rotate') m.scale.set(1.3, 0.45, 1.3);
      else m.scale.set(1, h.kind === 'wall' ? 0.6 : 1, 1);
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
      m.material = x === h ? this.handleHoverMat : this.handleMat;
      const s = (x.kind === 'node' ? 1.2 : x.kind === 'volume-rotate' ? 1.3 : 1) * (x === h ? 1.35 : 1);
      m.scale.set(s, (x.kind === 'wall' ? 0.6 : x.kind === 'volume-rotate' ? 0.35 : 1) * s, s);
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
    const store = editTarget();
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
      this.say(
        app,
        ok && c
          ? `Door: ${formatLength(c.fromA)} | ${formatLength(c.fromB)} to the corners.`
          : 'The door is at the end of its wall.',
      );
    }
  }

  private alongWall(wallId: string, p: Vec2): number {
    const plan = editTarget().plan;
    const w = plan.walls.find((x) => x.id === wallId);
    if (!w) return 0;
    const { a, b } = wallEnds(plan, w);
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / len;
  }

  private wallSummary(wallId: string): string {
    const plan = editTarget().plan;
    const w = plan.walls.find((x) => x.id === wallId);
    if (!w) return '';
    return `${formatLength(wallClearLength(plan, w))} long.`;
  }

  // --- Drags -----------------------------------------------------------------

  /** Squeeze uses the same transactional drag logic, immediately, and only
   * after the interaction router has given floating panels first refusal. */
  private beginGripDrag(): void {
    if (this.hoverHandle) {
      this.beginDrag(this.hoverHandle);
      return;
    }
    if (this.pinHit) {
      this.beginPinDrag(this.pinHit.id, this.pinHit.reach);
      return;
    }
    if (this.hiddenHit) {
      this.beginHiddenRegionDrag(this.hiddenHit.region.id, this.hiddenHit.distance);
      return;
    }
    if (this.fixtureHit) {
      this.beginFixtureDrag(this.fixtureHit);
      return;
    }
    const hit = this.wallHit;
    if (!hit || this.measureHit) return;
    const plan = editTarget().plan;
    const cut = hit.opening
      ? undefined
      : plan.cutouts.find((c) => c.wallId === hit.wall.id && insideOutline({ u: hit.along, v: hit.height }, c.points));
    if (hit.opening || cut) {
      this.beginAperture(hit.wall.id, hit.opening?.id ?? cut!.id, !!cut, 'move', hit.along, hit.height, hit.distance);
      return;
    }
    const { a, b } = wallEnds(plan, hit.wall);
    const t = hit.along / (hit.length || 1);
    this.beginDrag({
      kind: 'wall',
      wallId: hit.wall.id,
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
      z: hit.height,
    });
  }

  private beginHiddenRegionDrag(id: string, reach: number): boolean {
    const bounds = volumeBounds(editTarget().plan, id, true);
    return !!bounds && this.beginVolumeMove(id, true, bounds, reach, false);
  }

  private beginVolumeMove(
    id: string,
    region: boolean,
    bounds: VolumeBounds,
    reach: number,
    floorBox: boolean,
  ): boolean {
    this.smoothOn = false;
    this.grabZ = Math.max(
      bounds.z,
      Math.min(bounds.z + bounds.height, (this.ray.origin.y + this.ray.dir.y * reach) / INCH_M),
    );
    const held = this.heldPoint(reach);
    this.drag = {
      kind: 'fixture',
      region,
      id,
      shape: 'box',
      plane: null,
      moved: false,
      reach,
      extra: 0,
      grab: { x: bounds.x, y: bounds.y },
      grabZ: this.grabZ,
      offset: { x: bounds.x - held.x, y: bounds.y - held.y },
      bottom: bounds.z,
      pointerZ: bounds.z + bounds.height / 2,
      yaw: bounds.yaw,
      rotated: false,
      floorBox,
      flush: null,
    };
    if (region) interaction.draggedHiddenRegion = id;
    editTarget().begin(region ? 'Move hidden area' : 'Move fixture');
    return true;
  }

  private beginDrag(h: Handle): void {
    if (h.kind === 'volume-rotate') {
      const store = editTarget(),
        start = volumeBounds(store.plan, h.id, h.region);
      if (!start) return;
      this.smoothOn = false;
      const reach = this.reachTo(h);
      const drag: RotateDrag = {
        kind: 'volume-rotate',
        handle: h,
        start: { ...start },
        startAngle: 0,
        pointerZ: h.z,
        grab: { x: h.x, y: h.y },
        grabZ: h.z,
        reach,
        extra: 0,
        moved: false,
      };
      this.drag = drag;
      drag.startAngle = angleAround(start, this.heldPoint(reach));
      if (h.region) interaction.draggedHiddenRegion = h.id;
      store.begin(h.region ? 'Turn hidden area' : 'Turn fixture');
      return;
    }
    if (h.kind === 'volume-resize') {
      const store = editTarget(),
        start = volumeBounds(store.plan, h.id, h.region);
      if (!start) return;
      this.smoothOn = false;
      const reach = this.reachTo(h);
      const drag: VolumeDrag = {
        kind: 'volume-resize',
        handle: h,
        start: { ...start },
        startPoint: { x: 0, y: 0 },
        startZ: 0,
        pointerZ: h.z,
        grab: { x: h.x, y: h.y },
        grabZ: h.z,
        reach,
        extra: 0,
        moved: false,
      };
      this.drag = drag;
      drag.startPoint = this.heldPoint(reach);
      drag.startZ = this.held3.y / INCH_M;
      if (h.region) interaction.draggedHiddenRegion = h.id;
      store.begin(h.region ? 'Resize hidden area' : 'Resize fixture');
      return;
    }
    if (h.kind === 'cutout-vertex') {
      this.beginAperture(
        h.wallId,
        h.id,
        true,
        'vertex-' + h.vertexIndex,
        this.alongWall(h.wallId, h),
        h.z,
        this.reachTo(h),
        h.faceSide,
      );
      return;
    }
    if (h.kind === 'aperture') {
      this.beginAperture(
        h.wallId,
        h.id,
        h.cutout,
        h.edge,
        this.alongWall(h.wallId, h),
        h.z,
        this.reachTo(h),
        h.faceSide,
      );
      return;
    }
    this.smoothOn = false;
    this.grabZ = h.z;
    const store = editTarget();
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
      this.drag = {
        kind: 'node',
        nodeId: h.nodeId,
        moved: false,
        from: others[0],
        alsoFrom: others.slice(1),
        reach,
        extra: 0,
        offset: { x: h.x - held.x, y: h.y - held.y },
        axis: primaryAxis(plan),
        grab: { x: h.x, y: h.y },
        grabZ: h.z,
        fine: { x: 0, y: 0 },
      };
      store.begin('Move corner');
    } else if (h.kind === 'door') {
      const reach = this.reachTo(h);
      const door = plan.openings.find((o) => o.id === h.openingId);
      if (!door) return;
      this.drag = {
        kind: 'door',
        openingId: h.openingId,
        wallId: h.wallId,
        moved: false,
        reach,
        extra: 0,
        grabAlong: this.alongWall(h.wallId, this.heldPoint(reach)),
        startOffset: door.offset,
        grab: { x: h.x, y: h.y },
        grabZ: h.z,
        fine: 0,
      };
      store.begin('Move door');
    } else {
      const reach = this.reachTo(h);
      const wall = plan.walls.find((w) => w.id === h.wallId);
      if (!wall) return;
      this.drag = {
        kind: 'wall',
        wallId: h.wallId,
        start: this.heldPoint(reach),
        moved: false,
        reach,
        extra: 0,
        ends: { ...wallEnds(plan, wall), thickness: wall.thickness },
        across: 0,
        grab: { x: h.x, y: h.y },
        grabZ: h.z,
        fine: 0,
      };
      store.begin('Move wall');
    }
  }

  /** Live dimensions while dragging: wall lengths at a moving corner, distance slid, door clearances. */
  private dragLabels(): void {
    const drag = this.drag;
    if (!drag || !drag.moved) return this.hud?.clearFrom(0);
    const { session, transform } = appContext();
    const plan = editTarget().plan;
    this.labelCount = 0;
    if (drag.kind === 'node') {
      for (const w of plan.walls) if (w.a === drag.nodeId || w.b === drag.nodeId) this.wallLabel(plan, w.id);
    } else if (drag.kind === 'wall') {
      this.wallLabel(plan, drag.wallId);
      const own = plan.walls.find((w) => w.id === drag.wallId);
      if (own)
        for (const w of plan.walls)
          if (w.id !== own.id && (w.a === own.a || w.b === own.a || w.a === own.b || w.b === own.b))
            this.wallLabel(plan, w.id);
    } else if (drag.kind === 'aperture') {
      const c = plan.cutouts.find((x) => x.id === drag.id),
        o = plan.openings.find((x) => x.id === drag.id),
        p = this.heldHandle(drag);
      const b = c ? cutoutBounds(c) : o ? { width: o.width, height: o.height, v: o.sill } : null;
      if (b && p) {
        if (c && drag.edge.startsWith('vertex-')) {
          const i = Number(drag.edge.slice(7)),
            v = c.points[i],
            prev = c.points[(i + c.points.length - 1) % c.points.length],
            next = c.points[(i + 1) % c.points.length];
          if (v && prev && next) {
            this.showDimension(`U ${formatLength(v.u)} | V ${formatLength(v.v)}`, p, drag.pointerZ + 8);
            this.showDimension(
              `Edges ${formatLength(Math.hypot(v.u - prev.u, v.v - prev.v))} | ${formatLength(Math.hypot(v.u - next.u, v.v - next.v))}`,
              p,
              drag.pointerZ + 14,
            );
          }
        } else
          this.showDimension(
            `${formatLength(b.width)} x ${formatLength(b.height)} | sill ${formatLength(b.v)}`,
            p,
            drag.pointerZ + 8,
          );
        if (o) {
          const clearance = doorClearances(plan, o.id);
          if (clearance)
            this.showDimension(
              `${formatLength(clearance.fromA)} | ${formatLength(clearance.fromB)}`,
              p,
              drag.pointerZ + 14,
            );
        }
      }
    } else if (drag.kind === 'door') {
      const c = doorClearances(plan, drag.openingId);
      const h = handlesFor(plan, 'door', drag.openingId)[0];
      if (c && h) this.showDimension(`${formatLength(c.fromA)} | ${formatLength(c.fromB)}`, h, 90);
    } else if (drag.kind === 'volume-rotate') {
      const v = volumeBounds(plan, drag.handle.id, drag.handle.region);
      if (v) {
        const deg = Math.round((((v.yaw * 180) / Math.PI) % 360 + 360) % 360);
        this.showDimension(`${deg}\u00b0`, volumeRotatePoint(v), v.z + v.height + 6);
      }
    } else if (drag.kind === 'volume-resize') {
      const v = volumeBounds(plan, drag.handle.id, drag.handle.region);
      if (v)
        this.showDimension(
          `${formatLength(v.width)} x ${formatLength(v.depth)} x ${formatLength(v.height)}`,
          v,
          v.z + v.height + 6,
        );
    } else if (drag.kind === 'fixture' || drag.kind === 'pin') {
      const f = plan.fixtures.find((x) => x.id === (drag.kind === 'pin' ? drag.markerId : drag.id));
      if (f)
        this.showDimension(
          f.attachment.kind === 'wall'
            ? `${formatLength(f.attachment.offset)} along | ${formatLength(f.z)} up`
            : `${formatLength(f.x)} / ${formatLength(f.y)}${drag.kind === 'fixture' && drag.flush ? ' | Flush against wall' : ''}`,
          f,
          f.z + Math.max(f.height, 4) + 6,
        );
    }
    this.hud.clearFrom(this.labelCount);
  }

  private wallLabel(plan: Plan, wallId: string): void {
    const w = plan.walls.find((x) => x.id === wallId);
    if (!w) return;
    const { a, b } = wallEnds(plan, w);
    this.showDimension(formatLength(wallClearLength(plan, w)), { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, 50);
  }

  private showDimension(text: string, at: Vec2, z: number): void {
    if (this.labelCount >= this.hud.capacity) return;
    const w = planToWorld(appContext().transform, at);
    this.hud.show(this.labelCount++, text, this.labelPos.set(w.x, z * INCH_M, w.z));
  }

  private continueDrag(app: Entity): void {
    const drag = this.drag!;
    const { session, transform } = appContext();
    const store = editTarget();
    const plan = store.plan;
    if (drag.kind === 'volume-resize') return this.continueVolumeResize(app, drag);
    if (drag.kind === 'volume-rotate') return this.continueVolumeRotate(app, drag);
    if (drag.kind === 'aperture') return this.continueAperture(drag);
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
      const snapped = {
        x: Math.round((result.point.x + drag.fine.x) * 4) / 4,
        y: Math.round((result.point.y + drag.fine.y) * 4) / 4,
      };
      if (snapped.x === node.x && snapped.y === node.y) return;
      if (!drag.moved && !fine && Math.hypot(snapped.x - node.x, snapped.y - node.y) < dragStartIn(drag.reach)) return;
      drag.moved = true;
      const ok = store.edit('Move corner', (d) => {
        moveNode(d, drag.nodeId, snapped);
        return true;
      });
      // Refused (a door would not fit): no snap shown for a spot the corner never reached.
      if (!ok) return this.snapVis.hideSnap();
      this.dragSnapped = result.kind !== 'free';
      feedback.edge(
        'snap',
        this.dragSnapped ? (result.targetId ?? result.kind) : null,
        'right',
        this.soundAtPlan(result.point, drag.grabZ),
      );
      this.snapVis.showSnap(result);
      this.dragStatus(
        app,
        result.kind === 'endpoint'
          ? 'Release to join these corners.'
          : 'Moving corner. Drop it on another corner to join them.',
      );
    } else if (drag.kind === 'wall') {
      const delta = sub(this.heldPoint(drag.reach), drag.start);
      // Slide only across the wall so it stays parallel; it lines up with other
      // corners and wall faces when close, whole inches otherwise.
      if (!plan.walls.some((w) => w.id === drag.wallId)) return this.cancelDrag();
      const { a, b } = drag.ends;
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const n = { x: -(b.y - a.y) / len, y: (b.x - a.x) / len };
      const raw = delta.x * n.x + delta.y * n.y;
      if (!drag.moved && drag.fine === 0 && Math.abs(raw) < dragStartIn(drag.reach)) return;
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
      this.dragSnapped = !!s.guide;
      feedback.edge('snap', this.dragSnapped, 'right', this.held3);
      if (s.guide) {
        const mid = { x: (a.x + b.x) / 2 + n.x * s.across, y: (a.y + b.y) / 2 + n.y * s.across };
        this.snapVis.showGuides(mid, [{ origin: s.guide.p, d: s.guide.d }]);
      } else this.snapVis.hideSnap();
      this.dragStatus(app, s.guide ? 'Lined up. Release to keep it here.' : 'Sliding wall.');
    } else {
      const door = plan.openings.find((o) => o.id === drag.openingId);
      if (!door) return this.cancelDrag();
      let offset =
        Math.round(drag.startOffset + this.alongWall(drag.wallId, this.heldPoint(drag.reach)) - drag.grabAlong) +
        drag.fine;
      // Centred on its wall when close.
      const host = plan.walls.find((w) => w.id === drag.wallId);
      const mid = host ? wallLength(plan, host) / 2 : null;
      if (drag.fine === 0 && mid !== null && Math.abs(offset - mid) <= snapTolerance(drag.reach))
        offset = Math.round(mid * 4) / 4;
      if (offset === door.offset) return;
      if (!drag.moved && Math.abs(offset - door.offset) < dragStartIn(drag.reach)) return;
      drag.moved = true;
      store.edit('Move door', (d) => void slideOpening(d, drag.openingId, offset));
      this.dragStatus(app, 'Sliding door.');
    }
  }

  /** The pin under the ray (its marker within a few centimeters of it, nearer than any wall hit). */
  private pinUnderRay(): { id: string; reach: number } | null {
    const { session, transform } = appContext();
    const r = this.ray;
    let best: { id: string; reach: number; miss: number } | null = null;
    for (const m of fixtureMarkers(editTarget().plan)) {
      const w = planToWorld(transform, m);
      const vx = w.x - r.origin.x;
      const vy = m.z * INCH_M - r.origin.y;
      const vz = w.z - r.origin.z;
      const t = vx * r.dir.x + vy * r.dir.y + vz * r.dir.z;
      if (t <= 0) continue;
      const miss = Math.hypot(vx - r.dir.x * t, vy - r.dir.y * t, vz - r.dir.z * t);
      if (miss > 0.05 + t * 0.015) continue;
      if (this.wallHit && this.wallHit.distance < t - 0.15) continue;
      if (!best || miss < best.miss) {
        best = { id: m.id, reach: t, miss };
        // Keep the drag reach at the marker center; the hover dot lands on
        // the sphere itself, including aim-assist near misses.
        if (miss <= 0.03) {
          const entry = t - Math.sqrt(0.03 * 0.03 - miss * miss);
          this.pinSurface.set(r.origin.x + r.dir.x * entry, r.origin.y + r.dir.y * entry, r.origin.z + r.dir.z * entry);
        } else {
          this.pinSurface
            .set(r.dir.x * t - vx, r.dir.y * t - vy, r.dir.z * t - vz)
            .multiplyScalar(0.03 / miss)
            .add(this.pointerA.set(w.x, m.z * INCH_M, w.z));
        }
      }
    }
    return best ? { id: best.id, reach: best.reach } : null;
  }
  private pinHit: { id: string; reach: number } | null = null;

  /** Hold a pin and move it: its back snaps onto a wall face or its bottom onto the floor (see surfaceSnap). */
  private beginPinDrag(id: string, reach: number): void {
    this.smoothOn = false;
    const store = editTarget();
    const plan = store.plan;
    const m = fixtureMarkers(plan).find((x) => x.id === id);
    if (!m) return;
    this.grabZ = m.z;
    const faces = wallFaces(plan);
    // Already on a wall face (or the floor)? Start attached, so it doesn't jump.
    const start = surfaceSnap({ x: m.x, y: m.y, z: m.z }, null, faces);
    const on = start.on && (start.on.kind === 'floor' ? m.z < 0.5 : start.on.wallId === m.wallId) ? start.on : null;
    this.drag = {
      kind: 'pin',
      markerId: id,
      moved: false,
      reach,
      extra: 0,
      grab: { x: m.x, y: m.y },
      grabZ: m.z,
      offset: { x: 0, y: 0, z: 0 },
      on,
      faces,
      z: m.z,
    };
    const held = this.heldPoint(reach);
    this.drag.offset = { x: m.x - held.x, y: m.y - held.y, z: m.z - this.held3.y / INCH_M };
    store.begin('Move pin');
  }

  private continuePinDrag(app: Entity, drag: Extract<Drag, { kind: 'pin' }>): void {
    const store = editTarget();
    const held2 = this.heldPoint(drag.reach);
    const raw = { x: held2.x + drag.offset.x, y: held2.y + drag.offset.y, z: this.held3.y / INCH_M + drag.offset.z };
    const r = surfaceSnap(raw, drag.on, drag.faces);
    if (r.changed) {
      // Onto another surface (or off one): carry on from here, relative to the hand, rather than jump.
      drag.offset = {
        x: drag.offset.x + (r.p.x - raw.x),
        y: drag.offset.y + (r.p.y - raw.y),
        z: drag.offset.z + (r.p.z - raw.z),
      };
      drag.on = r.on;
      const where =
        r.on?.kind === 'floor'
          ? 'on the floor'
          : r.on
            ? 'on the wall'
            : 'free (pull back to a wall or the floor to set it on one)';
      this.dragStatus(app, `Pin ${where}.`);
    }
    const m = fixtureMarkers(store.plan).find((x) => x.id === drag.markerId);
    if (!m) return this.cancelDrag();
    const p = { x: Math.round(r.p.x * 4) / 4, y: Math.round(r.p.y * 4) / 4, z: Math.round(r.p.z * 4) / 4 };
    if (p.x === m.x && p.y === m.y && p.z === m.z) return;
    if (!drag.moved && Math.hypot(p.x - drag.grab.x, p.y - drag.grab.y, p.z - drag.grabZ) < dragStartIn(drag.reach)) return;
    drag.moved = true;
    drag.z = p.z;
    const wallId = r.on?.kind === 'wall' ? r.on.wallId : null;
    store.edit('Move pin', (d) => moveMarker(d, drag.markerId, p, wallId));
  }

  private fixtureCenter(plan: Plan, fixture: Fixture): Vec2 | null {
    if (fixture.shape !== 'rect') return fixture;
    const poly = fixtureFootprint(plan, fixture);
    if (!poly.length) return null;
    return {
      x: poly.reduce((sum, p) => sum + p.x / poly.length, 0),
      y: poly.reduce((sum, p) => sum + p.y / poly.length, 0),
    };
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

  /** Turn handle: the box turns about its center as far as the handle went round it, with 15 degree detents. */
  private continueVolumeRotate(app: Entity, drag: RotateDrag): void {
    const store = editTarget(),
      plan = store.plan,
      h = drag.handle,
      current = volumeBounds(plan, h.id, h.region);
    if (!current) return this.cancelDrag();
    const p = this.heldPoint(drag.reach);
    const raw = rotatedYaw(drag.start.yaw, drag.startAngle, angleAround(drag.start, p));
    // The same click-or-drag rule as everything else: the arc the handle travelled.
    const radius = Math.hypot(drag.grab.x - drag.start.x, drag.grab.y - drag.start.y);
    if (!drag.moved && Math.abs(raw - drag.start.yaw) * radius < dragStartIn(drag.reach)) return;
    const yaw = detentYaw(raw);
    if (Math.abs(yaw - current.yaw) < 1e-4) return;
    const before = Math.round(current.yaw / (Math.PI / 12));
    store.edit(h.region ? 'Turn hidden area' : 'Turn fixture', (d) => {
      if (h.region) {
        const r = d.hiddenRegions.find((r) => r.id === h.id);
        if (r && !r.locked) r.yaw = yaw;
      } else updateFixture(d, h.id, { yaw });
    });
    if (store.plan !== plan) {
      drag.moved = true;
      if (Math.round(yaw / (Math.PI / 12)) !== before) feedback.emit('detent', 'right', this.held3);
      this.dragStatus(app, 'Turning.');
    }
  }

  private continueVolumeResize(app: Entity, drag: VolumeDrag): void {
    const store = editTarget(),
      plan = store.plan,
      h = drag.handle,
      current = volumeBounds(plan, h.id, h.region);
    if (!current) return this.cancelDrag();
    const p = this.heldPoint(drag.reach),
      dx = p.x - drag.startPoint.x,
      dy = p.y - drag.startPoint.y,
      dz = this.held3.y / INCH_M - drag.startZ;
    if (!drag.moved && Math.hypot(dx, dy, dz) < dragStartIn(drag.reach)) return;
    const next = resizeVolume(drag.start, h, dx, dy, dz, h.region);
    if (
      next.width === current.width &&
      next.depth === current.depth &&
      next.height === current.height &&
      next.x === current.x &&
      next.y === current.y
    )
      return;
    store.edit(h.region ? 'Resize hidden area' : 'Resize fixture', (d) => {
      if (h.region) {
        const r = d.hiddenRegions.find((r) => r.id === h.id);
        if (r && !r.locked) Object.assign(r, HiddenRegionSchema.parse({ ...r, ...next }));
      } else
        updateFixture(d, h.id, {
          x: next.x,
          y: next.y,
          width: next.width,
          depth: next.depth,
          ...(h.top ? { height: next.height } : {}),
        });
    });
    if (store.plan !== plan) {
      drag.moved = true;
      const v = volumeBounds(store.plan, h.id, h.region);
      if (v) drag.pointerZ = volumeHandlePoint(v, h).z;
      this.dragStatus(app, 'Resizing volume.');
    }
  }

  private beginAperture(
    wallId: string,
    id: string,
    cutout: boolean,
    edge: string,
    u: number,
    v: number,
    reach: number,
    side?: 1 | -1,
  ): boolean {
    const store = editTarget(),
      plan = store.plan,
      w = plan.walls.find((x) => x.id === wallId);
    const c = cutout ? plan.cutouts.find((x) => x.id === id) : undefined,
      o = !cutout ? plan.openings.find((x) => x.id === id) : undefined;
    if (!w || w.locked || (!c && !o) || c?.locked || o?.locked) return false;
    const { a, b } = wallEnds(plan, w),
      t = appContext().transform,
      aw = planToWorld(t, a),
      bw = planToWorld(t, b);
    const faceSide = side ?? wallFaceSide(a, b, worldToPlan(t, { x: this.ray.origin.x, z: this.ray.origin.z }));
    const fp = wallFootprints(plan).get(w.id);
    if (!fp) return false;
    const face = planToWorld(t, footprintFacePoint(fp, 0, cutout ? faceSide : 0));
    const plane = {
      point: new Vector3(face.x, 0, face.z),
      normal: new Vector3(aw.z - bw.z, 0, bw.x - aw.x).normalize(),
    };
    const hit = this.rectHeldPoint(plane);
    if (!hit) return false;
    const bounds = c
      ? cutoutBounds(c)
      : { u: o!.offset - o!.width / 2, v: o!.sill, width: o!.width, height: o!.height };
    this.drag = {
      kind: 'aperture',
      wallId,
      id,
      cutout,
      edge,
      plane,
      faceSide,
      bounds,
      startU: this.alongWall(wallId, hit),
      startV: hit.z,
      pointerU: u,
      pointerZ: v,
      grabU: u - bounds.u,
      grabV: v - bounds.v,
      reach,
      extra: 0,
      moved: false,
      grab: { x: hit.x, y: hit.y },
      grabZ: v,
    };
    store.begin(cutout ? 'Adjust cutout' : 'Adjust opening');
    return true;
  }

  private continueAperture(drag: ApertureDrag): void {
    const store = editTarget(),
      plan = store.plan,
      w = plan.walls.find((x) => x.id === drag.wallId);
    const o = plan.openings.find((x) => x.id === drag.id),
      c = plan.cutouts.find((x) => x.id === drag.id);
    const hit = this.rectHeldPoint(drag.plane);
    if (!w || !hit || (!o && !c)) return;
    const du = this.alongWall(w.id, hit) - drag.startU,
      dv = hit.z - drag.startV;
    const b = drag.bounds,
      len = wallLength(plan, w);
    if (!drag.moved && Math.hypot(du, dv) < dragStartIn(drag.reach)) return;
    let ok = false;
    if (c && drag.edge.startsWith('vertex-')) {
      const index = Number(drag.edge.slice(7));
      ok = store.edit('Move cutout vertex', (d) =>
        moveCutoutVertex(d, c.id, index, b.u + drag.grabU + du, b.v + drag.grabV + dv),
      );
      if (ok) {
        const p = store.plan.cutouts.find((x) => x.id === c.id)?.points[index];
        if (p) {
          drag.pointerU = p.u;
          drag.pointerZ = p.v;
          drag.moved = true;
        }
      }
      return;
    }
    if (drag.edge === 'move') {
      if (c) {
        const now = cutoutBounds(c);
        ok = store.edit('Move cutout', (d) => moveCutout(d, c.id, b.u + du - now.u, b.v + dv - now.v));
      } else if (o) {
        ok = store.edit('Slide opening', (d) => {
          const moved = slideOpening(d, o.id, b.u + b.width / 2 + du);
          if (o.type !== 'door') setOpeningSill(d, o.id, Math.max(0, Math.min(w.height - o.height, b.v + dv)));
          return moved;
        });
      }
    } else {
      const gap = c ? 0 : OPENING_END_CLEARANCE,
        min = c ? CUTOUT_MIN_IN : 1;
      let left = b.u,
        right = b.u + b.width,
        bottom = b.v,
        top = b.v + b.height;
      if (drag.edge.includes('left')) left = Math.max(gap, Math.min(right - min, left + du));
      if (drag.edge.includes('right')) right = Math.min(len - gap, Math.max(left + min, right + du));
      if (drag.edge.includes('bottom') && o?.type !== 'door') bottom = Math.max(0, Math.min(top - min, bottom + dv));
      if (drag.edge.includes('top')) top = Math.min(w.height, Math.max(bottom + min, top + dv));
      if (c)
        ok = store.edit('Resize cutout', (d) => {
          if (!setCutoutBounds(d, c.id, { width: right - left, height: top - bottom, sill: bottom })) return false;
          const next = d.cutouts.find((x) => x.id === c.id)!;
          return moveCutout(d, c.id, left - cutoutBounds(next).u, 0);
        });
      else if (o)
        ok = store.edit('Resize opening', (d) =>
          setOpeningBounds(d, o.id, {
            offset: (left + right) / 2,
            width: right - left,
            height: top - bottom,
            sill: bottom,
          }),
        );
    }
    if (ok) {
      drag.moved = true;
      const next = store.plan,
        ap = next.openings.find((x) => x.id === drag.id),
        cut = next.cutouts.find((x) => x.id === drag.id);
      const box = cut
        ? cutoutBounds(cut)
        : ap
          ? { u: ap.offset - ap.width / 2, v: ap.sill, width: ap.width, height: ap.height }
          : b;
      drag.pointerU =
        drag.edge === 'move'
          ? box.u + drag.grabU
          : drag.edge.includes('left')
            ? box.u
            : drag.edge.includes('right')
              ? box.u + box.width
              : box.u + box.width / 2;
      drag.pointerZ =
        drag.edge === 'move'
          ? box.v + drag.grabV
          : drag.edge.includes('bottom')
            ? box.v
            : drag.edge.includes('top')
              ? box.v + box.height
              : box.v + box.height / 2;
    }
  }

  private beginFixtureDrag(hit: FixturePick): boolean {
    const { transform } = appContext();
    const store = editTarget();
    const plan = store.plan;
    const f = plan.fixtures.find((item) => item.id === hit.fixture.id);
    if (!f || f.locked || f.shape === 'point') return false;
    if (f.shape === 'box') {
      const bounds = volumeBounds(plan, f.id, false);
      return !!bounds && this.beginVolumeMove(f.id, false, bounds, hit.distance, f.category !== 'soffit');
    }
    const center = this.fixtureCenter(plan, f);
    if (!center) return false;
    this.smoothOn = false;
    this.grabZ = (this.ray.origin.y + this.ray.dir.y * hit.distance) / INCH_M;
    let plane: FixtureDrag['plane'] = null;
    let baseZ = this.grabZ;
    let held: Vec2;
    {
      const wall = plan.walls.find((item) => item.id === f.attachment.wallId);
      if (!wall || wall.demolish) return false;
      const { a, b } = wallEnds(plan, wall);
      const aw = planToWorld(transform, a),
        bw = planToWorld(transform, b);
      const at = planToWorld(transform, center);
      plane = { point: new Vector3(at.x, 0, at.z), normal: new Vector3(aw.z - bw.z, 0, bw.x - aw.x).normalize() };
      const point = this.rectHeldPoint(plane);
      if (!point) return false;
      held = point;
      baseZ = point.z;
    }
    this.drag = {
      kind: 'fixture',
      region: false,
      shape: f.shape,
      id: f.id,
      plane,
      moved: false,
      reach: hit.distance,
      extra: 0,
      grab: center,
      grabZ: baseZ,
      offset: { x: center.x - held.x, y: center.y - held.y },
      bottom: f.z,
      pointerZ: f.z + f.height / 2,
      yaw: 0,
      rotated: false,
      floorBox: false,
      flush: null,
    };
    store.begin('Move fixture');
    return true;
  }

  private continueFixtureDrag(app: Entity, drag: FixtureDrag): void {
    const store = editTarget();
    const plan = store.plan;
    const f = drag.region ? undefined : plan.fixtures.find((item) => item.id === drag.id);
    const volume = drag.shape === 'box' ? volumeBounds(plan, drag.id, drag.region) : undefined;
    if (drag.shape === 'box' ? !volume : !f || f.locked || f.shape !== 'rect') return this.cancelDrag();
    const wallPoint = drag.plane ? this.rectHeldPoint(drag.plane) : null;
    if (drag.plane && !wallPoint) return;
    const point = wallPoint ?? this.heldPoint(drag.reach);
    const raw = {
      x: point.x + drag.offset.x,
      y: point.y + drag.offset.y,
      z: wallPoint ? drag.bottom + wallPoint.z - drag.grabZ : drag.bottom,
    };
    const rotation = volume ? (drag.rotated ? detentYaw(drag.yaw) : volume.yaw) : 0;
    if (
      !drag.moved &&
      Math.hypot(raw.x - drag.grab.x, raw.y - drag.grab.y, raw.z - drag.bottom) < dragStartIn(drag.reach) &&
      (!volume || Math.abs(rotation - volume.yaw) < 0.001)
    )
      return;
    const flush = drag.floorBox && f?.shape === 'box' ? snapBoxToWall(plan, raw, f, drag.flush) : null;
    if (flush) drag.yaw = flush.yaw;
    drag.flush = flush;
    feedback.edge(
      'flush',
      flush?.wallId ?? null,
      'right',
      flush ? this.soundAtPlan(flush, raw.z + (volume?.height ?? f?.height ?? 0) / 2) : undefined,
    );
    const snapped =
      volume && !drag.region && !flush
        ? snap(plan, raw, {
            ...defaultSnapOptions,
            axisAngle: primaryAxis(plan),
            tolerance: snapTolerance(drag.reach),
            ignoreFixtures: true,
          })
        : null;
    feedback.edge(
      'snap',
      snapped && snapped.kind !== 'free' ? (snapped.targetId ?? snapped.kind) : null,
      'right',
      snapped ? this.soundAtPlan(snapped.point, raw.z + (volume?.height ?? f?.height ?? 0) / 2) : undefined,
    );
    const round = (n: number) => Math.round(n * 4) / 4;
    const next = flush
      ? { x: flush.x, y: flush.y, z: raw.z, yaw: flush.yaw }
      : snapped
        ? { ...snapped.point, z: raw.z, yaw: rotation }
        : { x: round(raw.x), y: round(raw.y), z: round(raw.z), ...(volume ? { yaw: rotation } : {}) };
    const changed = store.edit(drag.region ? 'Move hidden area' : 'Move fixture', (d) => {
      if (!drag.region) return moveFixtureOnSurface(d, drag.id, next);
      const region = d.hiddenRegions.find((r) => r.id === drag.id);
      if (!region || region.locked) return false;
      const x = Math.max(-24000, Math.min(24000, next.x)),
        y = Math.max(-24000, Math.min(24000, next.y)),
        yaw = next.yaw ?? region.yaw;
      if (region.x === x && region.y === y && region.yaw === yaw) return false;
      region.x = x;
      region.y = y;
      region.yaw = yaw;
      return true;
    });
    if (!changed) return;
    drag.moved = true;
    const moved = drag.region
      ? store.plan.hiddenRegions.find((r) => r.id === drag.id)
      : store.plan.fixtures.find((f) => f.id === drag.id);
    if (moved) drag.pointerZ = moved.z + moved.height / 2;
    this.dragStatus(app, flush ? 'Flush against wall.' : drag.region ? 'Moving hidden area.' : 'Moving fixture.');
  }

  /**
   * Opening a pinch swings the hand's ray in the last moment before the
   * release registers, so a hand drag is finished where the ray pointed a
   * moment earlier (never before the drag began). Controllers keep the last
   * frame: a trigger release barely moves the aim.
   */
  private rewindForRelease(app: Entity): void {
    const drag = this.drag;
    if (!drag?.moved || !interaction.rightIsHand) return;
    const when = Math.max(this.dragStartedAt, performance.now() - RELEASE_REWIND_MS);
    if (!this.rays.at(when, this.rewindRay)) return;
    const live = this.ray;
    this.ray = this.rewindRay;
    // Land exactly on that ray, not eased toward it.
    this.smoothOn = false;
    try {
      this.continueDrag(app);
    } finally {
      this.ray = live;
    }
  }

  private endDrag(app: Entity): void {
    const drag = this.drag!;
    const store = editTarget();
    if (drag.kind === 'node' && drag.moved) {
      // Dropped on another corner: join them.
      const node = store.plan.nodes.find((n) => n.id === drag.nodeId);
      const other =
        node && store.plan.nodes.find((n) => n.id !== drag.nodeId && Math.hypot(n.x - node.x, n.y - node.y) < 0.5);
      if (other) store.edit('Join corners', (d) => mergeNode(d, drag.nodeId, other.id));
    }
    store.end();
    this.drag = null;
    interaction.draggedHiddenRegion = '';
    this.clearancePlan = undefined;
    this.clearance = '';
    feedback.edge('error', null);
    statusBus.context.activeDragText = '';
    feedback.edge('snap', null);
    feedback.edge('flush', null);
    interaction.objectDrag = false;
    this.snapVis.hide();
    this.hud?.clearFrom(0);
    if (drag.kind === 'fixture') {
      if (drag.region) this.selectItem(app, Selection.HiddenRegion, drag.id);
      else {
        const f = store.plan.fixtures.find((item) => item.id === drag.id);
        if (f) this.selectItem(app, f.category === 'soffit' ? Selection.Soffit : Selection.Fixture, f.id);
      }
    }
    if (drag.kind === 'volume-resize' || drag.kind === 'volume-rotate')
      this.selectItem(
        app,
        drag.handle.region
          ? Selection.HiddenRegion
          : store.plan.fixtures.find((f) => f.id === drag.handle.id)?.category === 'soffit'
            ? Selection.Soffit
            : Selection.Fixture,
        drag.handle.id,
      );
    if (drag.kind === 'aperture') this.selectItem(app, drag.cutout ? Selection.Cutout : Selection.Door, drag.id);
    if (drag.kind === 'wall') this.selectItem(app, Selection.Wall, drag.wallId);
    if (!drag.moved) {
      // A press with no movement is a click: select what was under the ray.
      if (drag.kind === 'pin') this.selectItem(app, Selection.Pin, drag.markerId);
      else if (drag.kind === 'door') this.selectItem(app, Selection.Door, drag.openingId);
      else if (drag.kind === 'wall') this.selectItem(app, Selection.Wall, drag.wallId);
    } else {
      const summary =
        drag.kind === 'pin'
          ? drag.on?.kind === 'wall'
            ? ' On the wall.'
            : drag.on
              ? ' On the floor.'
              : ''
          : drag.kind === 'door'
            ? ''
            : drag.kind === 'wall'
              ? ` ${this.wallSummary(drag.wallId)}`
              : '';
      feedback.emit('commit', 'right', this.held3);
      app.setValue(
        AppState,
        'message',
        `${drag.kind === 'volume-resize' ? 'Resized.' : drag.kind === 'volume-rotate' ? 'Turned.' : 'Moved.'}${summary} Undo puts it back.`,
      );
    }
  }

  private cancelDrag(): void {
    this.gripDragging = false;
    interaction.objectDrag = false;
    if (!this.drag) return;
    editTarget().end();
    this.pressUi = true;
    this.armed = null;
    this.drag = null;
    interaction.draggedHiddenRegion = '';
    this.clearancePlan = undefined;
    this.clearance = '';
    feedback.edge('error', null);
    statusBus.context.activeDragText = '';
    feedback.edge('snap', null);
    feedback.edge('flush', null);
    interaction.objectDrag = false;
    this.snapVis.hide();
  }

  // --- Hover highlight -------------------------------------------------------

  private drawHover(tool: string): void {
    const plan = editTarget().plan;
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
    this.setHighlight('', null);
  }

  private openingPrism(wallId: string, offset: number, width: number, height: number): WallPrism | null {
    const plan = editTarget().plan;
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

  private clearancePlan?: Plan;
  private clearance = '';
  private refreshSelectionVisuals(app: Entity, tool: string): void {
    const plan = editTarget().plan,
      t = appContext().transform;
    let kind = '',
      id = '';
    let color: number = tool === Tool.Delete ? SELECTION_COLOR.delete : SELECTION_COLOR.hover;
    const drag = this.drag;
    if (interaction.roomPointerActive && (tool === Tool.Select || tool === Tool.Delete)) {
      if (drag) {
        color =
          (drag.kind === 'fixture' && drag.flush) || (drag.kind === 'pin' && drag.on) || this.dragSnapped
            ? SELECTION_COLOR.snapped
            : SELECTION_COLOR.grabbed;
        if (drag.kind === 'volume-resize' || drag.kind === 'volume-rotate') {
          kind = drag.handle.region ? Selection.HiddenRegion : Selection.Fixture;
          id = drag.handle.id;
        } else if (drag.kind === 'fixture') {
          kind = drag.region ? Selection.HiddenRegion : Selection.Fixture;
          id = drag.id;
        } else if (drag.kind === 'pin') {
          kind = 'pin';
          id = drag.markerId;
        } else if (drag.kind === 'aperture') {
          kind = drag.cutout ? 'cutout' : 'door';
          id = drag.id;
        } else if (drag.kind === 'door') {
          kind = 'door';
          id = drag.openingId;
        } else if (drag.kind === 'wall') {
          kind = 'wall';
          id = drag.wallId;
        } else if (drag.kind === 'node') {
          kind = 'wall';
          id = plan.walls.find((w) => w.a === drag.nodeId || w.b === drag.nodeId)?.id ?? '';
        }
      } else if (this.hoverHandle) {
        const h = this.hoverHandle;
        if (h.kind === 'volume-resize' || h.kind === 'volume-rotate') {
          kind = h.region ? Selection.HiddenRegion : Selection.Fixture;
          id = h.id;
        } else if (h.kind === 'cutout-vertex') {
          kind = 'cutout';
          id = h.id;
        } else if (h.kind === 'aperture') {
          kind = h.cutout ? 'cutout' : 'door';
          id = h.id;
        } else if (h.kind === 'door') {
          kind = 'door';
          id = h.openingId;
        } else if (h.kind === 'wall') {
          kind = 'wall';
          id = h.wallId;
        } else {
          kind = 'wall';
          id = plan.walls.find((w) => w.a === h.nodeId || w.b === h.nodeId)?.id ?? '';
        }
      } else if (this.pinHit) {
        kind = 'pin';
        id = this.pinHit.id;
      } else if (this.hiddenHit) {
        kind = Selection.HiddenRegion;
        id = this.hiddenHit.region.id;
      } else if (this.measureHit) {
        kind = 'measure';
        id = this.measureHit.measure.id;
      } else if (this.fixtureHit) {
        kind = 'fixture';
        id = this.fixtureHit.fixture.id;
      } else if (this.wallHit) {
        const h = this.wallHit,
          cut =
            !h.opening &&
            plan.cutouts.find((c) => c.wallId === h.wall.id && insideOutline({ u: h.along, v: h.height }, c.points));
        kind = h.opening ? 'door' : cut ? 'cutout' : 'wall';
        id = h.opening?.id || (cut ? cut.id : h.wall.id);
      }
    }
    if (drag && id && (kind === 'wall' || kind === 'door' || kind === 'fixture')) {
      if (this.clearancePlan !== plan) {
        this.clearancePlan = plan;
        this.clearance = dragClearanceWarning(plan, kind, id);
      }
      if (this.clearance) {
        color = SELECTION_COLOR.delete;
        statusBus.context.activeDragText = this.clearance;
      }
      feedback.edge('error', this.clearance || null);
    } else {
      this.clearancePlan = undefined;
      this.clearance = '';
      feedback.edge('error', null);
    }
    feedback.edge('hover', !drag && id ? id : null);
    this.hoverVisual.show(plan, t, kind, id, color);
    const selected = app.getValue(AppState, 'selectedId') ?? '';
    const selectedKind = app.getValue(AppState, 'selectedKind') ?? '';
    const { session } = appContext(),
      review = session.review;
    const reviewing = review.isEditingPreview(session.store.plan);
    const changed =
      reviewing &&
      ((selectedKind === Selection.Wall && review.changedWalls.has(selected)) ||
        (selectedKind === Selection.Cutout && review.changedCutouts.has(selected)));
    this.selectedVisual.show(
      plan,
      t,
      selectedKind,
      tool === Tool.Select && selected !== id && !changed ? selected : '',
      SELECTION_COLOR.selected,
    );
  }

  private setHighlight(key: string, prisms: WallPrism[] | null, color = COLOR.select): void {
    this.hoverKey = key;
    if (!prisms || !prisms.length) {
      this.highlight.visible = false;
      return;
    }
    setPositions(this.highlight, prismPositions(prisms, appContext().transform));
    this.highlightMat.color.setHex(color);
    this.highlight.visible = true;
  }

  private dragStatus(app: Entity, message: string): void {
    statusBus.context.activeDragText = message;
    app.setValue(AppState, 'message', message);
  }
  private soundAtDistance(distance: number): Vector3 {
    const { origin, dir } = this.ray;
    return this.feedbackPosition.set(
      origin.x + dir.x * distance,
      origin.y + dir.y * distance,
      origin.z + dir.z * distance,
    );
  }
  private soundAtPlan(point: Vec2, height: number): Vector3 {
    const t = appContext().transform;
    const c = Math.cos(t.theta),
      s = Math.sin(t.theta);
    return this.feedbackPosition.set(
      t.tx + (point.x * c - point.y * s) * INCH_M,
      height * INCH_M,
      t.tz + (point.x * s + point.y * c) * INCH_M,
    );
  }
  private say(app: Entity, message: string, position?: Vector3): void {
    if (/deleted\./i.test(message)) feedback.emit('delete', 'right', position);
    else if (/added\./i.test(message)) feedback.emit('commit', 'right', position);
    else if (/does not fit|No room/i.test(message)) {
      feedback.emit('error');
      statusBus.error(message, performance.now());
    }
    app.setValue(AppState, 'message', message);
  }
}
