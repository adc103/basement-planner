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
  type Entity,
} from '@iwsdk/core';
import { createEmptyPlan } from '../core/plan.js';
import { demoPlan, fixtureWallsPlan } from '../app/demo-plan.js';
import { prismEdges, prismPositions } from '../core/prismMesh.js';
import { computeFootprints, wallPrisms, type WallPrism } from '../core/wallGeometry.js';
import { appContext } from '../app/context.js';
import { AppState, Display } from '../app-state-component.js';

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
  private dirty = true;
  private display: string | null = null;
  private lastTransform = '';

  init(): void {
    this.plannedMat = new MeshStandardMaterial({ color: 0xe9e4da, roughness: 0.9, metalness: 0 });
    this.realMat = new MeshStandardMaterial({ color: 0x9aa3ad, roughness: 0.9, metalness: 0 });
    this.edgeMat = new LineBasicMaterial({ color: 0x1f2937, transparent: true, opacity: 0.9 });
    this.planned = this.makeLayer('PlannedWalls', this.plannedMat);
    this.real = this.makeLayer('RealWalls', this.realMat);
    this.removed = new LineSegments(new BufferGeometry(), new LineBasicMaterial({ color: 0xdc2626, transparent: true, opacity: 0.85 }));
    this.removed.name = 'RemovedWallsEdges';
    this.removed.renderOrder = -9;
    this.removed.frustumCulled = false;
    this.world.createTransformEntity(this.removed);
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
    const meshEntity: Entity = this.world.createTransformEntity(mesh);
    const edgeEntity: Entity = this.world.createTransformEntity(edges);
    meshEntity.object3D!.frustumCulled = false;
    edgeEntity.object3D!.frustumCulled = false;
    // Ghost walls are transparent; draw them before UI panels so a wall behind
    // the menu never blends over its text.
    mesh.renderOrder = -10;
    edges.renderOrder = -9;
    return { mesh, edges };
  }

  update(): void {
    const app = this.queries.app.entities.values().next().value;
    if (!app) return;
    if (app.getValue(AppState, 'resetRequested')) {
      app.setValue(AppState, 'resetRequested', false);
      appContext().session.store.load(createEmptyPlan());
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

    const { transform, session } = appContext();
    const tKey = `${transform.theta},${transform.tx},${transform.tz}`;
    if (tKey !== this.lastTransform) {
      this.lastTransform = tKey;
      this.dirty = true;
    }
    if (!this.dirty) return;
    this.dirty = false;

    const plan = session.store.plan;
    const footprints = computeFootprints(plan);
    const planned: WallPrism[] = [];
    const real: WallPrism[] = [];
    const removed: WallPrism[] = [];
    for (const wall of plan.walls) {
      const fp = footprints.get(wall.id);
      if (!fp) continue;
      if (wall.demolish) {
        removed.push(...wallPrisms(fp, { ...wall, height: wall.height }, []));
        continue;
      }
      // A half wall stands only to its cut; cutaway cuts every wall at waist height, like a doll's house.
      let height = Math.min(wall.height, wall.cutHeight ?? wall.height);
      if (this.display === Display.Cutaway) height = Math.min(height, CUTAWAY_IN);
      const shown = height === wall.height ? wall : { ...wall, height };
      (wall.kind === 'existing' ? real : planned).push(...wallPrisms(fp, shown, plan.openings));
    }
    this.fill(this.planned, planned);
    this.fill(this.real, real);
    const { transform: t } = appContext();
    const edges = new BufferGeometry();
    edges.setAttribute('position', new BufferAttribute(prismEdges(removed, t), 3));
    this.removed.geometry.dispose();
    this.removed.geometry = edges;
    this.removed.visible = removed.length > 0;
    app.setValue(AppState, 'walls', plan.walls.length);
    app.setValue(AppState, 'canUndo', session.store.canUndo);
    app.setValue(AppState, 'canRedo', session.store.canRedo);
  }

  private fill(layer: Layer, prisms: WallPrism[]): void {
    const { transform } = appContext();
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(prismPositions(prisms, transform), 3));
    geo.computeVertexNormals();
    layer.mesh.geometry.dispose();
    layer.mesh.geometry = geo;
    layer.mesh.visible = prisms.length > 0;

    const edges = new BufferGeometry();
    edges.setAttribute('position', new BufferAttribute(prismEdges(prisms, transform), 3));
    layer.edges.geometry.dispose();
    layer.edges.geometry = edges;
    layer.edges.visible = prisms.length > 0;
  }

  private applyDisplay(display: string): void {
    const wasCutaway = this.display === Display.Cutaway;
    this.display = display;
    if (wasCutaway !== (display === Display.Cutaway)) this.dirty = true;
    const ghost = display === Display.Ghost;
    for (const mat of [this.plannedMat, this.realMat]) {
      mat.transparent = ghost;
      // Light enough that standing inside a room doesn't fog the whole view.
      mat.opacity = ghost ? 0.16 : 1;
      mat.depthWrite = !ghost;
      mat.side = ghost ? DoubleSide : FrontSide;
      mat.needsUpdate = true;
    }
  }
}
