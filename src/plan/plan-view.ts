import { ROOM_COLOR } from '../ui/room-colors.js';
import { MotionBudget } from '../core/contact-motion.js';
import { WallSight } from './wall-sight.js';
import { ArchitectureMotion } from './architecture-motion.js';
import { ProceduralMaterialCache, applyPhysicalUV, physicalUV } from './procedural-materials.js';
import { RENDER_ORDER, resolveDisplayStyle, displayedWallHeight } from './surface-style.js';
import { floorTexture, FLOOR_TEXTURE_FINISHES } from './floor-texture.js';
import { editTarget } from '../app/edit-target.js';
import { floorRegions } from '../core/flooring.js';

import { FixtureModels } from './fixture-models.js';
import { ceilingFor } from '../core/ceiling.js';
import { fixtureBoxes, fixtureFootprint, fixtureTop } from '../core/fixtures.js';
import {
  DepthOccludable,
  OcclusionShadersMode,
  BufferAttribute,
  BufferGeometry,
  Color,
  ShapeUtils,
  Vector2,
  Vector3,
  createSystem,
  DoubleSide,
  FrontSide,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshStandardMaterial,
  MeshBasicMaterial,
  VisibilityState,
  type Entity,
} from '@iwsdk/core';
import { CUTOUT_DEFAULT_COLOR, createEmptyPlan, FINISHES, type Finish, type Plan } from '../core/plan.js';
import { planToWorld, worldToPlan, type PlanTransform } from '../core/alignment.js';
import { PLAN_SPACE, planSpace, planSpaceEntity, roomState } from '../app/plan-space.js';
import { wallEnds } from '../core/ops.js';
import { FINISH_COLORS } from '../core/plan2d.js';
import { resolveRooms } from '../core/rooms.js';
import { INCH_M } from '../core/units.js';
import { demoPlan, fixtureWallsPlan } from '../app/demo-plan.js';
import { prismEdges, prismPositions } from '../core/prismMesh.js';
import {
  computeFootprints,
  wallFootprints,
  footprintPoly,
  wallPrisms,
  type WallPrism,
  type WallFootprint,
} from '../core/wallGeometry.js';
import { holedWallTriangles, holeOutlineSegments, type FacePoint, type HoleVertex } from '../core/wallHoles.js';
import type { ProposalReview } from '../core/proposal.js';
import { appContext } from '../app/context.js';
import { AppState, Display, tourView, Selection, Tool } from '../app-state-component.js';
import { captureService } from '../capture/capture-service.js';
import { REVEAL_ORDER } from '../capture/reveal-pass.js';
import {
  LAYERS,
  changedWallLayerMask,
  layerShown,
  reportDrawn,
  saveShowPrefs,
  selectedOf,
} from '../app/show-layers.js';

type WallsKey = readonly [
  Plan['nodes'],
  Plan['walls'],
  Plan['openings'],
  Plan['cutouts'],
  string | null,
  boolean,
  boolean,
  string,
  Plan['materials'],
  boolean,
  ReadonlySet<string> | null,
];
interface WallGeometryState {
  key: WallsKey;
  geometry: BufferGeometry[];
  visible: boolean[];
  counts: [number, number];
}
const same = (a: readonly unknown[], b: readonly unknown[]) => a.every((value, i) => value === b[i]);
const PAINT_COLOR = { black: 0x252626, gray: 0x86878a, white: 0xffffff };

interface Layer {
  mesh: Mesh;
  edges: LineSegments;
}

/**
 * Draws every wall in the plan as one merged mesh per kind (planned, real)
 * plus outlines: about four draw calls however big the plan gets. Geometry is
 * rebuilt only when the plan or the plan-to-room transform changes.
 */

/** An After preview may temporarily reveal its affected floor finishes. */
export function floorLayerVisible(layerEnabled: boolean, review: ProposalReview, plan: Plan): boolean {
  return (
    layerEnabled ||
    (review.previewCompareMode === 'after' &&
      (review.changedRooms.size > 0 || review.changedDefaultFloor) &&
      review.isCurrent(plan))
  );
}

