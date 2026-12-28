import { ProceduralMaterialCache, applyPhysicalUV } from './procedural-materials.js';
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
  ShapeUtils,
  Vector2,
} from '@iwsdk/core';
import { PLAN_SPACE, planSpace, planSpaceEntity } from '../app/plan-space.js';
import { planToWorld } from '../core/alignment.js';
import { ceilingFor, gridSegments, soffitsIn } from '../core/ceiling.js';
import { ceilingLook, type Look } from '../core/finishes.js';
import type { CustomMaterial } from '../core/materials.js';
import { prismEdges, prismPositions } from '../core/prismMesh.js';
import { resolveRooms } from '../core/rooms.js';
import { primaryAxis } from '../core/snapping.js';
import { INCH_M } from '../core/units.js';
import type { WallPrism } from '../core/wallGeometry.js';
import { appContext } from '../app/context.js';
import { AppState, Display, tourView, Selection } from '../app-state-component.js';
import { layerShown, reportDrawn, selectedOf } from '../app/show-layers.js';

/** A plain color, with no boards or joints to draw. */
const isPaint = (m: CustomMaterial): boolean => m.pattern === 'drywall' || m.pattern === 'solid';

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
  private readonly customMaterials = new ProceduralMaterialCache();
  private readonly customCeilings: { entity: Entity; open: boolean }[] = [];
  private immersive = false;

  /** A selected soffit keeps the ceilings shown while it is edited. */
  private soffitSelected(app: Entity, plan: Plan): boolean {
    const id = selectedOf(app, Selection.Fixture);
    return id !== '' && plan.fixtures.some((f) => f.id === id && f.category === 'soffit');
  }
  private display = '';
  /** One entity per painted room: a sheet just under the joist line, depth-occluded. */
  private paintEntities: Entity[] = [];
  private paintMats = new Map<string, MeshBasicMaterial>();

  init(): void {
    this.ceilingMat = new MeshStandardMaterial({ color: 0xf4f1ea, roughness: 0.95, metalness: 0 });
    this.soffitMat = new MeshStandardMaterial({ color: 0xd9d2f2, roughness: 0.9, metalness: 0 });
    this.ceilings = this.mesh('Ceilings', this.ceilingMat);
    this.soffits = this.mesh('Soffits', this.soffitMat);
    this.lines = new LineSegments(
      new BufferGeometry(),
      new LineBasicMaterial({ color: 0x6b6f76, transparent: true, opacity: 0.8 }),
    );
    this.lines.name = 'CeilingLines';
    this.lines.frustumCulled = false;
    this.lines.renderOrder = RENDER_ORDER.ceilingEdges;
    planSpace.add(this.lines); // built in plan space
    this.cleanupFuncs.push(() => {
      this.clearPaint();
      this.clearCustom();
      this.customMaterials.dispose();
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
    const display = tourView(app) ? Display.Solid : app.getValue(AppState, 'display') ?? Display.Ghost;
    const immersive = this.world.visibilityState.peek() !== VisibilityState.NonImmersive;
    const style = resolveDisplayStyle(display, immersive),
      styleChanged = display !== this.display || immersive !== this.immersive;
    this.immersive = immersive;
    if (styleChanged) {
      this.display = display;
      const ghost = style.ghost;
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
    const { session } = appContext(),
      review = session.review;
    const preview =
      review.isCurrent(session.store.plan) && review.previewCompareMode === 'after' && review.changedCeilings.size > 0;
    const shown =
      style.ceilingsVisible && (layerShown(app, 'ceilings') || preview || this.soffitSelected(app, session.store.plan));
    for (const entry of this.customCeilings)
      if (entry.entity.object3D) entry.entity.object3D.visible = style.ceilingsVisible && (entry.open || shown);
    this.ceilings.visible = shown;
    this.soffits.visible = shown;
    this.lines.visible = shown;
    reportDrawn('ceilings', shown ? 1 : 0);
    const transform = PLAN_SPACE; // built in plan space; planSpace adds the room pose
    const plan = session.displayPlan;
    if (this.plan === plan && !styleChanged) return;
    this.plan = plan;
    this.clearCustom();
    this.customMaterials.sync(plan.materials);
    const slabs: WallPrism[] = [];
    const grid: number[] = [];
    /** Boxes around ducts under a finished drywall ceiling: finished to match it. */
    const boxed = new Map<string, Look>();
    const axis = primaryAxis(plan);
    for (const { room, face } of resolveRooms(plan)) {
      if (!face) continue;
      const c = ceilingFor(plan, room, face.outline);
      const look = ceilingLook(plan, room);
      if (look && c.type === 'drywall') for (const s of soffitsIn(plan, face.outline)) boxed.set(s.id, look);
      // Paint on open joists is its own see-through sheet (drawPaint).
      if (look && c.height !== null && !(c.type === 'open' && isPaint(look.material))) {
        const { id, material: definition } = look;
        const open = c.type === 'open',
          height = open ? (c.lowest ?? c.height) - 1 : c.height;
        const outline = face.inner.map((p) => new Vector2(p.x, p.y)),
          holes = face.holes.map((h) => h.map((p) => new Vector2(p.x, p.y)));
        const points = outline.concat(...holes),
          positions: number[] = [];
        for (const tri of ShapeUtils.triangulateShape(outline, holes))
          for (const i of tri) {
            const p = points[i];
            positions.push(p.x * INCH_M, height * INCH_M, p.y * INCH_M);
          }
        const geo = new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
        geo.computeVertexNormals();
        applyPhysicalUV(geo, definition);
        const ghost = !open && style.ghost;
        const mat = this.customMaterials.get(
          id,
          definition,
          open ? 'open-ceiling' : ghost ? 'ghost-ceiling' : 'solid-ceiling',
          {
            transparent: open || ghost,
            opacity: open ? 0.82 : ghost ? style.ceilingOpacity : 1,
            depthWrite: !open && !ghost,
            side: DoubleSide,
          },
        );
        const mesh = new Mesh(geo, mat);
        mesh.name = 'CustomCeilingMaterial:' + room.id;
        mesh.visible = style.ceilingsVisible && (open || shown);
        mesh.renderOrder = open ? RENDER_ORDER.ceilingPaint : RENDER_ORDER.ceilings;
        const entity = this.world.createTransformEntity(mesh, { parent: planSpaceEntity(this.world as never) });
        entity.addComponent(DepthOccludable, { mode: OcclusionShadersMode.MinMaxSoftOcclusion });
        this.customCeilings.push({ entity, open });
      }
      if (c.type === 'open' || c.height === null) continue;
      if (!look) slabs.push({ wallId: room.id, poly: face.inner, z0: c.height, z1: c.height + SLAB_IN });
      // Panel finishes have their own joints.
      if (c.type === 'drop' && look?.material.pattern !== 'tile') {
        const y = (c.height - 0.05) * INCH_M;
        for (const [a, b] of gridSegments(face.inner, axis)) {
          const wa = planToWorld(transform, a);
          const wb = planToWorld(transform, b);
          grid.push(wa.x, y, wa.z, wb.x, y, wb.z);
        }
      }
    }
    const boxes: WallPrism[] = fixtureSoffits(plan).map((s) => ({
      wallId: s.id,
      poly: s.poly,
      z0: s.bottom,
      z1: fixtureTop(
        plan,
        plan.fixtures.find((f) => f.id === s.id)!,
      ),
    }));
    this.fill(this.ceilings, prismPositions(slabs, transform));
    const builtinBoxes: WallPrism[] = [];
    for (const box of boxes) {
      const own = plan.fixtures.find((f) => f.id === box.wallId)?.materialId;
      const look = own && plan.materials[own] ? { id: own, material: plan.materials[own] } : boxed.get(box.wallId);
      if (!look) {
        builtinBoxes.push(box);
        continue;
      }
      const { id, material: definition } = look;
      const geo = new BufferGeometry().setAttribute(
        'position',
        new BufferAttribute(prismPositions([box], transform), 3),
      );
      geo.computeVertexNormals();
      applyPhysicalUV(geo, definition, 'box');
      const ghost = style.ghost,
        mat = this.customMaterials.get(id, definition, ghost ? 'ghost-ceiling' : 'solid-ceiling', {
          transparent: ghost,
          opacity: ghost ? style.ceilingOpacity : 1,
          depthWrite: !ghost,
          side: DoubleSide,
        });
      const mesh = new Mesh(geo, mat);
      mesh.name = 'CustomSoffitMaterial:' + box.wallId;
      mesh.visible = shown;
      mesh.renderOrder = RENDER_ORDER.ceilings;
      const entity = this.world.createTransformEntity(mesh, { parent: planSpaceEntity(this.world as never) });
      entity.addComponent(DepthOccludable, { mode: OcclusionShadersMode.MinMaxSoftOcclusion });
      this.customCeilings.push({ entity, open: false });
    }
    this.fill(this.soffits, prismPositions(builtinBoxes, transform));
    const edges = [...prismEdges(boxes, transform), ...grid];
    this.lines.geometry.dispose();
    this.lines.geometry = new BufferGeometry().setAttribute(
      'position',
      new BufferAttribute(new Float32Array(edges), 3),
    );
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
  private drawPaint(
    plan: Parameters<typeof ceilingFor>[0],
    transform: ReturnType<typeof appContext>['transform'],
  ): void {
    this.clearPaint();
    for (const { room, face } of resolveRooms(plan)) {
      const look = ceilingLook(plan, room);
      if (!face || !look || !isPaint(look.material)) continue;
      const c = ceilingFor(plan, room, face.outline);
      if (c.type !== 'open' || c.lowest === null) continue;
      const sheet: WallPrism = { wallId: room.id, poly: face.inner, z0: c.lowest - 1, z1: c.lowest - 1 };
      const geo = new BufferGeometry();
      geo.setAttribute('position', new BufferAttribute(prismPositions([sheet], transform), 3));
      const mesh = new Mesh(geo, this.paintMat(look.material.baseColor));
      mesh.name = `Paint:${room.name}`;
      mesh.frustumCulled = false;
      mesh.renderOrder = RENDER_ORDER.ceilingPaint;
      const e = this.world.createTransformEntity(mesh, { parent: planSpaceEntity(this.world as never) });
      e.addComponent(DepthOccludable, { mode: OcclusionShadersMode.HardOcclusion });
      this.paintEntities.push(e);
    }
  }

  private clearCustom(): void {
    for (const { entity } of this.customCeilings) {
      const mesh = entity.object3D;
      if (entity.hasComponent(DepthOccludable)) entity.removeComponent(DepthOccludable);
      entity.dispose({ disposeResources: false });
      if (mesh instanceof Mesh) mesh.geometry.dispose();
    }
    this.customCeilings.length = 0;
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

  private paintMat(color: string): MeshBasicMaterial {
    let m = this.paintMats.get(color);
    if (!m) {
      m = new MeshBasicMaterial({ color, transparent: true, opacity: 0.74, side: DoubleSide, depthWrite: false });
      this.paintMats.set(color, m);
    }
    return m;
  }

  private fill(mesh: Mesh, positions: Float32Array): void {
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(positions, 3));
    geo.computeVertexNormals();
    mesh.geometry.dispose();
    mesh.geometry = geo;
    mesh.visible = positions.length > 0 && resolveDisplayStyle(this.display, true).ceilingsVisible; // update() applies View > Show next
  }
}
