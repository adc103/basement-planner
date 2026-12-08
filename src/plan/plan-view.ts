import {
  BufferAttribute,
  BufferGeometry,
  createSystem,
  DoubleSide,
  FrontSide,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshStandardMaterial,
  VisibilityState,
  type Entity,
} from '@iwsdk/core';
import { createEmptyPlan, type Plan } from '../core/plan.js';
import { planToWorld, type PlanTransform } from '../core/alignment.js';
import { PLAN_SPACE, planSpace } from '../app/plan-space.js';
import { wallEnds } from '../core/ops.js';
import { INCH_M } from '../core/units.js';
import { demoPlan, fixtureWallsPlan } from '../app/demo-plan.js';
import { prismEdges, prismPositions } from '../core/prismMesh.js';
import { computeFootprints, wallPrisms, type WallPrism } from '../core/wallGeometry.js';
import { holedWallTriangles, type FacePoint, type HoleVertex } from '../core/wallHoles.js';
import { appContext } from '../app/context.js';
import { AppState, Display, Selection, Tool } from '../app-state-component.js';
import { captureService } from '../capture/capture-service.js';
import { LAYERS, layerShown, reportDrawn, saveShowPrefs, selectedOf, showKey } from '../app/show-layers.js';

interface Layer {
  mesh: Mesh;
  edges: LineSegments;
}

/**
 * Draws every wall in the plan as one merged mesh per kind (planned, real)
 * plus outlines: about four draw calls however big the plan gets. Geometry is
 * rebuilt only when the plan or the plan-to-room transform changes.
 */
/** Wall height shown in the cutaway display, inches. */
const CUTAWAY_IN = 36;