export class PlanViewSystem extends createSystem({
  app: { required: [AppState] },
}) {
  private planned!: Layer;
  private plannedEntity?: Entity;
  private fixtureFillEntity?: Entity;
  private real!: Layer;
  private plannedMat!: MeshStandardMaterial;
  private realMat!: MeshStandardMaterial;
  private edgeMat!: LineBasicMaterial;
  /** Real walls marked to be removed: a red outline only, still selectable to keep them. */
  private removed!: LineSegments;
  /** Cut-outs in real walls: their outline on both faces. */
  private cutouts!: LineSegments<BufferGeometry, LineBasicMaterial>;
  private readonly emptyCutoutDepth = new BufferGeometry();
  private cutoutDepth!: Mesh<BufferGeometry, MeshBasicMaterial>;
  private ghostOutlineDepth!: Mesh<BufferGeometry, MeshBasicMaterial>;
  /**
   * Real walls with cut-outs, filled with the holes left open (the flat
   * page's model view). In AR real walls are never filled: your real wall is
   * right there, and a fill would cover the opening you cut.
   */
  private realHoled!: Mesh;
  private cutoutTrim!: Mesh<BufferGeometry, MeshStandardMaterial>;
  private floor!: Mesh<BufferGeometry, MeshStandardMaterial[]>;
  private inXR = false;
  private wallCache: WallGeometryState[] = [];
  private activeWalls?: WallGeometryState;
  private readonly floorMaterials = new ProceduralMaterialCache();
  private readonly wallMaterials = new ProceduralMaterialCache();
  private readonly customWalls: Entity[] = [];
  private readonly paintMaterials = new Map<string, MeshStandardMaterial>();
  private readonly builtinFloorMaterials: MeshStandardMaterial[] = [];
  private floorInputs: readonly unknown[] = [];
  private fixturePlan?: Plan;
  private hiddenFixturesOn = false;
  private modelRevision = -1;
  private comparisonPlan?: Plan | null;
  private fixtureModels!: FixtureModels;
  private revealWalls?: Plan['walls'];
  private revealOpenings?: Plan['openings'];
  private wallsCanReveal = false;
  private highlightPreview?: Plan;
  private removalVertices = 0;
  private reviewBefore?: boolean;
  private reviewAge = 1;
  private readonly reviewBudget = new MotionBudget();
  private fixtureFill!: Mesh<BufferGeometry, MeshStandardMaterial>;
  private fixtureEdges!: LineSegments<BufferGeometry, LineBasicMaterial>;
  private removedHighlights!: LineSegments<BufferGeometry, LineBasicMaterial>;
  private highlights!: LineSegments<BufferGeometry, LineBasicMaterial>;
  private display: string | null = null;

  private readonly motion = new ArchitectureMotion();
  private readonly sight = new WallSight();
  private readonly headAt = new Vector3();
  private readonly headInPlan = { x: 0, y: 0 };
  private outlineLayers: LineSegments[] = [];

  init(): void {
    this.cleanupFuncs.push(appContext().session.store.subscribe((_plan, reason) => {
      if (reason === 'load') this.motion.reset();
    }));
    this.plannedMat = new MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0 });
    this.realMat = new MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0 });
    this.edgeMat = new LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9 });
    this.planned = this.makeLayer('PlannedWalls', this.plannedMat);
    const parent = planSpaceEntity(this.world);
    this.plannedEntity = this.world.createTransformEntity(this.planned.mesh, { parent });
    this.plannedEntity.addComponent(DepthOccludable, { mode: OcclusionShadersMode.MinMaxSoftOcclusion });
    this.real = this.makeLayer('RealWalls', this.realMat);
    this.outlineLayers = [this.planned.edges, this.real.edges];
    this.realHoled = new Mesh(new BufferGeometry(), this.realMat.clone());
    (this.realHoled.material as MeshStandardMaterial).side = DoubleSide;
    this.realHoled.name = 'RealWallsWithCutouts';
    this.realHoled.renderOrder = RENDER_ORDER.walls;
    this.realHoled.frustumCulled = false;
    planSpace.add(this.realHoled);
    this.cutoutTrim = new Mesh(
      new BufferGeometry(),
      new MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.9,
        side: DoubleSide,
      }),
    );
    this.cutoutTrim.name = 'CutoutTrim';
    this.cutoutTrim.renderOrder = RENDER_ORDER.walls;
    const trimEntity = this.world.createTransformEntity(this.cutoutTrim, { parent });
    trimEntity.addComponent(DepthOccludable, { mode: OcclusionShadersMode.HardOcclusion });
    this.cleanupFuncs.push(() => trimEntity.dispose({ disposeResources: false }));
    this.removed = new LineSegments(
      new BufferGeometry(),
      new LineBasicMaterial({ color: ROOM_COLOR.remove, transparent: true, opacity: 0.85 }),
    );
    this.removed.name = 'RemovedWallsEdges';
    this.removed.renderOrder = RENDER_ORDER.removedWalls;
    this.removed.frustumCulled = false;
    planSpace.add(this.removed);
    this.cutouts = new LineSegments(
      new BufferGeometry(),
      new LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.95, depthWrite: false }),
    );
    this.cutouts.name = 'CutoutEdges';
    this.cutouts.renderOrder = RENDER_ORDER.cutoutEdges;
    this.cutouts.frustumCulled = false;
    this.cutoutDepth = new Mesh(
      this.emptyCutoutDepth,
      new MeshBasicMaterial({
        side: DoubleSide,
        colorWrite: false,
        depthWrite: true,
        transparent: false,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
      }),
    );
    this.cutoutDepth.name = 'CutoutWallDepth';
    this.cutoutDepth.renderOrder = REVEAL_ORDER.walls;
    // Ghost walls stay see-through in the reveal. Their depth is only needed
    // after their translucent fill and before the editing outlines.
    this.ghostOutlineDepth = new Mesh(
      this.emptyCutoutDepth,
      new MeshBasicMaterial({
        side: DoubleSide,
        colorWrite: false,
        depthWrite: true,
        transparent: true,
        forceSinglePass: true,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
      }),
    );
    this.ghostOutlineDepth.name = 'GhostCutoutOutlineDepth';
    this.ghostOutlineDepth.renderOrder = RENDER_ORDER.ghostOutlineDepth;
    for (const mesh of [this.cutoutDepth, this.ghostOutlineDepth]) {
      mesh.frustumCulled = false;
      mesh.visible = false;
    }
    planSpace.add(this.cutoutDepth, this.ghostOutlineDepth, this.cutouts);
    this.floor = new Mesh(
      new BufferGeometry(),
      FLOOR_TEXTURE_FINISHES.map(
        (finish) =>
          new MeshStandardMaterial({
            vertexColors: true,
            side: DoubleSide,
            roughness: 0.95,
            map: typeof document === 'undefined' ? null : floorTexture(finish),
          }),
      ),
    );
    this.builtinFloorMaterials.push(...this.floor.material);
    this.floor.renderOrder = RENDER_ORDER.floor;
    this.floor.name = 'RoomFloorFinishes';
    this.floor.visible = false;
    planSpace.add(this.floor);
    this.cleanupFuncs.push(() => {
      this.motion.reset();
      this.floor.removeFromParent();
      this.floor.geometry.dispose();
      for (const material of this.builtinFloorMaterials) {
        material.map?.dispose();
        material.dispose();
      }
      this.floorMaterials.dispose();
    });
    this.fixtureFill = new Mesh(
      new BufferGeometry(),
      new MeshStandardMaterial({
        color: 0xc28c43,
        transparent: true,
        opacity: 0.18,
        roughness: 0.9,
        depthWrite: false,
        side: DoubleSide,
      }),
    );
    this.fixtureFill.name = 'FixtureBoxFill';
    this.fixtureFillEntity = this.world.createTransformEntity(this.fixtureFill, { parent });
    this.fixtureFillEntity.addComponent(DepthOccludable, { mode: OcclusionShadersMode.MinMaxSoftOcclusion });
    this.fixtureFill.renderOrder = RENDER_ORDER.fixtureFill;
    this.fixtureEdges = new LineSegments(
      new BufferGeometry(),
      new LineBasicMaterial({ color: 0xc28c43, depthWrite: false }),
    );
    this.fixtureEdges.name = 'FixtureBoxOutlines';
    this.fixtureEdges.renderOrder = RENDER_ORDER.fixture;
    this.highlights = new LineSegments(
      new BufferGeometry(),
      new LineBasicMaterial({
        color: ROOM_COLOR.aligned,
        depthTest: false,
        depthWrite: false,
        transparent: true,
        opacity: 0.95,
      }),
    );
    this.removedHighlights = new LineSegments(
      new BufferGeometry(),
      new LineBasicMaterial({
        color: ROOM_COLOR.remove,
        depthTest: false,
        depthWrite: false,
        transparent: true,
        opacity: 0.95,
      }),
    );
    this.removedHighlights.name = 'ProposalRemovalHighlights';
    this.removedHighlights.renderOrder = RENDER_ORDER.proposalHighlight;
    this.highlights.name = 'ProposalHighlights';
    this.highlights.renderOrder = RENDER_ORDER.proposalHighlight;
    this.highlights.frustumCulled = false;
    this.removedHighlights.frustumCulled = false;
    this.highlights.visible = this.removedHighlights.visible = false;
    const syncHighlights = () => {
      const { store, review } = appContext().session;
      const base = store.plan;
      const preview = review.isCurrent(base) ? review.previewPlan : null;
      if (this.highlightPreview === (preview ?? undefined)) return;
      this.highlightPreview = preview ?? undefined;
      if (!preview) {
        this.highlights.visible = this.removedHighlights.visible = false;
        this.reviewBefore = undefined;
        return;
      }
      // Keep removals first in the original buffer. Binary compares and
      // slider scrubbing need only a draw range, color and opacity change.
      const removed = proposalHighlightPositions(base,review,preview);
      const edited = proposalHighlightPositions(base,review,preview,true);
      const original = new Float32Array(removed.length + edited.length);
      original.set(removed);
      original.set(edited,removed.length);
      this.removalVertices = removed.length/3;
      this.drawEdges(this.removedHighlights, original);
      this.drawEdges(this.highlights, proposalHighlightPositions(preview,review));
    };
    this.cleanupFuncs.push(appContext().session.review.subscribe(syncHighlights));
    syncHighlights();
    this.fixtureModels = new FixtureModels(this.world, parent);
    planSpace.add(
      this.fixtureFill,
      this.fixtureEdges,
      this.fixtureModels.boxes,
      this.fixtureModels.rects,
      this.highlights,
      this.removedHighlights,
    );
    this.cleanupFuncs.push(() => {
      this.motion.reset();
      this.clearCustomWalls();
      this.wallMaterials.dispose();
      for (const material of this.paintMaterials.values()) material.dispose();
      this.paintMaterials.clear();
      this.fixtureModels.dispose();
      this.fixtureFillEntity?.dispose({ disposeResources: false });
      this.plannedEntity?.dispose({ disposeResources: false });
      for (const object of [this.fixtureFill, this.fixtureEdges, this.highlights, this.removedHighlights]) {
        object.removeFromParent();
        object.geometry.dispose();
        object.material.dispose();
      }
      const geometries = new Set(this.wallCache.flatMap((state) => state.geometry));
      const materials = new Set<LineSegments['material'] | Mesh['material']>();
      for (const object of this.wallObjects()) {
        object.removeFromParent();
        geometries.add(object.geometry);
        materials.add(object.material);
      }
      geometries.add(this.emptyCutoutDepth);
      for (const geometry of geometries) geometry.dispose();
      for (const material of materials) {
        if (Array.isArray(material)) material.forEach((item) => item.dispose());
        else material.dispose();
      }
      this.wallCache.length = 0;
      this.activeWalls = undefined;
    });
  }

  private makeLayer(name: string, material: MeshStandardMaterial): Layer {
    const mesh = new Mesh(new BufferGeometry(), material);
    mesh.name = name;
    const edges = new LineSegments(new BufferGeometry(), this.edgeMat);
    edges.name = `${name}Edges`;
    planSpace.add(mesh, edges);
    mesh.frustumCulled = false;
    edges.frustumCulled = false;
    // Ghost walls are transparent; draw them before UI panels so a wall behind
    // the menu never blends over its text.
    mesh.renderOrder = RENDER_ORDER.walls;
    edges.renderOrder = RENDER_ORDER.wallEdges;
    return { mesh, edges };
  }

  update(delta: number): void {
    const app = this.queries.app.entities.values().next().value;
    if (!app) return;
    if (app.getValue(AppState, 'startOverRequested')) {
      app.setValue(AppState, 'startOverRequested', false);
      const { saved, variantsReset } = appContext().session.startOver();
      const status = !saved
        ? 'Started over, but your plan is not being saved.'
        : variantsReset
          ? 'Started over. Undo restores the previous active plan.'
          : 'Plan cleared. This browser could not reset saved variants.';
      void captureService.remove(status);
      app.setValue(AppState, 'tool', Tool.Select);
      app.setValue(AppState, 'selectedKind', 'none');
      app.setValue(AppState, 'selectedId', '');
      app.setValue(AppState, 'scanShown', false);
    }
    if (app.getValue(AppState, 'resetRequested')) {
      app.setValue(AppState, 'resetRequested', false);
      appContext().session.store.load(createEmptyPlan());
      // A reset (test hook) also shows every layer again.
      for (const l of Object.values(LAYERS)) app.setValue(AppState, l.field, true);
      app.setValue(AppState, 'scanShown', false);
      saveShowPrefs(app);
    }
    if (app.getValue(AppState, 'demoRequested')) {
      app.setValue(AppState, 'demoRequested', false);
      appContext().session.store.load(demoPlan());
      app.setValue(AppState, 'tool', Tool.Select);
    }
    if (app.getValue(AppState, 'fixtureWallsRequested')) {
      app.setValue(AppState, 'fixtureWallsRequested', false);
      appContext().session.store.load(fixtureWallsPlan());
      app.setValue(AppState, 'tool', Tool.Select);
    }
    const display = tourView(app) ? Display.Solid : app.getValue(AppState, 'display') ?? Display.Ghost;
    if (display !== this.display) this.applyDisplay(display);
    // In AR, real walls are outlines only (for picking and editing); Ghost,
    // Solid and Cut away apply to planned walls. The filled model is the flat page's.
    const inXR = this.world.visibilityState.peek() !== VisibilityState.NonImmersive;
    if (inXR !== this.inXR) {
      this.inXR = inXR;
    }

    const tool = app.getValue(AppState, 'tool') ?? Tool.None;
    const cutOrRemoved = tool === Tool.Cutout || tool === Tool.RealWall || tool === Tool.Delete ? tool : '';
    const outlineSelection =
      app.getValue(AppState, 'selectedKind') === Selection.Cutout ? selectedOf(app, Selection.Cutout) : '';
    const { session } = appContext();
    const base = session.store.plan;
    const review = session.review;
    const plan = session.displayPlan;
    const after = review.isEditingPreview(base);
    const changedCuts = after ? review.changedCutouts : null;
    const mask = after && review.changedWalls.size ? changedWallLayerMask(plan, review.changedWalls) : 0;
    const showReal = layerShown(app, 'realWalls') || !!(mask & 1);
    const showPlanned = layerShown(app, 'planWalls') || !!(mask & 2);
    const hz = (this.world.renderer.xr.getSession() as {frameRate?: number} | null)?.frameRate ?? 90;
    const room = inXR && !app.getValue(AppState, 'workspaceOpen') && !app.getValue(AppState, 'settingsOpen')
      ? selectedOf(app, Selection.Room) : '';
    const candidate = app.getValue(AppState, 'floorPreviewFinish') as Finish;
    const sample = room && room === app.getValue(AppState, 'floorPreviewRoom') && FINISHES.includes(candidate)
      ? candidate : undefined;
    const floorShown = floorLayerVisible(layerShown(app, 'floors'), review, base);
    const isolated = !floorShown && !!room;
    const sampleRoom = sample || isolated ? room : '';
    const motion = this.motion.begin(plan, delta, hz, !sampleRoom && !this.floorInputs[7] && !session.store.editing && !review.isCurrent(base),
      display, inXR, showReal, showPlanned, layerShown(app, 'floors'));
    if (motion) this.motion.outgoing(motion, this.planned, this.customWalls, mesh => {
      const entity = this.world.createTransformEntity(mesh, { parent: planSpaceEntity(this.world) });
      entity.addComponent(DepthOccludable, { mode: OcclusionShadersMode.MinMaxSoftOcclusion });
      return () => {
        if (entity.hasComponent(DepthOccludable)) entity.removeComponent(DepthOccludable);
        entity.dispose({ disposeResources: false });
      };
    });
    const outlines = `${cutOrRemoved}|${selectedOf(app, Selection.Wall)}|${outlineSelection}|${showReal}|${showPlanned}|${app.getValue(AppState, 'showHiddenRegions')}|${roomState.ready}`;
    if (
      this.floorInputs[0] !== plan.nodes ||
      this.floorInputs[1] !== plan.walls ||
      this.floorInputs[2] !== plan.rooms ||
      this.floorInputs[3] !== plan.settings.defaultFloorFinish ||
      this.floorInputs[4] !== plan.settings.defaultFloorMaterialId ||
      this.floorInputs[5] !== plan.materials || this.floorInputs[6] !== sample || this.floorInputs[7] !== sampleRoom ||
      this.floorInputs[8] !== isolated
    ) {
      this.floorInputs = [
        plan.nodes,
        plan.walls,
        plan.rooms,
        plan.settings.defaultFloorFinish,
        plan.settings.defaultFloorMaterialId,
        plan.materials, sample, sampleRoom, isolated,
      ];
      this.drawFloor(plan, sampleRoom, isolated, sample);
    }
    const compare = tool !== Tool.Walkthrough && review.isCurrent(base) ? (plan === base ? review.previewPlan : base) : null;
    const fixturePlan = this.fixturePlan;
    const hiddenOn = inXR && roomState.ready && !!app.getValue(AppState, 'showHiddenRegions');
    if (
      fixturePlan?.fixtures !== plan.fixtures ||
      fixturePlan.models !== plan.models ||
      fixturePlan.materials !== plan.materials ||
      (hiddenOn && hiddenFixtureLinksChanged(fixturePlan.hiddenRegions, plan.hiddenRegions)) ||
      hiddenOn !== this.hiddenFixturesOn ||
      fixturePlan.nodes !== plan.nodes ||
      fixturePlan.walls !== plan.walls ||
      fixturePlan.settings.joistHeight !== plan.settings.joistHeight ||
      this.comparisonPlan !== compare ||
      this.modelRevision !== this.fixtureModels.revision
    ) {
      this.fixturePlan = plan;
      this.hiddenFixturesOn = hiddenOn;
      this.comparisonPlan = compare;
      this.modelRevision = this.fixtureModels.revision;
      this.fixtureModels.rebuild(plan, compare, !!compare && plan !== base, hiddenOn);
      // Real objects are already in view through passthrough: no box over them (pointing at one still
      // outlines it, and selecting it shows its orbs). Boxes mark what is planned.
      const boxes = fixtureBoxes(plan)
        .filter((f) => f.kind !== 'real' && !this.fixtureModels.hasVisual(f.id))
        .map((f) => ({ wallId: f.id, poly: f.poly, z0: f.z0, z1: f.z1 }));
      this.drawEdges(this.fixtureEdges, prismEdges(boxes, PLAN_SPACE));
      this.fixtureFill.geometry.dispose();
      this.fixtureFill.geometry = new BufferGeometry().setAttribute(
        'position',
        new BufferAttribute(prismPositions(boxes, PLAN_SPACE), 3),
      );
      this.fixtureFill.geometry.computeVertexNormals();
    }
    this.fixtureModels.animate(delta);
    const fixtureLayer = layerShown(app, 'fixtures');
    const boxesShown = fixtureLayer && !!this.fixtureFill.geometry.getAttribute('position')?.count;
    this.fixtureFill.visible = this.fixtureEdges.visible = boxesShown;
    this.fixtureModels.boxes.visible = fixtureLayer;
    this.fixtureModels.rects.visible = fixtureLayer && layerShown(app, 'pictures');
    reportDrawn(
      'fixtures',
      boxesShown ||
        (fixtureLayer && this.fixtureModels.boxes.children.length > 0) ||
        (this.fixtureModels.rects.visible && this.fixtureModels.rects.children.length > 0)
        ? 1
        : 0,
    );
    if (tool !== Tool.Walkthrough && this.highlightPreview && review.isCurrent(base)) {
      const before = review.previewCompareMode === 'before';
      const fade = review.comparisonFade;
      const blending = fade !== null && fade > 0 && fade < 1;
      const allow = this.reviewBudget.step(delta,hz) && fade === null;
      if (before !== this.reviewBefore) {
        this.reviewBefore = before;
        this.reviewAge = 0;
      }
      this.reviewAge = allow ? Math.min(1,this.reviewAge+delta/.22) : 1;
      const alpha = .95 - .65*(1-this.reviewAge)**2;
      const old = this.removedHighlights;
      const count = before || blending ? old.geometry.getAttribute('position').count : this.removalVertices;
      old.geometry.setDrawRange(0,count);
      old.visible = count > 0;
      old.material.color.setHex(before ? ROOM_COLOR.selected : ROOM_COLOR.remove);
      old.material.opacity = blending ? .95*(1-fade!) : alpha;
      this.highlights.visible = !before && this.highlights.geometry.getAttribute('position').count > 0;
      this.highlights.material.opacity = blending ? .95*fade! : alpha;
    } else {
      this.highlights.visible = this.removedHighlights.visible = false;
    }
    this.floor.visible =
      (isolated || floorShown) &&
      !!this.floor.geometry.getAttribute('position')?.count;
    reportDrawn('floors', this.floor.visible ? 1 : 0);
    // RevealSystem runs later in the frame. Use the same committed sources so
    // the occluders are ready on the first frame a window can draw.
    const capture = captureService.current;
    if (this.revealWalls !== plan.walls || this.revealOpenings !== plan.openings) {
      this.revealWalls = plan.walls;
      this.revealOpenings = plan.openings;
      this.wallsCanReveal =
        plan.walls.some((wall) => wall.kind === 'existing' && wall.demolish) ||
        plan.openings.some(
          (opening) =>
            opening.kind === 'new' && plan.walls.some((wall) => wall.id === opening.wallId && wall.kind === 'existing'),
        );
    }
    const reveals =
      inXR &&
      roomState.ready &&
      !!capture?.meta.hasSplat &&
      !!capture.meta.pose &&
      (this.wallsCanReveal || plan.cutouts.length > 0);
    const hiddenDepth =
      inXR && roomState.ready && !!app.getValue(AppState, 'showHiddenRegions') && hasActiveHiddenRegion(plan);
    const key = this.activeWalls?.key;
    if (
      !key ||
      key[0] !== plan.nodes ||
      key[1] !== plan.walls ||
      key[2] !== plan.openings ||
      key[3] !== plan.cutouts ||
      key[4] !== this.display ||
      key[5] !== inXR ||
      key[6] !== reveals ||
      key[7] !== outlines ||
      key[8] !== plan.materials ||
      key[9] !== hiddenDepth ||
      key[10] !== changedCuts
    ) {
      if (!motion) this.motion.stop();
      this.updateWallGeometry(
        plan,
        [
          plan.nodes,
          plan.walls,
          plan.openings,
          plan.cutouts,
          this.display,
          inXR,
          reveals,
          outlines,
          plan.materials,
          hiddenDepth,
          changedCuts,
        ],
        app,
        tool,
        reveals,
        showReal,
        showPlanned,
        changedCuts,
      );
    }
    this.player.head.getWorldPosition(this.headAt);
    this.sight.update(inXR && roomState.ready && resolveDisplayStyle(display, inXR).ghost, plan,
      worldToPlan(appContext().transform, this.headAt, this.headInPlan), delta, this.outlineLayers);
    if (motion) this.motion.bind(motion, this.planned, this.customWalls);
    this.motion.tick(delta);
    app.setValue(AppState, 'walls', plan.walls.length);
    app.setValue(AppState, 'canUndo', editTarget().canUndo);
    app.setValue(AppState, 'canRedo', editTarget().canRedo);
  }

  private wallObjects() {
    return [
      this.planned.mesh,
      this.planned.edges,
      this.real.mesh,
      this.real.edges,
      this.realHoled,
      this.removed,
      this.cutoutDepth,
      this.ghostOutlineDepth,
      this.cutouts,
      this.cutoutTrim,
    ];
  }

  private updateWallGeometry(
    plan: Plan,
    key: WallsKey,
    app: Entity,
    tool: string,
    reveals: boolean,
    showReal: boolean,
    showPlanned: boolean,
    changedCuts: ReadonlySet<string> | null,
  ): void {
    if (this.activeWalls && same(key, this.activeWalls.key)) return;
    this.drawCustomWalls(plan, app, showReal, showPlanned);
    const objects = this.wallObjects();
    let state = this.wallCache.find((entry) => same(key, entry.key));
    if (state) {
      for (const [index, object] of objects.entries()) {
        object.geometry = state.geometry[index]!;
        object.visible = state.visible[index]!;
      }
      this.wallCache.splice(this.wallCache.indexOf(state), 1);
    } else {
      if (!this.activeWalls)
        for (const object of objects) {
          if (object.geometry !== this.emptyCutoutDepth) object.geometry.dispose();
        }
      const counts = this.drawWalls(plan, app, tool, reveals, showReal, showPlanned, changedCuts);
      state = {
        key,
        counts,
        geometry: objects.map((object) => object.geometry),
        visible: objects.map((object) => object.visible),
      };
    }
    this.wallCache.push(state);
    this.activeWalls = state;
    // Retain both geometry snapshots for a proposal comparison without rebuilding either.
    if (this.wallCache.length > 4)
      for (const geometry of this.wallCache.shift()!.geometry) {
        if (geometry !== this.emptyCutoutDepth) geometry.dispose();
      }
    reportDrawn('realWalls', state.counts[0]);
    reportDrawn('planWalls', state.counts[1]);
  }

  private drawWalls(
    plan: Plan,
    app: Entity,
    tool: string,
    reveals: boolean,
    realLayer: boolean,
    showPlanned: boolean,
    changedCuts: ReadonlySet<string> | null,
  ): [number, number] {
    const footprints = computeFootprints(plan);
    const selKind = app.getValue(AppState, 'selectedKind') ?? 'none';
    const selId = app.getValue(AppState, 'selectedId') ?? '';
    const cutColors: number[] = [];
    const visibleCuts = visibleCutoutIds(tool, selKind, selId);
    const cut = cutoutEdges(plan, PLAN_SPACE, visibleCuts, cutColors, footprints);
    const trimPositions: number[] = [],
      trimColors: number[] = [];
    const trimColor = new Color();
    const hasPreviewTrim = plan.cutouts.some((outline) =>
      emphasizedCutout(outline, selKind === Selection.Wall ? selId : '', changedCuts),
    );
    const needsCutoutDepth =
      reveals ||
      cut.length > 0 ||
      hasPreviewTrim ||
      (this.inXR && roomState.ready && !!app.getValue(AppState, 'showHiddenRegions') && hasActiveHiddenRegion(plan));
    const style = resolveDisplayStyle(this.display ?? Display.Ghost, this.inXR);
    const ghost = style.ghost;
    const editingRemoved = tool === Tool.RealWall || tool === Tool.Delete;
    // View > Show: a hidden layer keeps only the selected wall (tools that
    // edit the layer turn it back on in layerShown).
    const showReal = style.realOverlay && realLayer;
    const selWall = selectedOf(app, Selection.Wall);
    const planned: WallPrism[] = [];
    const real: WallPrism[] = [];
    const realOutline: WallPrism[] = [];
    const plannedOutline: WallPrism[] = [];
    const removed: WallPrism[] = [];
    const holed: HoleVertex[] = [];
    const holedColors: number[] = [];
    const paint = new Map(
      plan.walls.flatMap((wall) => (wall.paint ? [[wall.id, PAINT_COLOR[wall.paint]] as const] : [])),
    );
    const depthPrisms: WallPrism[] = [];
    const depthHoled: HoleVertex[] = [];
    const ghostDepth: WallPrism[] = [];
    for (const wall of plan.walls) {
      const fp = footprints.get(wall.id);
      if (!fp) continue;
      if (wall.demolish) {
        if (editingRemoved || (selKind === Selection.Wall && selId === wall.id))
          removed.push(...wallPrisms(fp, { ...wall, height: wall.height }, []));
        continue;
      }
      const custom = !!(wall.materialId && plan.materials[wall.materialId]) || !!wall.paint;
      const existing = wall.kind === 'existing';
      const visible = wall.id === selWall || (existing ? showReal : showPlanned);
      // XR real-wall visibility controls the overlay. The physical wall can
      // still stand between the viewer and a reveal while its overlay is hidden.
      const blocksCutout = needsCutoutDepth && (existing ? this.inXR || visible : visible && !ghost);
      if (!visible && !blocksCutout) continue;
      // Real walls keep their physical height in XR even during a planned cutaway.
      const height = displayedWallHeight(style, wall.height, existing);
      const shown = height === wall.height ? wall : { ...wall, height };
      const cuts = plan.cutouts.filter((c) => c.wallId === wall.id);
      const openings = plan.openings.filter((o) => o.wallId === wall.id);
      const holedDepth = blocksCutout && existing && (cuts.length > 0 || openings.some((o) => o.kind === 'new'));
      if (existing && (cuts.length || holedDepth)) {
        const holes: FacePoint[][] = cuts.map((c) => c.points);
        holes.push(...openings.map(openingPolygon));
        const triangles = holedWallTriangles(fp, height, holes);
        if (holedDepth) depthHoled.push(...triangles);
        if (cuts.length) {
          const color = new Color(paint.get(wall.id) ?? 0x9aa3ad);
          for (const vertex of triangles) {
            const cutout = vertex.holeIndex === undefined ? undefined : cuts[vertex.holeIndex];
            if (cutout) {
              // Keep the unselected scan reveal natural. During selection/editing,
              // display the exact nominal jamb used by the wireframe and handles,
              // even when a scan reveal is active (no offset or separate inset).
              if (
                showCutoutTrim(cutout.id, visibleCuts, emphasizedCutout(cutout, selWall, changedCuts), reveals, visible)
              ) {
                const p = planToWorld(PLAN_SPACE, vertex.p);
                trimPositions.push(p.x, vertex.h * INCH_M, p.z);
                trimColor.set(cutout.color ?? CUTOUT_DEFAULT_COLOR);
                trimColors.push(trimColor.r, trimColor.g, trimColor.b);
              }
            } else if (visible && !custom) {
              holed.push(vertex);
              holedColors.push(color.r, color.g, color.b);
            }
          }
          if (visible) {
            realOutline.push(...wallPrisms(fp, shown, []));
          }
          continue;
        }
      }
      const prisms = wallPrisms(fp, shown, openings);
      if (visible) (custom ? (existing ? realOutline : plannedOutline) : existing ? real : planned).push(...prisms);
      if (blocksCutout && !holedDepth) depthPrisms.push(...prisms);
      if (visible && !existing && !custom && ghost && cut.length) ghostDepth.push(...prisms);
    }
    this.fill(this.planned, planned, paint, 0xe9e4da, plannedOutline);
    let realN = 0;
    let plannedN = 0;
    for (const wall of plan.walls) {
      if (wall.demolish || !footprints.get(wall.id)) continue;
      const on = wall.id === selWall || (wall.kind === 'existing' ? showReal : showPlanned);
      if (on && wall.kind === 'existing') realN++;
      else if (on) plannedN++;
    }
    this.fill(this.real, real, paint, 0x9aa3ad, realOutline);
    this.fillHoled(holed, holedColors);
    const t = PLAN_SPACE;
    const edges = new BufferGeometry();
    edges.setAttribute('position', new BufferAttribute(prismEdges(removed, t), 3));
    this.removed.geometry = edges;
    this.removed.visible = removed.length > 0;
    this.fillCutoutDepth(this.cutoutDepth, depthPrisms, depthHoled);
    this.fillCutoutDepth(this.ghostOutlineDepth, ghostDepth, []);
    const cutGeo = new BufferGeometry();
    cutGeo.setAttribute('position', new BufferAttribute(cut, 3));
    cutGeo.setAttribute('color', new BufferAttribute(new Float32Array(cutColors), 3));
    this.cutouts.geometry = cutGeo;
    this.cutouts.visible = cut.length > 0;
    this.cutoutTrim.geometry = new BufferGeometry()
      .setAttribute('position', new BufferAttribute(new Float32Array(trimPositions), 3))
      .setAttribute('color', new BufferAttribute(new Float32Array(trimColors), 3));
    this.cutoutTrim.geometry.computeVertexNormals();
    this.cutoutTrim.visible = trimPositions.length > 0;
    return [realN, plannedN];
  }

  private clearCustomWalls(): void {
    for (const entity of this.customWalls) {
      const mesh = entity.object3D;
      if (entity.hasComponent(DepthOccludable)) entity.removeComponent(DepthOccludable);
      entity.dispose({ disposeResources: false });
      if (mesh instanceof Mesh) {
        mesh.geometry.dispose();
        mesh.userData.isolatedFinish?.dispose();
      }
    }
    this.customWalls.length = 0;
  }

  private drawCustomWalls(plan: Plan, app: Entity, showReal: boolean, showPlanned: boolean): void {
    this.clearCustomWalls();
    this.wallMaterials.sync(plan.materials);
    const footprints = computeFootprints(plan),
      style = resolveDisplayStyle(this.display ?? Display.Ghost, this.inXR);
    const selected = selectedOf(app, Selection.Wall);
    for (const wall of plan.walls) {
      const id = wall.materialId,
        definition = id ? plan.materials[id] : undefined,
        footprint = footprints.get(wall.id);
      if ((!definition && !wall.paint) || !footprint || wall.demolish) continue;
      const existing = wall.kind === 'existing';
      if (wall.id !== selected && !(existing ? showReal : showPlanned)) continue;
      // Move both rendered faces in front of the physical wall's depth noise.
      // Keep modeled wall, cutout and reveal depths unchanged.
      const fp = existing ? offsetPaintFootprint(footprint) : footprint;
      const height = displayedWallHeight(style, wall.height, existing),
        shown = height === wall.height ? wall : { ...wall, height };
      const openings = plan.openings.filter((o) => o.wallId === wall.id),
        cuts = plan.cutouts.filter((c) => c.wallId === wall.id);
      let positions: Float32Array;
      if (existing && (cuts.length || openings.length)) {
        const triangles = holedWallTriangles(fp, height, [
          ...cuts.map((c) => c.points),
          ...openings.map(openingPolygon),
        ]).filter((vertex) => vertex.holeIndex === undefined || vertex.holeIndex >= cuts.length);
        positions = new Float32Array(triangles.length * 3);
        for (let i = 0; i < triangles.length; i++) {
          const v = triangles[i],
            w = planToWorld(PLAN_SPACE, v.p);
          positions.set([w.x, v.h * INCH_M, w.z], i * 3);
        }
      } else positions = prismPositions(wallPrisms(fp, shown, openings), PLAN_SPACE);
      if (!positions.length) continue;
      const geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(positions, 3));
      geometry.computeVertexNormals();
      const { a, b } = wallEnds(plan, wall),
        length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      // Explicit finishes are opaque, even in Ghost mode: Ghost remains
      // useful for unfinished geometry, not for previewing actual paint.
      let material: MeshStandardMaterial;
      if (id && definition) {
        applyPhysicalUV(geometry, definition, 'wall', (b.x - a.x) / length, (b.y - a.y) / length);
        material = this.wallMaterials.get(id, definition, 'opaque-wall', {
          transparent: false,
          opacity: 1,
          depthWrite: true,
          side: DoubleSide,
        });
      } else {
        const paint = wall.paint!;
        let cached = this.paintMaterials.get(paint);
        if (!cached) {
          cached = new MeshStandardMaterial({ color: PAINT_COLOR[paint], roughness: 0.9, side: DoubleSide });
          this.paintMaterials.set(paint, cached);
        }
        material = cached;
      }
      const isolated = this.motion.isolate(wall.id) ? material.clone() : undefined;
      if (isolated) isolated.transparent = true;
      const mesh = new Mesh(geometry, isolated ?? material);
      mesh.userData.finishMaterial = material;
      mesh.userData.isolatedFinish = isolated;
      mesh.name = (definition ? 'CustomWallMaterial:' : 'PaintedWall:') + wall.id;
      mesh.renderOrder = RENDER_ORDER.walls;
      mesh.frustumCulled = false;
      const entity = this.world.createTransformEntity(mesh, { parent: planSpaceEntity(this.world) });
      entity.addComponent(DepthOccludable, { mode: OcclusionShadersMode.MinMaxSoftOcclusion });
      this.customWalls.push(entity);
    }
  }

  private fillCutoutDepth(mesh: typeof this.cutoutDepth, walls: WallPrism[], holes: HoleVertex[]): void {
    mesh.visible = walls.length > 0 || holes.length > 0;
    if (!mesh.visible) {
      mesh.geometry = this.emptyCutoutDepth;
      return;
    }
    const prisms = prismPositions(walls, PLAN_SPACE);
    const positions = new Float32Array(prisms.length + holes.length * 3);
    positions.set(prisms);
    holes.forEach((v, i) => {
      const w = planToWorld(PLAN_SPACE, v.p);
      positions.set([w.x, v.h * INCH_M, w.z], prisms.length + i * 3);
    });
    mesh.geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(positions, 3));
  }

  private drawEdges(object: LineSegments, positions: Float32Array): void {
    object.geometry.dispose();
    object.geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(positions, 3));
    object.visible = positions.length > 0;
  }

  private drawFloor(plan: Plan, sampleRoom: string, isolated: boolean, sample?: Finish): void {
    const positions: number[] = [],
      colors: number[] = [],
      uv: number[] = [];
    const color = new Color(),
      regions = floorRegions(plan, undefined, undefined, { roomId: sampleRoom, finish: sample, isolated }),
      geometry = new BufferGeometry();
    this.floorMaterials.sync(plan.materials);
    const materials = this.builtinFloorMaterials.slice();
    for (const region of regions) {
      const id = region.materialId,
        definition = id ? plan.materials[id] : undefined;
      let index = FLOOR_TEXTURE_FINISHES.indexOf(region.finish as (typeof FLOOR_TEXTURE_FINISHES)[number]);
      if (definition && id) {
        index = materials.length;
        materials.push(this.floorMaterials.get(id, definition, 'floor'));
      } else if (index < 0) continue;
      color.set(definition ? 0xffffff : FINISH_COLORS[region.finish]);
      const start = positions.length / 3;
      const outline = region.outline.map((p) => new Vector2(p.x, p.y)),
        holes = region.holes.map((ring) => ring.map((p) => new Vector2(p.x, p.y)));
      const triangles = ShapeUtils.triangulateShape(outline, holes),
        points = outline.concat(...holes);
      for (const indices of triangles)
        for (const i of indices) {
          const p = points[i]!,
            x = p.x * INCH_M,
            z = p.y * INCH_M;
          positions.push(x, 0.006, z);
          colors.push(color.r, color.g, color.b);
          if (definition) uv.push(...physicalUV(x, z, definition));
          else uv.push(p.x / 24, p.y / 24);
        }
      const count = positions.length / 3 - start;
      if (count) geometry.addGroup(start, count, index);
    }
    const previous = this.floor.material;
    this.floor.material = materials;
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
    geometry.setAttribute('color', new BufferAttribute(new Float32Array(colors), 3));
    geometry.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
    geometry.computeVertexNormals();
    const old = this.floor.geometry;
    this.floor.geometry = geometry;
    this.motion.changeFloor(this.floor, old, previous);
    this.floor.visible = positions.length > 0;
  }

  private fill(
    layer: Layer,
    prisms: WallPrism[],
    paint: Map<string, number>,
    normal: number,
    outlineOnly: WallPrism[] = [],
  ): void {
    const geo = coloredGeometry(prisms, prismPositions, paint, normal, layer === this.planned);
    geo.computeVertexNormals();
    layer.mesh.geometry = geo;
    layer.mesh.userData.has = prisms.length > 0;
    layer.edges.geometry = coloredGeometry([...prisms, ...outlineOnly], prismEdges, paint, 0x1f2937, true, true);
    layer.edges.visible = prisms.length + outlineOnly.length > 0;
    this.applyRealFill();
  }

  private fillHoled(verts: HoleVertex[], colors: number[]): void {
    const transform = PLAN_SPACE;
    const pos = new Float32Array(verts.length * 3);
    verts.forEach((v, i) => {
      const w = planToWorld(transform, v.p);
      pos.set([w.x, v.h * INCH_M, w.z], i * 3);
    });
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(pos, 3));
    geo.setAttribute('color', new BufferAttribute(new Float32Array(colors), 3));
    geo.computeVertexNormals();
    this.realHoled.geometry = geo;
    this.realHoled.userData.has = verts.length > 0;
    this.applyRealFill();
  }

  /** Which wall fills show: planned always; real ones only on the flat page. */
  private applyRealFill(): void {
    if (this.planned) this.planned.mesh.visible = !!this.planned.mesh.userData.has;
    if (this.real)
      this.real.mesh.visible =
        resolveDisplayStyle(this.display ?? Display.Ghost, this.inXR).realFill && !!this.real.mesh.userData.has;
    if (this.realHoled)
      this.realHoled.visible =
        resolveDisplayStyle(this.display ?? Display.Ghost, this.inXR).realFill && !!this.realHoled.userData.has;
  }

  private applyDisplay(display: string): void {
    this.display = display;
    const style = resolveDisplayStyle(display, this.inXR);
    const ghost = style.ghost;
    for (const mat of [
      this.plannedMat,
      this.planned.mesh.material as MeshStandardMaterial,
      this.realMat,
      this.realHoled.material as MeshStandardMaterial,
    ]) {
      mat.transparent = mat === this.planned.mesh.material && mat !== this.plannedMat ? true : style.plannedTransparent;
      // Light enough that standing inside a room doesn't fog the whole view.
      mat.opacity = style.plannedOpacity;
      mat.depthWrite = style.plannedDepthWrite;
      mat.side = ghost || mat === this.realHoled.material ? DoubleSide : FrontSide;
      mat.needsUpdate = true;
    }
  }
}

