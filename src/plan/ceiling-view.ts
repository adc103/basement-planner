import { RENDER_ORDER, resolveDisplayStyle } from './surface-style.js';
import type { Plan } from '../core/plan.js';
import { fixtureSoffits, fixtureTop } from '../core/fixtures.js';
import {
  BufferAttribute,
  DepthOccludable,
  MeshBasicMaterial,
  OcclusionShadersMode,
  type Entity,
  BufferGeometry,
  createSystem,
  VisibilityState,
  DoubleSide,
  FrontSide,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshStandardMaterial,
} from '@iwsdk/core';
import { PLAN_SPACE, planSpace, planSpaceEntity } from '../app/plan-space.js';
import { planToWorld } from '../core/alignment.js';
import { ceilingFor, gridSegments } from '../core/ceiling.js';
import { prismEdges, prismPositions } from '../core/prismMesh.js';
import { resolveRooms } from '../core/rooms.js';
import { primaryAxis } from '../core/snapping.js';
import { INCH_M } from '../core/units.js';
import type { WallPrism } from '../core/wallGeometry.js';
import { appContext } from '../app/context.js';
import { AppState, Display, Selection } from '../app-state-component.js';
import { layerShown, reportDrawn, selectedOf } from '../app/show-layers.js';

/** Drywall and drop-tile thickness as drawn, inches. */
const SLAB_IN = 0.75;

/**
 * Draws what the ceilings will be: each room's drywall or drop ceiling at its
 * finished height (open ceilings draw nothing: they are the real joists), the
 * drop ceiling's grid, and soffit boxes around the ducts and beams that were
 * pointed out. Follows the wall display: see-through, solid, or hidden in
 * cutaway so you can look down into rooms.
 */