export class PlanViewSystem extends createSystem({
  app: { required: [AppState] },
}) {
  private planned!: Layer;
  private real!: Layer;
  private plannedMat!: MeshStandardMaterial;
  private realMat!: MeshStandardMaterial;
  private edgeMat!: LineBasicMaterial;
  /** Real walls marked to be removed: a red outline only, still selectable to keep them. */
  private removed!: LineSegments;
  /** Cut-outs in real walls: their outline on both faces. */
  private cutouts!: LineSegments;
  /**
   * Real walls with cut-outs, filled with the holes left open (the flat
   * page's model view). In AR real walls are never filled: your real wall is
   * right there, and a fill would cover the opening you cut.
   */
  private realHoled!: Mesh;
  private inXR = false;
  private dirty = true;
  private display: string | null = null;

  init(): void {
    this.plannedMat = new MeshStandardMaterial({ color: 0xe9e4da, roughness: 0.9, metalness: 0 });
    this.realMat = new MeshStandardMaterial({ color: 0x9aa3ad, roughness: 0.9, metalness: 0 });
    this.edgeMat = new LineBasicMaterial({ color: 0x1f2937, transparent: true, opacity: 0.9 });
    this.planned = this.makeLayer('PlannedWalls', this.plannedMat);
    this.real = this.makeLayer('RealWalls', this.realMat);
    this.realHoled = new Mesh(new BufferGeometry(), this.realMat.clone());
    (this.realHoled.material as MeshStandardMaterial).side = DoubleSide;
    this.realHoled.name = 'RealWallsWithCutouts';
    this.realHoled.renderOrder = -10;
    this.realHoled.frustumCulled = false;
    planSpace.add(this.realHoled);
    this.removed = new LineSegments(new BufferGeometry(), new LineBasicMaterial({ color: 0xdc2626, transparent: true, opacity: 0.85 }));
    this.removed.name = 'RemovedWallsEdges';
    this.removed.renderOrder = -9;
    this.removed.frustumCulled = false;
    planSpace.add(this.removed);
    this.cutouts = new LineSegments(new BufferGeometry(), new LineBasicMaterial({ color: 0xf59e0b, transparent: true, opacity: 0.95 }));
    this.cutouts.name = 'CutoutEdges';
    this.cutouts.renderOrder = -9;
    this.cutouts.frustumCulled = false;
    planSpace.add(this.cutouts);
    const unsubscribe = appContext().session.store.subscribe(() => {
      this.dirty = true;
    });
    this.cleanupFuncs.push(unsubscribe);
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
    mesh.renderOrder = -10;
    edges.renderOrder = -9;
    return { mesh, edges };
  }

  private startOverMessage = '';
  /** Tool and selection the cut outlines were last drawn for. */
  private outlinesFor = '';
  private startOverWait = 0;

  update(): void {
    const app = this.queries.app.entities.values().next().value;
    if (!app) return;
    if (app.getValue(AppState, 'startOverRequested')) {
      app.setValue(AppState, 'startOverRequested', false);
      const { saved } = appContext().session.startOver();
      void captureService.remove();
      app.setValue(AppState, 'tool', Tool.None);
      app.setValue(AppState, 'selectedKind', 'none');
      app.setValue(AppState, 'selectedId', '');
      app.setValue(AppState, 'scanShown', true);
      // Said once the scan is gone, after its own "Capture removed".
      this.startOverMessage = saved ? 'Started over: empty plan, no scan. Undo brings the plan back (not the scan).' : 'Started over, but your plan is not being saved.';
      this.startOverWait = 10;
    }
    if (this.startOverMessage && --this.startOverWait <= 0 && !captureService.current) {
      app.setValue(AppState, 'message', this.startOverMessage);
      this.startOverMessage = '';
    }
    if (app.getValue(AppState, 'resetRequested')) {
      app.setValue(AppState, 'resetRequested', false);
      appContext().session.store.load(createEmptyPlan());
      // A reset (test hook) also shows every layer again.
      for (const l of Object.values(LAYERS)) app.setValue(AppState, l.field, true);
      app.setValue(AppState, 'scanShown', true);
      saveShowPrefs(app);
    }
    if (app.getValue(AppState, 'demoRequested')) {
      app.setValue(AppState, 'demoRequested', false);
      appContext().session.store.load(demoPlan());
    }
    if (app.getValue(AppState, 'fixtureWallsRequested')) {
      app.setValue(AppState, 'fixtureWallsRequested', false);
      appContext().session.store.load(fixtureWallsPlan());
    }
    const display = app.getValue(AppState, 'display') ?? Display.Ghost;
    if (display !== this.display) this.applyDisplay(display);
    // In AR, real walls are outlines only (for picking and editing); Ghost,
    // Solid and Cut away apply to planned walls. The filled model is the flat page's.
    const inXR = this.world.visibilityState.peek() !== VisibilityState.NonImmersive;
    if (inXR !== this.inXR) {
      this.inXR = inXR;
      this.applyRealFill();
    }

    // Cut and removed-wall outlines are for editing: the plain preview shows clean
    // openings. They show with a tool that edits them, or for the one selected.
    const tool = app.getValue(AppState, 'tool') ?? Tool.None;
    const outlines = `${tool}|${app.getValue(AppState, 'selectedKind')}|${app.getValue(AppState, 'selectedId')}|${showKey(app)}`;
    if (outlines !== this.outlinesFor) {
      this.outlinesFor = outlines;
      this.dirty = true;
    }

    // Built in plan space (under planSpace): a room-pose change moves the group, no rebuild.
    const { session } = appContext();
    if (!this.dirty) return;
    this.dirty = false;

    const plan = session.store.plan;
    const footprints = computeFootprints(plan);
    const selKind = app.getValue(AppState, 'selectedKind') ?? 'none';
    const selId = app.getValue(AppState, 'selectedId') ?? '';
    const editingCuts = tool === Tool.Cutout || tool === Tool.Delete;
    const editingRemoved = tool === Tool.RealWall || tool === Tool.Delete;
    // View > Show: a hidden layer keeps only the selected wall (tools that
    // edit the layer turn it back on in layerShown).
    const showReal = layerShown(app, 'realWalls');
    const showPlanned = layerShown(app, 'planWalls');
    const selWall = selectedOf(app, Selection.Wall);
    const planned: WallPrism[] = [];
    const real: WallPrism[] = [];
    const realOutline: WallPrism[] = [];
    const removed: WallPrism[] = [];
    const holed: HoleVertex[] = [];
    for (const wall of plan.walls) {
      const fp = footprints.get(wall.id);
      if (!fp) continue;
      if (wall.demolish) {
        if (editingRemoved || (selKind === Selection.Wall && selId === wall.id)) removed.push(...wallPrisms(fp, { ...wall, height: wall.height }, []));
        continue;
      }
      if (!(wall.kind === 'existing' ? showReal : showPlanned) && wall.id !== selWall) continue;
      // Cutaway cuts every wall at waist height, like a doll's house.
      const height = this.display === Display.Cutaway ? Math.min(wall.height, CUTAWAY_IN) : wall.height;
      const shown = height === wall.height ? wall : { ...wall, height };
      const cuts = plan.cutouts.filter((c) => c.wallId === wall.id);
      if (wall.kind === 'existing' && cuts.length) {
        // Cut-outs, doors and windows all as holes through the fill.
        const holes: FacePoint[][] = cuts.map((c) => c.points);
        for (const o of plan.openings.filter((x) => x.wallId === wall.id)) {
          const u0 = o.offset - o.width / 2;
          const u1 = o.offset + o.width / 2;
          holes.push([{ u: u0, v: o.sill }, { u: u1, v: o.sill }, { u: u1, v: o.sill + o.height }, { u: u0, v: o.sill + o.height }]);
        }
        holed.push(...holedWallTriangles(fp, height, holes));
        realOutline.push(...wallPrisms(fp, shown, []));
        continue;
      }
      (wall.kind === 'existing' ? real : planned).push(...wallPrisms(fp, shown, plan.openings));
    }
    this.fill(this.planned, planned);
    let realN = 0;
    let plannedN = 0;
    for (const wall of plan.walls) {
      if (wall.demolish || !footprints.get(wall.id)) continue;
      const on = wall.id === selWall || (wall.kind === 'existing' ? showReal : showPlanned);
      if (on && wall.kind === 'existing') realN++;
      else if (on) plannedN++;
    }
    reportDrawn('realWalls', realN);
    reportDrawn('planWalls', plannedN);
    this.fill(this.real, real, realOutline);
    this.fillHoled(holed);
    const t = PLAN_SPACE;
    const edges = new BufferGeometry();
    edges.setAttribute('position', new BufferAttribute(prismEdges(removed, t), 3));
    this.removed.geometry.dispose();
    this.removed.geometry = edges;
    this.removed.visible = removed.length > 0;
    const cut = cutoutEdges(plan, t, editingCuts ? null : selKind === Selection.Cutout ? selId : '');
    const cutGeo = new BufferGeometry();
    cutGeo.setAttribute('position', new BufferAttribute(cut, 3));
    this.cutouts.geometry.dispose();
    this.cutouts.geometry = cutGeo;
    this.cutouts.visible = cut.length > 0;
    app.setValue(AppState, 'walls', plan.walls.length);
    app.setValue(AppState, 'canUndo', session.store.canUndo);
    app.setValue(AppState, 'canRedo', session.store.canRedo);
  }

  private fill(layer: Layer, prisms: WallPrism[], outlineOnly: WallPrism[] = []): void {
    const transform = PLAN_SPACE;
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(prismPositions(prisms, transform), 3));
    geo.computeVertexNormals();
    layer.mesh.geometry.dispose();
    layer.mesh.geometry = geo;
    layer.mesh.userData.has = prisms.length > 0;

    const edges = new BufferGeometry();
    edges.setAttribute('position', new BufferAttribute(prismEdges([...prisms, ...outlineOnly], transform), 3));
    layer.edges.geometry.dispose();
    layer.edges.geometry = edges;
    layer.edges.visible = prisms.length + outlineOnly.length > 0;
    this.applyRealFill();
  }

  private fillHoled(verts: HoleVertex[]): void {
    const transform = PLAN_SPACE;
    const pos = new Float32Array(verts.length * 3);
    verts.forEach((v, i) => {
      const w = planToWorld(transform, v.p);
      pos.set([w.x, v.h * INCH_M, w.z], i * 3);
    });
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(pos, 3));
    geo.computeVertexNormals();
    this.realHoled.geometry.dispose();
    this.realHoled.geometry = geo;
    this.realHoled.userData.has = verts.length > 0;
    this.applyRealFill();
  }

  /** Which wall fills show: planned always; real ones only on the flat page. */
  private applyRealFill(): void {
    if (this.planned) this.planned.mesh.visible = !!this.planned.mesh.userData.has;
    if (this.real) this.real.mesh.visible = !this.inXR && !!this.real.mesh.userData.has;
    if (this.realHoled) this.realHoled.visible = !this.inXR && !!this.realHoled.userData.has;
  }

  private applyDisplay(display: string): void {
    const wasCutaway = this.display === Display.Cutaway;
    this.display = display;
    if (wasCutaway !== (display === Display.Cutaway)) this.dirty = true;
    const ghost = display === Display.Ghost;
    for (const mat of [this.plannedMat, this.realMat, this.realHoled.material as MeshStandardMaterial]) {
      mat.transparent = ghost;
      // Light enough that standing inside a room doesn't fog the whole view.
      mat.opacity = ghost ? 0.16 : 1;
      mat.depthWrite = !ghost;
      mat.side = ghost || mat === this.realHoled.material ? DoubleSide : FrontSide;
      mat.needsUpdate = true;
    }
  }
}

/** Outline of every cut-out, on both faces of its wall, in room meters. */
/** Outlines of the cut-outs: all of them (only = null), the one with id `only`, or none (''). */
function cutoutEdges(plan: Plan, t: PlanTransform, only: string | null): Float32Array {
  const out: number[] = [];
  for (const c of plan.cutouts) {
    if (only !== null && c.id !== only) continue;
    const w = plan.walls.find((x) => x.id === c.wallId);
    if (!w || w.demolish) continue;
    const { a, b } = wallEnds(plan, w);
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const dx = (b.x - a.x) / len;
    const dy = (b.y - a.y) / len;
    for (const side of [-1, 1]) {
      const off = side * (w.thickness / 2 + 0.25);
      const at = (p: { u: number; v: number }) => {
        const q = planToWorld(t, { x: a.x + dx * p.u - dy * off, y: a.y + dy * p.u + dx * off });
        return [q.x, p.v * INCH_M, q.z];
      };
      for (let i = 0; i < c.points.length; i++) out.push(...at(c.points[i]!), ...at(c.points[(i + 1) % c.points.length]!));
    }
  }
  return new Float32Array(out);
}