function coloredGeometry(
  prisms: WallPrism[],
  vertices: typeof prismPositions,
  paints: Map<string, number>,
  fallback: number,
  track = false,
  fades = false,
) {
  const ranges = track ? new Map<string, [number, number]>() : undefined;
  const positions = vertices(prisms, PLAN_SPACE, 0, ranges);
  const colors = new Float32Array(positions.length);
  const color = new Color();
  let offset = 0;
  if (!paints.size) {
    color.setHex(fallback);
    const rgb = [color.r, color.g, color.b];
    for (let i = 0; i < colors.length; i += 3) colors.set(rgb, i);
  } else {
    for (const prism of prisms) {
      const end = offset + vertices([prism], PLAN_SPACE).length;
      color.setHex(paints.get(prism.wallId) ?? fallback);
      const rgb = [color.r, color.g, color.b];
      for (; offset < end; offset += 3) colors.set(rgb, offset);
    }
  }
  // An outline carries its own strength, so one behind another wall can fade (WallSight).
  const size = fades ? 4 : 3;
  let shades = colors;
  if (fades) {
    shades = new Float32Array((colors.length / 3) * 4).fill(1);
    for (let i = 0, j = 0; i < colors.length; i += 3, j += 4) shades.set(colors.subarray(i, i + 3), j);
  }
  const geometry = new BufferGeometry()
    .setAttribute('position', new BufferAttribute(positions, 3))
    .setAttribute('color', new BufferAttribute(shades, size));
  if (ranges) geometry.userData.wallRanges = ranges;
  return geometry;
}