export class CeilingViewSystem extends createSystem({
  app: { required: [AppState] },
}) {
  private ceilings!: Mesh;
  private soffits!: Mesh;
  private lines!: LineSegments<BufferGeometry, LineBasicMaterial>;
  private ceilingMat!: MeshStandardMaterial;
  private soffitMat!: MeshStandardMaterial;
  private plan?: Plan;
  private display = '';
  /** One entity per painted room: a sheet just under the joist line, depth-occluded. */
  private paintEntities: Entity[] = [];
  private paintMats = new Map<string, MeshBasicMaterial>();

  init(): void {
    this.ceilingMat = new MeshStandardMaterial({ color: 0xf4f1ea, roughness: 0.95, metalness: 0 });
    this.soffitMat = new MeshStandardMaterial({ color: 0xd9d2f2, roughness: 0.9, metalness: 0 });
    this.ceilings = this.mesh('Ceilings', this.ceilingMat);
    this.soffits = this.mesh('Soffits', this.soffitMat);
    this.lines = new LineSegments(new BufferGeometry(), new LineBasicMaterial({ color: 0x6b6f76, transparent: true, opacity: 0.8 }));
    this.lines.name = 'CeilingLines';
    this.lines.frustumCulled = false;
    this.lines.renderOrder = RENDER_ORDER.ceilingEdges;
    planSpace.add(this.lines); // built in plan space
    this.cleanupFuncs.push(() => {
      this.clearPaint();
      for (const object of [this.ceilings, this.soffits, this.lines]) {
        object.removeFromParent();
        object.geometry.dispose();
      }
      this.ceilingMat.dispose();
      this.soffitMat.dispose();
      this.lines.material.dispose();
      for (const mat of this.paintMats.values()) mat.dispose();
      this.paintMats.clear();
    });
  }

  private mesh(name: string, mat: MeshStandardMaterial): Mesh {
    const m = new Mesh(new BufferGeometry(), mat);
    m.name = name;
    m.frustumCulled = false;
    m.renderOrder = RENDER_ORDER.ceilings;
    planSpace.add(m);
    return m;
  }

  update(): void {
    const app = this.queries.app.entities.values().next().value;
    if (!app) return;
    const display = app.getValue(AppState, 'display') ?? Display.Ghost;
    const style=resolveDisplayStyle(display,this.world.visibilityState.peek()!==VisibilityState.NonImmersive);
    if (display !== this.display) {
      this.display = display;
      const ghost=style.ghost;
      for (const mat of [this.ceilingMat, this.soffitMat]) {
        mat.transparent = ghost;
        mat.opacity = style.ceilingOpacity;
        mat.depthWrite = style.plannedDepthWrite;
        mat.side = ghost ? DoubleSide : FrontSide;
        mat.needsUpdate = true;
      }
    }
    // Cutaway looks down into rooms: no ceilings in the way. View > Show can
    // hide them; they come back with a ceiling tool or a selected soffit.
    const shown = style.ceilingsVisible && (layerShown(app, 'ceilings') || selectedOf(app, Selection.Soffit) !== '');
    this.ceilings.visible = shown;
    this.soffits.visible = shown;
    this.lines.visible = shown;
    reportDrawn('ceilings', shown ? 1 : 0);
    const { session } = appContext();
    const transform = PLAN_SPACE; // built in plan space; planSpace adds the room pose
    const plan = session.review.effectivePlan(session.store.plan);
    if (this.plan === plan) return;
    this.plan = plan;
    const slabs: WallPrism[] = [];
    const grid: number[] = [];
    const axis = primaryAxis(plan);
    for (const { room, face } of resolveRooms(plan)) {
      if (!face) continue;
      const c = ceilingFor(plan, room, face.outline);
      if (c.type === 'open' || c.height === null) continue;
      slabs.push({ wallId: room.id, poly: face.inner, z0: c.height, z1: c.height + SLAB_IN });
      if (c.type === 'drop') {
        const y = (c.height - 0.05) * INCH_M;
        for (const [a, b] of gridSegments(face.inner, axis)) {
          const wa = planToWorld(transform, a);
          const wb = planToWorld(transform, b);
          grid.push(wa.x, y, wa.z, wb.x, y, wb.z);
        }
      }
    }
    const boxes: WallPrism[] = fixtureSoffits(plan).map((s) => ({ wallId: s.id, poly: s.poly, z0: s.bottom, z1: fixtureTop(plan, plan.fixtures.find((f) => f.id === s.id)!) }));
    this.fill(this.ceilings, prismPositions(slabs, transform));
    this.fill(this.soffits, prismPositions(boxes, transform));
    const edges = [...prismEdges(boxes, transform), ...grid];
    this.lines.geometry.dispose();
    this.lines.geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(edges), 3));
    this.drawPaint(plan, transform);
    app.setValue(AppState, 'soffits', fixtureSoffits(plan).length);
    app.setValue(AppState, 'joistHeightIn', plan.settings.joistHeight ?? 0);
  }

  /**
   * Paint preview for open joists. A colored sheet sits 1 in below the lowest
   * thing overhead in the room (the joists, or a duct under them), and is
   * depth-occluded: wherever the real room is nearer than the sheet (walls,
   * anything below the line) it vanishes, so color only shows where real
   * surfaces are above the line: the joists, the subfloor between them and the
   * ducts up there. It is see-through, so their real shading still shows.
   */
  private drawPaint(plan: Parameters<typeof ceilingFor>[0], transform: ReturnType<typeof appContext>['transform']): void {
    this.clearPaint();
    for (const { room, face } of resolveRooms(plan)) {
      if (!face || !room.ceilingPaint) continue;
      const c = ceilingFor(plan, room, face.outline);
      if (c.type !== 'open' || c.lowest === null) continue;
      const sheet: WallPrism = { wallId: room.id, poly: face.inner, z0: c.lowest - 1, z1: c.lowest - 1 };
      const geo = new BufferGeometry();
      geo.setAttribute('position', new BufferAttribute(prismPositions([sheet], transform), 3));
      const mesh = new Mesh(geo, this.paintMat(room.ceilingPaint));
      mesh.name = `Paint:${room.name}`;
      mesh.frustumCulled = false;
      mesh.renderOrder = RENDER_ORDER.ceilingPaint;
      const e = this.world.createTransformEntity(mesh, { parent: planSpaceEntity(this.world as never) });
      e.addComponent(DepthOccludable, { mode: OcclusionShadersMode.HardOcclusion });
      this.paintEntities.push(e);
    }
  }

  private clearPaint(): void {
    for (const entity of this.paintEntities) {
      const mesh = entity.object3D;
      // The paint variants share a material. Release just this sheet's geometry.
      entity.dispose({ disposeResources: false });
      if (mesh instanceof Mesh) mesh.geometry.dispose();
    }
    this.paintEntities.length = 0;
  }

  private paintMat(paint: string): MeshBasicMaterial {
    let m = this.paintMats.get(paint);
    if (!m) {
      const look = { black: [0x151515, 0.7], white: [0xf3f1ea, 0.72], gray: [0x707274, 0.78] }[paint as 'black'] ?? [0x151515, 0.8];
      m = new MeshBasicMaterial({ color: look[0], transparent: true, opacity: look[1], side: DoubleSide, depthWrite: false });
      this.paintMats.set(paint, m);
    }
    return m;
  }

  private fill(mesh: Mesh, positions: Float32Array): void {
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(positions, 3));
    geo.computeVertexNormals();
    mesh.geometry.dispose();
    mesh.geometry = geo;
    mesh.visible = positions.length > 0 && resolveDisplayStyle(this.display,true).ceilingsVisible; // update() applies View > Show next
  }
}
