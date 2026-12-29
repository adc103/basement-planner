import { ROOM_COLOR } from '../ui/room-colors.js';
import { FloorPreview } from '../ui/floor-preview.js';
import { crossedHeading, turnDelta } from '../core/edit-ruler.js';
import { EditRulerView, FurnitureGuideView } from '../ui/furniture-guides.js';
import { WallMount } from '../core/wall-mount.js';
import { FloorFit, FloorPlacement } from '../core/placement.js';
import { reducedMotion } from '../ui/motion-preference.js';
import { hoverScale, revealScale } from '../core/edit-motion.js';
import { Placing } from '../app/active-tool.js';
import { say } from '../app/say.js';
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
  TorusGeometry,
  MeshBasicMaterial,
  Quaternion,
  Vector3,
  type Entity,
} from '@iwsdk/core';
import { appContext } from '../app/context.js';
import { AppState, Selection, Tool } from '../app-state-component.js';
import { matchNearby } from '../core/finishes.js';
import { OpenPanels } from '../ui/toast-place.js';
import { planToWorld, worldToPlan, type PlanTransform } from '../core/alignment.js';
import { HiddenRegionSchema, newId, type Fixture, type HiddenRegion, type Measure, type Plan } from '../core/plan.js';
import {
  angleAround,
  doorClearances,
  handlesFor,
  rotatedYaw,
  volumeBounds,
  volumeHandlePoint,
  volumeRotatePoint,
  resizeVolume,
  resizeReadout,
  type RotateHandle,
  type VolumeHandle,
  type VolumeBounds,
  handleHint,
  HANDLE_R_M,
  handleScale,
  pickHandle,
  type Handle,
} from '../core/handles.js';
import { sub, type Vec2 } from '../core/geom2d.js';
import {
  BoxWallContact,
  detentYaw,
  snapBoxToWall,
  nearestWallGap,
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
import { footprintPoly, wallPrisms, type WallPrism } from '../core/wallGeometry.js';
import { setPositions, reservePositions } from '../ui/dynamic-geometry.js';
import { DOOR_HEIGHT, windowSize } from '../core/openings.js';

/** The tools that put a hole in a wall. */
const isOpening = (tool: string): boolean => tool === Tool.Doors || tool === Tool.Windows;

const COLOR = { select: ROOM_COLOR.pick, delete: ROOM_COLOR.remove, door: ROOM_COLOR.aligned, blocked: ROOM_COLOR.remove };
/** Snap reach grows with how far away you hold the thing: about 1.5 in per meter, at least 2 in. */
const snapTolerance = (reachM: number) => Math.max(2, (reachM / INCH_M) * 0.04);
const HANDLE_COLOR = ROOM_COLOR.pick;
const HANDLE_HOVER = ROOM_COLOR.held;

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
  startYaw: number;
  floorBox: boolean;
  flush: BoxWallSnap | null;
  fit?: FloorFit;
  mount?: WallMount;
  contact?: BoxWallContact;
  turningOnWall?: boolean;
  walls?: ReturnType<typeof wallFaces>;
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
  contact?: BoxWallContact;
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

type SelectionKind = (typeof Selection)[keyof typeof Selection];
type DragOf<K extends Drag['kind']> = Extract<Drag, { kind: K }>;

/**
 * What each kind of drag is, apart from how it moves (continueDrag): what
 * it acts on (highlighted while held, selected on release), the status
 * while held, and the first word on release.
 */
const DRAG_KINDS: {
  [K in Drag['kind']]: {
    target(d: DragOf<K>, plan: Plan): [SelectionKind, string];
    doing(d: DragOf<K>): string;
    done: string;
  };
} = {
  node: {
    target: (d, plan) => [Selection.Wall, plan.walls.find((w) => w.a === d.nodeId || w.b === d.nodeId)?.id ?? ''],
    doing: () => 'Moving corner',
    done: 'Moved.',
  },
  wall: { target: (d) => [Selection.Wall, d.wallId], doing: () => 'Sliding wall', done: 'Moved.' },
  door: { target: (d) => [Selection.Door, d.openingId], doing: () => 'Sliding door', done: 'Moved.' },
  aperture: {
    target: (d) => [d.cutout ? Selection.Cutout : Selection.Door, d.id],
    doing: (d) => (d.cutout ? 'Moving cut-out' : 'Sliding door'),
    done: 'Moved.',
  },
  fixture: {
    target: (d) => [d.region ? Selection.HiddenRegion : Selection.Fixture, d.id],
    doing: (d) => (d.region ? 'Moving hidden area' : 'Moving fixture'),
    done: 'Moved.',
  },
  pin: { target: (d) => [Selection.Fixture, d.markerId], doing: () => 'Moving pin', done: 'Moved.' },
  'volume-resize': {
    target: (d) => [d.handle.region ? Selection.HiddenRegion : Selection.Fixture, d.handle.id],
    doing: () => 'Resizing volume',
    done: 'Resized.',
  },
  'volume-rotate': {
    target: (d) => [d.handle.region ? Selection.HiddenRegion : Selection.Fixture, d.handle.id],
    doing: () => 'Turning',
    done: 'Turned.',
  },
};

/** What a handle edits: highlighted while the ray is on it. */
function handleTarget(h: Handle, plan: Plan): [SelectionKind, string] {
  switch (h.kind) {
    case 'object-move':
      return [h.target === 'region' ? Selection.HiddenRegion : Selection.Fixture, h.id];
    case 'volume-resize':
    case 'volume-rotate':
      return [h.region ? Selection.HiddenRegion : Selection.Fixture, h.id];
    case 'cutout-vertex':
      return [Selection.Cutout, h.id];
    case 'aperture':
      return [h.cutout ? Selection.Cutout : Selection.Door, h.id];
    case 'door':
      return [Selection.Door, h.openingId];
    case 'wall':
      return [Selection.Wall, h.wallId];
    default:
      return [Selection.Wall, plan.walls.find((w) => w.a === h.nodeId || w.b === h.nodeId)?.id ?? ''];
  }
}

// One cast, here: DRAG_KINDS[d.kind] always matches d, which TypeScript cannot see across the union.
const dragInfo = (d: Drag) =>
  DRAG_KINDS[d.kind] as unknown as {
    target(d: Drag, plan: Plan): [SelectionKind, string];
    doing(d: Drag): string;
    done: string;
  };

/**
 * What a pinch with Select or Delete acts on: the one nearest thing under
 * the ray, typed. Pins come first because they draw on top of what is
 * behind them; a measurement wins over a fixture it lies on; walls carry
 * the door or cut-out the ray meets on them. kind '' is nothing.
 */
export interface Aim {
  kind: '' | 'pin' | 'hidden-region' | 'measure' | 'fixture' | 'cutout' | 'door' | 'wall';
  id: string;
  distance: number;
  /** The measurement aimed at, so the pointer can land on its line. */
  measure: Measure | null;
  locked: boolean;
}

const NO_AIM: Readonly<Aim> = { kind: '', id: '', distance: 0, measure: null, locked: false };

/** The selection an aim makes. */
const AIM_SELECTS: Record<Exclude<Aim['kind'], ''>, (typeof Selection)[keyof typeof Selection]> = {
  pin: Selection.Fixture,
  fixture: Selection.Fixture,
  'hidden-region': Selection.HiddenRegion,
  measure: Selection.Measure,
  cutout: Selection.Cutout,
  door: Selection.Door,
  wall: Selection.Wall,
};

const DELETED_NAMES: Record<Exclude<Aim['kind'], ''>, string> = {
  pin: 'Pin',
  fixture: 'Fixture',
  'hidden-region': 'Hidden area',
  measure: 'Measurement',
  cutout: 'Cut-out',
  door: 'Door',
  wall: 'Wall',
};

interface ArmedPick {
  wall: WallPick | null;
  aim: Aim;
  startedAt: number;
  placement?: FloorPlacement;
  mount?: WallMount;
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
  /** Rewritten in place every frame (see aimAt); copied when a pinch starts. */
  private readonly aim: Aim = { ...NO_AIM };
  private readonly hiddenHitBuffer: HiddenRegionHit = { region: undefined as unknown as HiddenRegion, distance: 0 };
  private readonly preview = new FloorPreview();
  private readonly ruler = new EditRulerView();
  private readonly furnitureGuide = new FurnitureGuideView();
  private realisticHinted = false;
  private placement?: FloorPlacement;
  private mount?: WallMount;
  private readonly mountEye = { x: 0, y: 0 };
  private readonly floorWorld = { x: 0, z: 0 };
  private readonly floorPlan = { x: 0, y: 0 };
  private readonly hoverVisual = new SelectionVisuals('FixtureHoverOutline');
  private readonly selectedVisual = new SelectionVisuals('FixtureSelectionOutline');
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
  private revealAge = 1;
  private handleOwner = '';
  private handlesAnimating = false;
  private handlesKey = '';
  private handlesPlan?: Plan;
  private handleGroup!: Group;
  private openPanels?: OpenPanels;
  private handleGeo!: SphereGeometry;
  private turnGeo!: TorusGeometry;
  private moveMat!: MeshBasicMaterial;
  private handleMeshes: Mesh[] = [];
  private handleMat!: MeshBasicMaterial;
  private handleHoverMat!: MeshBasicMaterial;
  private hoverHandle: Handle | null = null;
  private hintAge = 0;
  private hintsResumeAt = 0;
  private hintShown = false;
  private hud!: DimensionHUD;
  private labelPos = new Vector3();
  private labelCount = 0;
  private right = new Vector3();
  private drag: Drag | null = null;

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
    this.ruler.init();
    this.cleanupFuncs.push(() => this.ruler.dispose());
    this.furnitureGuide.init();
    this.cleanupFuncs.push(() => this.furnitureGuide.dispose());
    this.world.createTransformEntity(this.preview.mesh);
    this.world.createTransformEntity(this.preview.guide);
    this.cleanupFuncs.push(() => this.preview.dispose());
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
    this.turnGeo = new TorusGeometry(HANDLE_R_M * .8, HANDLE_R_M * .21, 8, 28);
    this.turnGeo.rotateX(-Math.PI / 2);
    // Freehand cutouts support up to 256 vertices plus the move handle.
    this.handleMat = new MeshBasicMaterial({
      color: HANDLE_COLOR,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      opacity: 1,
    });
    this.moveMat = this.handleMat.clone();
    this.moveMat.color.setHex(SELECTION_COLOR.snapped);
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
      registerSpatialTool(this.world, ['select', 'delete', 'doors', Placing.rect, Placing.box, Tool.HideArea], {
        id: 'edit',
        onUpdate: (ctx, dt) => this.onUpdate(ctx, dt),
        onExit: () => this.onExit(),
      }),
    );
    this.cleanupFuncs.push(() => {
      this.turnGeo.dispose();
      this.moveMat.dispose();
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
    this.hintAge = 0;
    this.hintShown = false;
    this.preview.hide(this.hud);
    this.placement = undefined;
    this.mount = undefined;
    this.ruler.show(false);
    this.furnitureGuide.show();
    this.cancelDrag();
    feedback.edge('hover', null);
    feedback.edge('snap', null);
    feedback.edge('flush', null);
    feedback.edge('detent', null);
    this.armed = null;
    this.wallHit = null;
    Object.assign(this.aim, NO_AIM);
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
      this.setHover(tool === Tool.Select && interaction.roomPointerActive ? pickHandle(this.ray, this.handles, this.handleMeshes) : null);
      this.hoverApp = app;
      if ((tool === Tool.Select || tool === Tool.Delete) && interaction.roomPointerActive && !this.hoverHandle)
        this.aimAt(app, tool, plan);
      else Object.assign(this.aim, NO_AIM);
      interaction.hoveredHiddenRegion = this.aim.kind === 'hidden-region' ? this.aim.id : '';
      if (tool === Tool.Select && interaction.roomPointerActive) this.nudge(app);
    }

    // Freeze the displayed pose on press. Release jitter must not move a
    // snapped object, and a menu press must never turn into a placement.
    if (tool === Placing.box && interaction.roomPointerActive && !interaction.selectBlocked) {
      const preset = objectPreset(app.getValue(AppState, 'objectPreset'));
      if (!this.armed && preset?.shape === 'box') {
        const floor = this.floorPoint(this.floorPlan);
        if (floor) {
          if (this.placement?.plan !== plan || this.placement.preset !== preset)
            this.placement = new FloorPlacement(plan, preset, !!app.getValue(AppState, 'showHiddenRegions'));
          const stick = this.input.gamepads?.right;
          const turn = stick?.getAxesEnteringLeft('xr-standard-thumbstick') ? -1
            : stick?.getAxesEnteringRight('xr-standard-thumbstick') ? 1 : 0;
          this.placement.aim(floor, turn);
          if (turn) feedback.emit('detent');
          this.preview.show(this.placement, transform, this.hud, delta);
        } else this.preview.hide(this.hud);
      } else if (!this.armed?.placement || this.armed.placement.plan !== plan ||
                 this.armed.placement.preset !== preset) this.clearPlacement();
    } else if (this.placement) {
      // Mid-press the pose is held even if the hand is lost for a moment: letting go places it.
      if (tool !== Placing.box) this.clearPlacement();
      else if (!this.armed) this.preview.hide(this.hud);
    }

    if (tool === Placing.rect && !this.armed) {
      const hit = this.wallHit;
      const preset = objectPreset(app.getValue(AppState, 'objectPreset'));
      if (hit && preset?.shape === 'rect' && !interaction.selectBlocked) {
        worldToPlan(transform, this.ray.origin, this.mountEye);
        const side = this.mount?.plan === plan && this.mount.wall.id === hit.wall.id
          ? this.mount.sideAt(this.mountEye)
          : locateOnWall(plan, hit.wall, this.mountEye).across < 0 ? -1 : 1;
        if (!this.mount || this.mount.plan !== plan || this.mount.wall.id !== hit.wall.id ||
            this.mount.side !== side || this.mount.preset !== preset.id) {
          const size = objectPresetDimensions(plan.settings, preset);
          this.mount = size.width <= hit.length && size.height <= hit.wall.height
            ? new WallMount(plan, hit.wall, side, size.width, size.height, size.depth, preset.id, '',
              !!app.getValue(AppState, 'showHiddenRegions')) : undefined;
        }
        const m = this.mount;
        if (m) {
          m.aim(hit.along, preset.elevation === 'aim' ? hit.height - m.height / 2 : preset.elevation, preset.elevation !== 'aim');
          const hint = m.warning || m.guides.label;
          if (hint) {
            const x = (m.x + m.dx * m.offset) * INCH_M, z = (m.y + m.dy * m.offset) * INCH_M;
            const c = Math.cos(transform.theta), s = Math.sin(transform.theta);
            this.hud.show(0, hint, this.labelPos.set(transform.tx + c*x - s*z, (m.bottom + m.height + 4)*INCH_M, transform.tz + s*x + c*z));
          } else this.hud.hide(0);
        } else this.hud.hide(0);
      } else {
        this.mount = undefined;
        this.hud.hide(0);
      }
    } else if (tool !== Placing.rect) this.mount = undefined;

    const sel = this.input.xr.getSelectState('right');
    const pressed = interaction.pressOnPanel;
    // Use the existing dimension slot until the press. Live sizing owns it from then on.
    const handle = this.hoverHandle;
    if (tool === Tool.Select && handle && performance.now() >= this.hintsResumeAt && !this.drag && !sel.active && !sel.end && !pressed &&
        interaction.roomPointerActive && !interaction.gripHand) {
      this.hintAge += delta;
      if (this.hintAge >= .55 && !this.hintShown) {
        const pos = this.handleMeshes[this.handles.indexOf(handle)].position;
        this.labelPos.copy(pos);
        this.labelPos.y += .115;
        this.hud.show(0, handleHint(handle), this.labelPos, .045);
        this.hintShown = true;
      }
    } else if (this.hintShown || this.hintAge > 0) {
      if (this.hintShown) this.hud.hide(0);
      this.hintAge = 0;
      this.hintShown = false;
    }
    const pad = this.input.xr.gamepads.right;
    if (
      tool === Tool.Select &&
      !this.drag &&
      !interaction.gripHand &&
      interaction.roomPointerActive &&
      pad?.getButtonDown(InputComponent.Squeeze)
    ) {
      if (this.hoverHandle) this.beginDrag(this.hoverHandle);
      else this.grabFurniture(this.aim);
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
      this.dragSnapped = false;
      this.armed = null;
      if (!pressed && interaction.roomPointerActive) {
        // A handle is an explicit target. Measure travel from the press, even
        // on slow frames. The drag's movement threshold still filters jitter.
        if (tool === Tool.Select && this.hoverHandle) this.beginDrag(this.hoverHandle);
        else this.armed = {
          startedAt: performance.now(),
          mount: this.mount,
          placement: this.preview.mesh.visible ? this.placement : undefined,
          wall: this.wallHit,
          aim: { ...this.aim },
        };
      }
    }
    if (pressed) this.armed = null;
    // Furniture bodies also select on tap, so only they need a hold delay.
    if (this.armed && tool === Tool.Select && sel.active && interaction.roomPointerActive &&
        this.armed.aim.kind === 'fixture' && this.armed.aim.id === this.aim.id &&
        performance.now() - this.armed.startedAt >= 220 && this.grabFurniture(this.aim)) {
      this.armed = null;
      feedback.emit('hover');
    }
    interaction.objectDrag = this.drag !== null;
    if (this.drag !== this.trackedDrag) {
      this.trackedDrag = this.drag;
      if (this.drag) this.dragStartedAt = performance.now();
    }
    this.ruler.points.length = 0;
    if (this.drag && (sel.active || gripHeld) && interaction.roomPointerActive) {
      if (!statusBus.context.activeDragText) statusBus.context.activeDragText = dragInfo(this.drag).doing(this.drag);
      this.dragStick(this.drag);
      this.continueDrag(app);
      this.dragLabels();
      this.showPointer();
    }
    if (!this.gripDragging && sel.end) {
      if (this.drag) this.rewindForRelease(app);
      if (this.drag) this.endDrag(app);
      else if (this.armed) this.click(app, tool, this.armed);
      this.armed = null;
    }

    const guides = this.preview.mesh.visible ? this.placement?.fit.guides
      : this.drag?.kind === 'fixture' ? this.drag.fit?.guides : undefined;
    const mount = this.drag?.kind === 'fixture' && this.drag.moved ? this.drag.mount : this.mount;
    this.furnitureGuide.show(interaction.roomPointerActive ? guides : undefined,
      interaction.roomPointerActive ? mount : undefined);
    const moving = !!this.drag?.moved;
    this.ruler.show(moving && interaction.roomPointerActive);
    if (interaction.movingObject && !moving && this.handles.length) {
      this.revealAge = reducedMotion() ? 1 : 0;
      this.handlesAnimating = true;
    }
    interaction.movingObject = moving;
    this.refreshSelectionVisuals(app, tool, delta);
    if (this.handlesAnimating) this.animateHandles(delta);
    // The held pointer and live dimensions already mark the active grip.
    this.handleGroup.visible = interaction.roomPointerActive && !moving;
    // The dots draw over everything, which put them on top of a panel's buttons.
    if (this.handleGroup.visible && this.handleGroup.children.length) {
      this.openPanels ??= new OpenPanels(this.world);
      this.openPanels.read(this.player.head);
      for (const dot of this.handleGroup.children) dot.visible = !this.openPanels.hides(dot, 0.03);
    }
    if (!interaction.roomPointerActive) {
      this.setHighlight('', null);
      this.snapVis.hide();
      this.hud?.clearFrom(0);
    } else {
      if ((isOpening(tool) || tool === Placing.rect) && this.wallHit && !this.drag && layerShown(app,'realWalls'))
        ctx.contact?.aim(plan, this.wallHit, transform.theta);
      if (isOpening(tool)) this.drawHover(tool);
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
    if (this.preview.mesh.visible) {
      this.pHand.set(this.ray.origin.x, this.ray.origin.y, this.ray.origin.z);
      this.pHeld.copy(this.preview.mesh.position);
      this.pHeld.y = 0;
      this.pDir.set(this.ray.dir.x, this.ray.dir.y, this.ray.dir.z);
      this.snapVis.showHeld(this.pHand, this.pHeld, this.pDir);
      return;
    }
    if (!interaction.roomPointerActive) return this.snapVis.hideHeld();
    let reach = 0;
    if (this.hoverHandle) reach = this.reachTo(this.hoverHandle);
    else if (this.aim.kind) reach = this.aim.distance;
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
    if (!this.hoverHandle && this.aim.kind === 'pin') this.pHeld.copy(this.pinSurface);
    else if (!this.hoverHandle && this.aim.measure) {
      const m = this.aim.measure,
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
        : drag.kind === 'fixture' ||
            drag.kind === 'aperture' ||
            drag.kind === 'volume-resize' ||
            drag.kind === 'volume-rotate'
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
          if (!drag.rotated && drag.flush) drag.turningOnWall = true;
          drag.rotated = true;
          drag.yaw += rotation;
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

  private clearPlacement(): void {
    this.preview.hide(this.hud);
    this.placement = undefined;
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
    const distance = at.aim.kind ? at.aim.distance : (hit?.distance ?? Infinity);
    const sound = Number.isFinite(distance) ? this.soundAtDistance(distance) : undefined;
    if (tool === Tool.HideArea) {
      const floor = this.floorPoint(this.floorPlan);
      if (!floor) return say(app, 'Point at the floor.');
      const region = HiddenRegionSchema.safeParse({
        ...floor,
        id: newId('hide'),
        label: 'Hidden area',
        z: 0,
        width: 36,
        depth: 24,
        height: 24,
      });
      if (!region.success) return say(app, 'That location is outside the plan limits.');
      store.edit('Place hidden area', (draft) => {
        draft.hiddenRegions.push(region.data);
      });
      if (!store.plan.hiddenRegions.some((item) => item.id === region.data.id)) return;
      app.setValue(AppState, 'showHiddenRegions', true);
      saveShowPrefs(app);
      app.setValue(AppState, 'tool', Tool.Select);
      this.selectItem(app, Selection.HiddenRegion, region.data.id);
      return say(app, 'Drag the orbs so the box roughly covers it. The real object is still there.', 'done');
    }
    if (tool === Placing.rect || tool === Placing.box) {
      const shape = tool === Placing.rect ? 'rect' : 'box';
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
      let id: string | undefined, matched = false;
      const put = (draft: Parameters<typeof placeFixture>[0], input: Parameters<typeof placeFixture>[1]) => {
        const placed = placeFixture(draft, input);
        matched = matchNearby(draft as Plan, placed);
        return placed;
      };
      if (preset.shape === 'rect') {
        if (!hit) return say(app, 'Point at a wall.');
        if (dims.width > hit.length || dims.height > hit.wall.height)
          return say(app, `${preset.label} does not fit on that wall.`, 'error');
        const shown = at.mount;
        if (!shown || shown.plan !== plan || shown.wall.id !== hit.wall.id || shown.preset !== preset.id)
          return say(app, 'Point at the wall and pinch again.');
        const { offset, side, bottom: z } = shown;
        this.mount = undefined;
        this.hud.hide(0);
        id = store.edit(`Place ${preset.label}`, (draft) =>
          put(draft, {
            ...common,
            shape: 'rect',
            x: 0,
            y: 0,
            z,
            attachment: { kind: 'wall', wallId: hit.wall.id, offset, side },
          }),
        );
      } else {
        const shown = at.placement;
        if (!shown || shown !== this.placement || shown.plan !== plan || shown.preset !== preset)
          return say(app, 'Point at the floor and pinch again.');
        this.clearPlacement();
        id = store.edit(`Place ${preset.label}`, (draft) =>
          put(draft, {
            ...common,
            ...shown.pose,
            shape: 'box',
            z: 0,
            attachment: { kind: 'floor' },
          }),
        );
      }
      if (id) {
        app.setValue(AppState, 'tool', Tool.Select);
        this.selectItem(app, Selection.Fixture, id);
        // Let placement feedback finish before a new grip under the ray can prompt.
        this.hintsResumeAt = performance.now() + 1000;
        // Once a session: the simple shape is a start, not the end.
        const hint = !this.realisticHinted && preset.group !== 'yours' && preset.group !== 'structure';
        this.realisticHinted ||= hint;
        say(app, `${preset.label} added${matched ? ', finished to match' : ''}.${hint ? ' Want it lifelike? Tap Make it realistic.' : ''}`, 'done', sound ?? this.soundAtDistance(-this.ray.origin.y / this.ray.dir.y));
      }
      return;
    }
    if (tool === Tool.Select || tool === Tool.Delete) {
      const aim = at.aim;
      if (aim.kind && tool === Tool.Select) return this.selectItem(app, AIM_SELECTS[aim.kind], aim.id);
      if (aim.kind) return this.deleteAimed(app, aim);
      if (tool === Tool.Delete) return say(app, 'Point at a wall, door, cut-out or soffit to delete it.');
      // Nothing aimed at: the room the floor under the ray is in.
      const floor = this.floorPoint();
      if (floor) {
        const faces = findRoomFaces(plan);
        const face = faceAt(faces, floor);
        const named = face && resolveRooms(plan, faces).find((room) => room.face?.key === face.key);
        if (named) return this.selectItem(app, Selection.Room, named.room.id);
        if (face) say(app, 'To name this room, choose Add > Room.');
      }
      return this.selectItem(app, Selection.None, '');
    }
    if (tool === Tool.Windows) {
      if (!hit) return say(app, 'Point at a wall to add a window.');
      const { width, height, sill } = windowSize(app.getValue(AppState, 'windowSize'));
      const id = store.edit('Add window', (d) => addOpening(d, { wallId: hit.wall.id, type: 'window', offset: hit.along, width, height, sill }));
      if (!id) return say(app, 'No room for it there.', 'error', sound);
      this.openNew(app, id);
      return say(app, `${width} x ${height} in window added.`, 'done', sound);
    }
    if (tool === Tool.Doors) {
      if (!hit) return say(app, 'Point at a wall to add a door.');
      const width = app.getValue(AppState, 'doorWidth') ?? 32;
      const isDoor = app.getValue(AppState, 'doorIsDoor') ?? true;
      const wallId = hit.wall.id;
      const offset = hit.along;
      const id = store.edit(isDoor ? 'Add door' : 'Add opening', (d) =>
        addOpening(d, { wallId, type: isDoor ? 'door' : 'opening', offset, width, height: DOOR_HEIGHT }),
      );
      if (!id) return say(app, 'No room for it there.', 'error', sound);
      this.openNew(app, id);
      return say(app, `${formatLength(width)} ${isDoor ? 'door added. Pick its style and finish.' : 'opening added.'}`, 'done', sound);
    }
  }

  /**
   * The one picker for Select and Delete: writes the nearest thing under the
   * ray into this.aim. Pins first (they draw on top); then the nearest of a
   * fixture or measurement in front of the wall the ray meets; a hidden area
   * (Select only, when shown) in front of those, unless planned furniture or a
   * measurement shows through it; then that wall, or the door
   * or cut-out on it.
   */
  private aimAt(app: Entity, tool: string, plan: Plan): void {
    const { transform } = appContext();
    const aim = Object.assign(this.aim, NO_AIM);
    const wall = this.wallHit;
    const pin = this.pinUnderRay();
    if (pin) {
      const f = plan.fixtures.find((x) => x.id === pin.id);
      return void Object.assign(aim, { kind: 'pin', id: pin.id, distance: pin.reach, locked: !!f?.locked });
    }
    const fixture = pickFixture(plan, transform, this.ray, (wall?.distance ?? 15) + 0.04, this.acceptsHoverFixture);
    if (fixture)
      Object.assign(aim, {
        kind: 'fixture',
        id: fixture.fixture.id,
        distance: fixture.distance,
        locked: fixture.fixture.locked,
      });
    const measure = layerShown(app, 'measures')
      ? pickMeasure(plan, transform, this.ray, fixture?.distance ?? (wall?.distance ?? 15) + 0.04)
      : null;
    if (measure)
      Object.assign(aim, {
        kind: 'measure',
        id: measure.measure.id,
        distance: measure.distance,
        measure: measure.measure,
        locked: false,
      });
    // Planned furniture shows through a hidden area, often standing right where the old piece was: it wins.
    const seenThrough = aim.kind === 'measure' || (aim.kind === 'fixture' && fixture?.fixture.kind === 'new');
    if (tool === Tool.Select && !seenThrough && app.getValue(AppState, 'showHiddenRegions')) {
      const limit = Math.min(aim.kind ? aim.distance : 15, wall?.distance ?? 15) + 0.04;
      const hidden = pickHiddenRegion(plan, transform, this.ray, limit, this.hiddenHitBuffer);
      if (hidden)
        return void Object.assign(aim, {
          kind: 'hidden-region',
          id: hidden.region.id,
          distance: hidden.distance,
          measure: null,
          locked: hidden.region.locked,
        });
    }
    if (aim.kind || !wall) return;
    const cut = wall.opening
      ? undefined
      : plan.cutouts.find(
          (c) => c.wallId === wall.wall.id && insideOutline({ u: wall.along, v: wall.height }, c.points),
        );
    Object.assign(aim, {
      kind: wall.opening ? 'door' : cut ? 'cutout' : 'wall',
      id: wall.opening?.id ?? cut?.id ?? wall.wall.id,
      distance: wall.distance,
      locked: wall.wall.locked || !!wall.opening?.locked || !!cut?.locked,
    });
  }

  /** Delete tool: removes what was aimed at, unless it (or the wall it is on) is locked. */
  private deleteAimed(app: Entity, aim: Aim): void {
    const fixture = aim.kind === 'pin' || aim.kind === 'fixture';
    if (aim.locked)
      return say(
        app,
        fixture ? 'Unlock this fixture in the Inspector first.' : 'Unlock the wall or opening before deleting it.',
      );
    const name = DELETED_NAMES[aim.kind as Exclude<Aim['kind'], ''>];
    const store = editTarget(),
      before = store.plan,
      id = aim.id;
    store.edit(`Delete ${name.toLowerCase()}`, (d) => {
      if (fixture) deleteFixture(d, id);
      else if (aim.kind === 'measure') deleteMeasure(d, id);
      else if (aim.kind === 'cutout') deleteCutout(d, id);
      else if (aim.kind === 'door') deleteOpening(d, id);
      else if (aim.kind === 'wall') deleteWall(d, id);
    });
    if (store.plan === before) return;
    this.clearSelection(app, id);
    say(app, `${name} deleted.`, 'deleted', this.soundAtDistance(aim.distance));
  }

  /** A door or window just placed: open its panel, as placing an object does. */
  private openNew(app: Entity, id: string): void {
    app.setValue(AppState, 'tool', Tool.Select);
    this.selectItem(app, Selection.Door, id);
    this.hintsResumeAt = performance.now() + 1000;
  }

  private selectItem(app: Entity, kind: (typeof Selection)[keyof typeof Selection], id: string): void {
    app.setValue(AppState, 'selectedKind', kind);
    app.setValue(AppState, 'selectedId', id);
    if (kind === Selection.None) say(app, 'Nothing selected.');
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
    if (id !== this.handleOwner || !this.handles.length) this.revealAge = reducedMotion() ? 1 : 0;
    this.handleOwner = id;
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
    if (kind === Selection.Fixture) {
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
    this.setHover(null);
    this.handles = handles;
    const { transform } = appContext();
    while (this.handleGroup.children.length > handles.length) this.handleGroup.children.at(-1)!.removeFromParent();
    while (this.handleGroup.children.length < handles.length)
      this.handleGroup.add(this.handleMeshes[this.handleGroup.children.length]!);
    const cos = Math.cos(transform.theta) * INCH_M, sin = Math.sin(transform.theta) * INCH_M;
    const reveal = revealScale(this.revealAge);
    for (let i = 0; i < handles.length; i++) {
      const h = handles[i], m = this.handleMeshes[i];
      m.position.set(transform.tx + cos * h.x - sin * h.y, h.z * INCH_M, transform.tz + sin * h.x + cos * h.y);
      // The wall's slide handle is a flatter disc-like blob so it reads differently from corners;
      // the turn ring lies in the plane of rotation. Restore each pooled slot on reuse.
      m.name = 'Handle:' + h.kind + (h.kind === 'aperture' ? ':' + h.edge : '');
      m.geometry = h.kind === 'volume-rotate' ? this.turnGeo : this.handleGeo;
      m.material = this.restMaterial(h);
      if (reveal < 1 || !this.hoverHandle || this.hoverHandle.kind !== h.kind || this.drag)
        this.scaleHandle(m, h, handleScale(h) * reveal);
    }
    this.handlesAnimating = handles.length > 0;
  }

  private restMaterial(h: Handle): MeshBasicMaterial {
    return h.kind === 'object-move' || h.kind === 'volume-rotate' ? this.moveMat : this.handleMat;
  }

  private scaleHandle(m: Mesh, h: Handle, size: number): void {
    m.scale.set(size, (h.kind === 'wall' ? 0.6 : 1) * size, size);
  }

  private animateHandles(dt: number): void {
    const reduced = reducedMotion();
    this.revealAge = reduced ? 1 : this.revealAge + dt;
    const reveal = revealScale(this.revealAge);
    this.handlesAnimating = reveal < 1;
    for (let i = 0; i < this.handles.length; i++) {
      const h = this.handles[i], mesh = this.handleMeshes[i];
      const target = handleScale(h) * (h === this.hoverHandle ? 1.35 : 1);
      if (mesh.scale.x === target && reveal === 1) continue;
      const size = reduced ? target : reveal < 1 ? handleScale(h) * reveal : hoverScale(mesh.scale.x, target, dt);
      this.scaleHandle(mesh, h, size);
      if (size !== target) this.handlesAnimating = true;
    }
  }

  private setHover(h: Handle | null): void {
    if (h === this.hoverHandle) return;
    if (this.hintShown) this.hud.hide(0);
    this.hintShown = false;
    this.hintAge = 0;
    const old = this.hoverHandle ? this.handles.indexOf(this.hoverHandle) : -1;
    const next = h ? this.handles.indexOf(h) : -1;
    if (old >= 0) this.handleMeshes[old].material = this.restMaterial(this.handles[old]);
    if (next >= 0) this.handleMeshes[next].material = this.handleHoverMat;
    this.hoverHandle = h;
    this.handlesAnimating = true;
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
      say(app, `Wall nudged 1 in. ${this.wallSummary(id)}`);
    } else if (kind === Selection.Door) {
      const door = plan.openings.find((o) => o.id === id);
      const wall = door && plan.walls.find((w) => w.id === door.wallId);
      if (!door || !wall) return;
      const { a, b } = wallEnds(plan, wall);
      const along = (b.x - a.x) * rv.x + (b.y - a.y) * rv.y >= 0 ? step : -step;
      const ok = store.edit('Nudge door', (d) => moveOpening(d, id, door.offset + along));
      const c = doorClearances(store.plan, id);
      say(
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

  /** The router and handles have first refusal. Real objects stay handle-only. */
  private grabFurniture(aim: Aim): boolean {
    if (aim.kind !== 'fixture' || aim.locked) return false;
    const plan = editTarget().plan;
    const f = plan.fixtures.find(item => item.id === aim.id);
    if (f?.kind !== 'new' || f.shape !== 'box' || f.locked || f.category === 'soffit') return false;
    const bounds = volumeBounds(plan, f.id, false);
    return !!bounds && this.beginVolumeMove(f.id, false, bounds, aim.distance, true);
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
    const plan = editTarget().plan;
    const walls = floorBox ? wallFaces(plan, true) : undefined;
    const app = this.queries.app.entities.values().next().value;
    const fit = floorBox && bounds.z === 0 && app && layerShown(app, 'fixtures')
      ? new FloorFit(plan, bounds, id, !!app.getValue(AppState, 'showHiddenRegions')) : undefined;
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
      startYaw: bounds.yaw,
      rotated: false,
      floorBox,
      fit,
      walls,
      contact: walls ? new BoxWallContact(walls, bounds) : undefined,
      flush: null,
    };
    if (region) interaction.draggedHiddenRegion = id;
    editTarget().begin(region ? 'Move hidden area' : 'Move fixture');
    return true;
  }

  private beginDrag(h: Handle): void {
    if (h.kind === 'object-move') {
      const reach = this.reachTo(h);
      if (h.target === 'region') this.beginHiddenRegionDrag(h.id, reach);
      else if (h.target === 'pin') this.beginPinDrag(h.id, reach);
      else {
        const fixture = editTarget().plan.fixtures.find((f) => f.id === h.id);
        if (fixture) this.beginFixtureDrag({ fixture, distance: reach } as FixturePick);
      }
      return;
    }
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
        contact: h.region || store.plan.fixtures.find(f => f.id === h.id)?.category === 'soffit'
          ? undefined : new BoxWallContact(wallFaces(store.plan, true), start),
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
        const deg = Math.round(((((v.yaw * 180) / Math.PI) % 360) + 360) % 360) % 360;
        this.ruler.turn(v.x, v.y, v.z + v.height, v.depth, drag.start.yaw, v.yaw);
        const change = Math.round(turnDelta(drag.start.yaw, v.yaw) * 180 / Math.PI);
        this.showDimension(`${deg}° · ${change > 0 ? '+' : ''}${change}°`, volumeRotatePoint(v), v.z + v.height + 6);
      }
    } else if (drag.kind === 'volume-resize') {
      const v = volumeBounds(plan, drag.handle.id, drag.handle.region);
      if (v) {
        this.ruler.resize(v, drag.handle);
        this.showDimension(resizeReadout(v, drag.handle), v, v.z + v.height + 6);
      }
    } else if (drag.kind === 'fixture' || drag.kind === 'pin') {
      const f = plan.fixtures.find((x) => x.id === (drag.kind === 'pin' ? drag.markerId : drag.id));
      if (f?.shape === 'box' && drag.kind === 'fixture' && drag.walls) {
        const top = fixtureTop(plan, f);
        if (drag.rotated) this.ruler.turn(f.x, f.y, top, f.depth, drag.startYaw, f.yaw);
        else this.ruler.move(drag.grab.x, drag.grab.y, f.x, f.y, top);
        const gap = nearestWallGap(drag.walls, f);
        const heading = ((Math.round(f.yaw * 180 / Math.PI) % 360) + 360) % 360;
        const label = drag.fit?.guides.label || (drag.rotated ? heading + (drag.flush ? '° · On wall' : '°') : drag.flush ? 'On wall' : gap <= 72
          ? formatLength(gap) + ' to wall'
          : formatLength(Math.hypot(f.x - drag.grab.x, f.y - drag.grab.y)) + ' moved');
        this.showDimension(label, f, top + 6);
      } else if (f)
        this.showDimension(
          f.attachment.kind === 'wall'
            ? (drag.kind === 'fixture' && (drag.mount?.warning || drag.mount?.guides.label)) || `${formatLength(f.attachment.offset)} along | ${formatLength(f.z)} up`
            : `${formatLength(f.x)} / ${formatLength(f.y)}`,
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
    switch (drag.kind) {
      case 'node':
        return this.continueNodeDrag(app, drag);
      case 'wall':
        return this.continueWallDrag(app, drag);
      case 'door':
        return this.continueDoorDrag(app, drag);
      case 'aperture':
        return this.continueAperture(drag);
      case 'fixture':
        return this.continueFixtureDrag(app, drag);
      case 'pin':
        return this.continuePinDrag(app, drag);
      case 'volume-resize':
        return this.continueVolumeResize(app, drag);
      case 'volume-rotate':
        return this.continueVolumeRotate(app, drag);
    }
  }

  /** A corner: snaps to corners, walls and angles; dropped on another corner, joins it (see endDrag). */
  private continueNodeDrag(app: Entity, drag: Extract<Drag, { kind: 'node' }>): void {
    const store = editTarget();
    const plan = store.plan;
    const held = this.heldPoint(drag.reach);
    const raw = { x: held.x + drag.offset.x, y: held.y + drag.offset.y };
    const node = plan.nodes.find((n) => n.id === drag.nodeId);
    if (!node) return this.cancelDrag();
    // A nearby snap target must never turn a stationary press into an edit.
    const fine = drag.fine.x !== 0 || drag.fine.y !== 0;
    if (!drag.moved && !fine && Math.hypot(raw.x - drag.grab.x, raw.y - drag.grab.y) < dragStartIn(drag.reach)) return;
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
  }

  /** A whole wall: slides across itself, staying parallel. */
  private continueWallDrag(app: Entity, drag: Extract<Drag, { kind: 'wall' }>): void {
    const store = editTarget();
    const plan = store.plan;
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
  }

  /** A door by its body (from a door handle): slides along its wall. */
  private continueDoorDrag(app: Entity, drag: Extract<Drag, { kind: 'door' }>): void {
    const store = editTarget();
    const plan = store.plan;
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
    if (!drag.moved && Math.hypot(raw.x - drag.grab.x, raw.y - drag.grab.y, raw.z - drag.grabZ) < dragStartIn(drag.reach)) return;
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
    if (!drag.moved && Math.hypot(p.x - drag.grab.x, p.y - drag.grab.y, p.z - drag.grabZ) < dragStartIn(drag.reach))
      return;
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
    store.edit(h.region ? 'Turn hidden area' : 'Turn fixture', (d) => {
      if (h.region) {
        const r = d.hiddenRegions.find((r) => r.id === h.id);
        if (r && !r.locked) r.yaw = yaw;
      } else {
        const fit = drag.contact?.fit(drag.start, drag.start, current.width, current.depth, yaw);
        updateFixture(d, h.id, fit ? { x: fit.x, y: fit.y, yaw } : { yaw });
      }
    });
    if (store.plan !== plan) {
      drag.moved = true;
      if (crossedHeading(current.yaw, yaw)) feedback.emit('detent', 'right', this.held3);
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
    let mount: WallMount | undefined;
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
      mount = new WallMount(plan, wall, f.attachment.side, f.width, f.height, f.depth, '', f.id,
        !!this.queries.app.entities.values().next().value?.getValue(AppState, 'showHiddenRegions'));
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
      mount,
      grabZ: baseZ,
      offset: { x: center.x - held.x, y: center.y - held.y },
      bottom: f.z,
      pointerZ: f.z + f.height / 2,
      yaw: 0,
      startYaw: 0,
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
    // Keep the chosen heading when sliding an already touching piece.
    // A deliberate stick turn takes priority over automatic wall alignment.
    if (drag.turningOnWall && volume && drag.walls && drag.contact) {
      // A free drag can acquire a wall before the first stick input. Rebase
      // onto the visible pose to keep the full pull-away range on either side.
      drag.contact.capture(drag.walls, volume);
      drag.offset.x += volume.x - raw.x;
      drag.offset.y += volume.y - raw.y;
      drag.grab.x = raw.x = volume.x;
      drag.grab.y = raw.y = volume.y;
      drag.turningOnWall = false;
    }
    let flush = volume && drag.contact
      ? drag.contact.fit(raw, drag.grab, volume.width, volume.depth, rotation)
      : null;
    if (!flush && drag.floorBox && f?.shape === 'box' && !drag.rotated) {
      flush = snapBoxToWall(plan, raw, f, drag.flush);
      if (flush) drag.yaw = flush.yaw;
    }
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
    if (drag.fit && next.yaw !== undefined && !drag.rotated && (!snapped || snapped.kind === 'grid' || snapped.kind === 'free')) {
      let angle: number | undefined;
      if (flush && drag.walls) {
        for (let i = 0; i < drag.walls.length; i++) {
          const face = drag.walls[i];
          if (face.wallId === flush.wallId) {
            angle = Math.atan2(face.d.y, face.d.x);
            break;
          }
        }
      }
      if (flush && angle === undefined) drag.fit.guides.reset();
      else drag.fit.align(next as Vec2 & { yaw: number }, angle, false);
    } else drag.fit?.guides.reset();
    if (drag.mount) {
      const m = drag.mount;
      const along = (raw.x - m.x) * m.dx + (raw.y - m.y) * m.dy;
      m.aim(along, raw.z);
      next.x = m.x + m.dx * m.offset;
      next.y = m.y + m.dy * m.offset;
      next.z = m.bottom;
    }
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
    if (drag.rotated && volume && next.yaw !== undefined && crossedHeading(volume.yaw, next.yaw))
      feedback.emit('detent', 'right', this.held3);
    const moved = drag.region
      ? store.plan.hiddenRegions.find((r) => r.id === drag.id)
      : store.plan.fixtures.find((f) => f.id === drag.id);
    if (moved) drag.pointerZ = moved.z + moved.height / 2;
    this.dragStatus(app, flush ? 'On wall. Pull away to release.' : drag.region ? 'Moving hidden area.' : 'Moving fixture.');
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
    this.hintAge = 0;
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
    // What was held stays selected, also after a press that did not move. A
    // corner leaves the selection as it is: it belongs to two walls.
    const [kind, id] = dragInfo(drag).target(drag, store.plan);
    if (drag.kind !== 'node' && id && (kind !== Selection.Fixture || store.plan.fixtures.some((f) => f.id === id)))
      this.selectItem(app, kind, id);
    if (drag.moved) {
      this.hintsResumeAt = performance.now() + 1000;
      const summary =
        drag.kind === 'pin'
          ? drag.on?.kind === 'wall'
            ? ' On the wall.'
            : drag.on
              ? ' On the floor.'
              : ''
          : drag.kind === 'wall'
            ? ` ${this.wallSummary(drag.wallId)}`
            : '';
      say(app, `${dragInfo(drag).done}${summary} Undo puts it back.`, 'done', this.held3);
    }
  }

  private cancelDrag(): void {
    this.gripDragging = false;
    interaction.movingObject = false;
    interaction.objectDrag = false;
    if (!this.drag) return;
    editTarget().end();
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
    if (this.drag?.kind === 'fixture') return this.setHighlight('', null);
    if (isOpening(tool) && hit && !this.drag) {
      const window = tool === Tool.Windows ? windowSize(app?.getValue(AppState, 'windowSize')) : undefined;
      const width = window?.width ?? app?.getValue(AppState, 'doorWidth') ?? 32;
      const sill = window?.sill ?? 0, height = window?.height ?? DOOR_HEIGHT;
      const offset = clampOpeningOffset(hit.length, width, hit.along);
      const blocked = offset === null || openingOverlaps(plan, hit.wall.id, offset, width);
      const key = `${tool}:${height}:${hit.wall.id}:${Math.round(offset ?? hit.along)}:${width}:${blocked}`;
      if (key !== this.hoverKey) {
        const prism = offset === null ? null : this.openingPrism(hit.wall.id, offset, width, height, sill);
        this.setHighlight(key, prism ? [prism] : null, blocked ? COLOR.blocked : COLOR.door);
      }
      return;
    }
    this.setHighlight('', null);
  }

  private openingPrism(wallId: string, offset: number, width: number, height: number, sill = 0): WallPrism | null {
    const plan = editTarget().plan;
    const fp = wallFootprints(plan).get(wallId);
    if (!fp) return null;
    const pad = 0.5; // a hair thicker than the wall so it shows on both faces
    const poly = footprintPoly(fp, offset - width / 2, offset + width / 2).map((p, i, arr) => {
      const c = arr.reduce((s, q) => ({ x: s.x + q.x / arr.length, y: s.y + q.y / arr.length }), { x: 0, y: 0 });
      const dx = p.x - c.x;
      const dy = p.y - c.y;
      const l = Math.hypot(dx, dy) || 1;
      return { x: p.x + (dx / l) * pad, y: p.y + (dy / l) * pad };
    });
    return { wallId, poly, z0: sill, z1: sill + height };
  }

  private clearancePlan?: Plan;
  private clearance = '';
  private refreshSelectionVisuals(app: Entity, tool: string, dt: number): void {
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
        [kind, id] = dragInfo(drag).target(drag, plan);
      } else if (this.hoverHandle) {
        [kind, id] = handleTarget(this.hoverHandle, plan);
      } else if (this.aim.kind) {
        kind = AIM_SELECTS[this.aim.kind];
        id = this.aim.id;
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
    const selected = app.getValue(AppState, 'selectedId') ?? '';
    const selectedKind = app.getValue(AppState, 'selectedKind') ?? '';
    // Moving from the inspector back onto its object or a handle shouldn't
    // dim the selection. Drag, snap and warning colours still win immediately.
    if (color === SELECTION_COLOR.hover && id && id === selected && kind === selectedKind)
      color = SELECTION_COLOR.selected;
    this.hoverVisual.show(plan, t, kind, id, color);
    this.hoverVisual.updateHover(dt, color === SELECTION_COLOR.hover && !reducedMotion());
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
      tool === Tool.Select && !interaction.movingObject && selected !== id && !changed ? selected : '',
      SELECTION_COLOR.selected,
    );
  }

  private setHighlight(key: string, prisms: WallPrism[] | null, color: number = COLOR.select): void {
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
    say(app, message);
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
}