function openingPolygon(opening: Plan['openings'][number]): FacePoint[] {
  const a = opening.offset - opening.width / 2,
    b = opening.offset + opening.width / 2;
  const low = opening.sill,
    high = low + opening.height;
  return [
    { u: a, v: low },
    { u: b, v: low },
    { u: b, v: high },
    { u: a, v: high },
  ];
}

export function proposalHighlightPositions(plan: Plan, review: ProposalReview, remaining?: Plan, retained = false): Float32Array {
  const includes = (id: string, changed: ReadonlySet<string>, items?: readonly { id: string }[]) =>
    changed.has(id) && (!items || items.some((item) => item.id === id) === retained);
  const footprints = wallFootprints(plan);
  const prisms: WallPrism[] = [];
  for (const wall of plan.walls) {
    const fp = footprints.get(wall.id);
    if (!fp || wall.demolish || !review.changedWalls.has(wall.id)) continue;
    // Demolition stays in the plan with the same ID. Only show its
    // original outline in Before, never a full cage over the removed wall.
    if (!includes(wall.id,review.changedWalls,remaining?.walls)) continue;
    prisms.push(...wallPrisms(fp, wall, plan.openings));
  }
  for (const opening of plan.openings) {
    const fp = footprints.get(opening.wallId);
    if (fp && !plan.walls.some(w=>w.id===opening.wallId && w.demolish) &&
        includes(opening.id, review.changedOpenings, remaining?.openings))
      prisms.push({
        wallId: opening.wallId,
        poly: footprintPoly(fp, opening.offset - opening.width / 2, opening.offset + opening.width / 2),
        z0: opening.sill,
        z1: opening.sill + opening.height,
      });
  }
  for (const fixture of plan.fixtures) {
    if (includes(fixture.id, review.changedFixtures, remaining?.fixtures) &&
        !plan.hiddenRegions.some(r=>r.fixtureId===fixture.id) &&
        !(fixture.shape==='rect' && plan.walls.some(w=>w.id===fixture.attachment.wallId && w.demolish)))
      prisms.push({
        wallId: fixture.id,
        poly: fixtureFootprint(plan, fixture),
        z0: fixture.z,
        z1: fixtureTop(plan, fixture),
      });
  }
  const edges = Array.from(prismEdges(prisms, PLAN_SPACE));
  // Cutouts use their own trim and tool-only outlines. Review labels
  // identify changed cuts without exposing an editing wireframe.
  if (review.changedRooms.size)
    for (const { room, face } of resolveRooms(plan)) {
      if (!face || !includes(room.id, review.changedRooms, remaining?.rooms)) continue;
      const height = review.changedCeilings.has(room.id) ? ceilingFor(plan, room, face.outline).height : null;
      for (const poly of [face.inner, ...face.holes])
        poly.forEach((a, i) => {
          const b = poly[(i + 1) % poly.length]!;
          edges.push(a.x * INCH_M, 0.012, a.y * INCH_M, b.x * INCH_M, 0.012, b.y * INCH_M);
          if (height !== null)
            edges.push(a.x * INCH_M, height * INCH_M, a.y * INCH_M, b.x * INCH_M, height * INCH_M, b.y * INCH_M);
        });
    }
  return new Float32Array(edges);
}

function hasActiveHiddenRegion(plan: Plan): boolean {
  for (const region of plan.hiddenRegions) if (region.mode !== 'ghost') return true;
  return false;
}

/** Moving a mask or adjusting its brightness should not rebuild fixture meshes. */
function hiddenFixtureLinksChanged(before: Plan['hiddenRegions'], after: Plan['hiddenRegions']): boolean {
  if (before === after) return false;
  let a = 0,
    b = 0;
  while (a < before.length || b < after.length) {
    while (a < before.length && !before[a]!.fixtureId) a++;
    while (b < after.length && !after[b]!.fixtureId) b++;
    if (before[a]?.fixtureId !== after[b]?.fixtureId) return true;
    a++;
    b++;
  }
  return false;
}

function offsetPaintFootprint(fp: WallFootprint): WallFootprint {
  const offset = 0.6;
  const dx = fp.normal.x * offset;
  const dy = fp.normal.y * offset;
  return {
    ...fp,
    half: fp.half + offset,
    leftA: { x: fp.leftA.x + dx, y: fp.leftA.y + dy },
    leftB: { x: fp.leftB.x + dx, y: fp.leftB.y + dy },
    rightA: { x: fp.rightA.x - dx, y: fp.rightA.y - dy },
    rightB: { x: fp.rightB.x - dx, y: fp.rightB.y - dy },
  };
}

function emphasizedCutout(
  cutout: Plan['cutouts'][number],
  selectedWall: string,
  changed: ReadonlySet<string> | null,
): boolean {
  return (
    cutout.wallId === selectedWall ||
    !!changed?.has(cutout.id) ||
    (!!cutout.color && cutout.color.toLowerCase() !== CUTOUT_DEFAULT_COLOR)
  );
}

/** Show the exact jamb while editing, but retain natural unselected scan reveals. */
export function showCutoutTrim(
  id: string,
  visibleCuts: string | null,
  emphasized: boolean,
  reveals: boolean,
  wallVisible: boolean,
): boolean {
  return visibleCuts === null || visibleCuts === id || emphasized || (!reveals && wallVisible);
}

/** Wireframes follow the active cutout editing tool or selection. */
export function visibleCutoutIds(tool: string, selectedKind: string, selectedId: string): string | null {
  if (tool === Tool.Cutout || tool === Tool.Delete) return null;
  return selectedKind === Selection.Cutout ? selectedId : '';
}

export function cutoutEdges(
  plan: Plan,
  t: PlanTransform,
  only: string | ReadonlySet<string> | null,
  colors?: number[],
  footprints = wallFootprints(plan),
): Float32Array {
  const out: number[] = [];
  for (const c of plan.cutouts) {
    if (only !== null && (typeof only === 'string' ? c.id !== only : !only.has(c.id))) continue;
    const start = out.length;
    const w = plan.walls.find((x) => x.id === c.wallId);
    if (!w || w.demolish) continue;
    const fp = footprints.get(w.id);
    if (!fp) continue;
    for (const segment of holeOutlineSegments(fp, c.points))
      for (const vertex of segment) {
        const q = planToWorld(t, vertex.p);
        out.push(q.x, vertex.h * INCH_M, q.z);
      }
    if (colors) {
      const color = new Color(c.color ?? CUTOUT_DEFAULT_COLOR);
      for (let i = start; i < out.length; i += 3) colors.push(color.r, color.g, color.b);
    }
  }
  return new Float32Array(out);
}
