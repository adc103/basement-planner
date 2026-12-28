import { ROOM_COLOR } from '../ui/room-colors.js';
import { say } from '../app/say.js';
import { editTarget } from '../app/edit-target.js';
import { RENDER_ORDER } from '../plan/surface-style.js';
import { feedback } from '../input/feedback.js';
import { registerSpatialTool, type ToolContext } from './tool-host.js';
import type { DimensionHUD } from '../ui/dimension-hud.js';
import {
  BufferGeometry,
  createSystem,
  Group,
  InputComponent,
  LineBasicMaterial,
  LineDashedMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  RingGeometry,
  Vector3,
  type Entity,
} from '@iwsdk/core';
import { appContext } from '../app/context.js';
import { AppState } from '../app-state-component.js';
import { planToWorld } from '../core/alignment.js';
import { addCutout, rectCutout, wallEnds } from '../core/ops.js';
import { pickWall, type Ray3 } from '../core/pick.js';
import type { Plan, Wall } from '../core/plan.js';
import { formatLength, INCH_M } from '../core/units.js';
import { snapFacePoint, type FacePoint, type FaceSnap } from '../core/wallFace.js';
import { RightSelectTracker } from '../input/right-select.js';
import { setPositions, reservePositions, updateDashDistances } from '../ui/dynamic-geometry.js';
import { interaction } from '../input/interaction-router.js';
import { previewStatus } from '../capture/preview-status.js';

/** Pinching this close to the first corner closes a free shape, inches. */
const CLOSE_IN = 3;
const COLOR = 0xf59e0b;
/** Ring colour on a planned wall: a cut-out cannot go there. */
const NOT_HERE = ROOM_COLOR.remove;

/** The wall being drawn on, in room meters: node a, unit direction along it, and the face toward you. */
interface Face {
  wall: Wall;
  length: number;
  a: Vector3;
  dir: Vector3;
  /** Unit normal pointing at you, and how far the face is from the wall's middle, meters. */
  n: Vector3;
  out: number;
}

/**
 * Cut-out: draw a hole of any shape in a real wall, to see through it with the
 * photo scan (and to have it in the plan). Rectangle: pinch two opposite
 * corners. Any shape: pinch each corner, then pinch the first again (or press
 * B) to close it. Corners snap to the floor, the wall's top and ends, and
 * level or plumb with the corners already placed.
 */
export class CutoutToolSystem extends createSystem({
  app: { required: [AppState] },
}) {
  private select = new RightSelectTracker();
  private face: Face | null = null;
  private faceCache = {
    wall: null!,
    length: 0,
    a: new Vector3(),
    dir: new Vector3(),
    n: new Vector3(),
    out: 0,
  } as Face;
  private plannedCache = { at: new Vector3(), n: new Vector3() };
  private vertexA = new Vector3();
  private vertexB = new Vector3();
  private points: FacePoint[] = [];
  private outlinePts: number[] = [];
  private guidePts: number[] = [];
  private closingPts = new Float32Array(6);
  private current: FaceSnap | null = null;
  private pending: FaceSnap | null = null;
  /** The pointer is on the first corner: a pinch closes the shape. */
  private closing = false;
  private closingLine!: LineSegments;
  private root = new Group();
  private outline!: LineSegments;
  private guides!: LineSegments;
  private cursor!: Mesh;
  private hud!: DimensionHUD;
  private ray: Ray3 = { origin: { x: 0, y: 0, z: 0 }, dir: { x: 0, y: 0, z: -1 } };
  private o = new Vector3();
  private d = new Vector3();
  private tmp = new Vector3();
  /** Ray on a planned (not real) wall: where, and its facing, to show a "not here" ring. */
  private planned: { at: Vector3; n: Vector3 } | null = null;
  private plannedSaid = '';
  private plannedFrames = 0;

  init(): void {
    this.root.name = 'CutoutTool';
    this.outline = new LineSegments(
      new BufferGeometry(),
      new LineBasicMaterial({ color: COLOR, depthTest: false, transparent: true }),
    );
    this.guides = new LineSegments(
      new BufferGeometry(),
      new LineDashedMaterial({ color: ROOM_COLOR.neutral, dashSize: 0.05, gapSize: 0.03, depthTest: false, transparent: true }),
    );
    this.cursor = new Mesh(
      new RingGeometry(0.02, 0.032, 24),
      new MeshBasicMaterial({ color: COLOR, depthTest: false, transparent: true }),
    );
    // The edge that would close a free shape, faint until you are on the first corner.
    this.closingLine = new LineSegments(
      new BufferGeometry(),
      new LineDashedMaterial({
        color: COLOR,
        dashSize: 0.04,
        gapSize: 0.04,
        depthTest: false,
        transparent: true,
        opacity: 0.6,
      }),
    );
    reservePositions(this.outline, 520);
    reservePositions(this.guides, 8, true);
    reservePositions(this.closingLine, 2, true);
    for (const o of [this.outline, this.guides, this.cursor, this.closingLine]) {
      o.renderOrder = RENDER_ORDER.cutoutGuide;
      o.frustumCulled = false;
      this.root.add(o);
    }
    this.world.createTransformEntity(this.root);
    this.root.visible = false;
    this.cleanupFuncs.push(
      registerSpatialTool(this.world, ['cutout'], {
        id: 'cutout',
        onUpdate: (ctx) => this.onUpdate(ctx),
        onExit: (ctx) => this.onExit(ctx),
      }),
    );
    this.cleanupFuncs.push(() => {
      for (const o of [this.outline, this.guides, this.cursor, this.closingLine]) {
        o.geometry.dispose();
        (o.material as MeshBasicMaterial).dispose();
      }
    });
  }

  private onExit(ctx: ToolContext): void {
    this.reset();
    this.pending = this.current = null;
    this.planned = null;
    this.closing = false;
    feedback.edge('snap', null);
    this.select.reset();
    this.plannedSaid = '';
    this.plannedFrames = 0;
    ctx.app.setValue(AppState, 'finishRequested', false);
    this.root.visible = false;
    this.closingLine.visible = false;
  }

  private onUpdate(ctx: ToolContext): void {
    const { app, dimensionHud } = ctx;
    this.hud = dimensionHud;
    this.root.visible = true;
    const free = app.getValue(AppState, 'cutoutShape') === 'free';
    this.aim();
    feedback.edge('snap', this.current?.guides.length ? this.current.guides[0]!.axis : null);
    // Resting on a planned wall for a moment (not just sweeping past): say why nothing will happen.
    this.plannedFrames = this.planned ? this.plannedFrames + 1 : 0;
    const onPlanned = this.plannedFrames > 10 ? 'planned' : this.planned ? this.plannedSaid : '';
    if (onPlanned !== this.plannedSaid) {
      this.plannedSaid = onPlanned;
      if (onPlanned) say(app, 'That is a planned wall. Cut-outs go in real walls: trace or import them first.');
    }
    // Close a free shape from the B button or the menu's Finish.
    if (
      this.input.xr.gamepads.right?.getButtonDown(InputComponent.B_Button) ||
      app.getValue(AppState, 'finishRequested')
    ) {
      app.setValue(AppState, 'finishRequested', false);
      if (free && this.points.length >= 3) this.commit(app, this.points);
      else if (this.points.length) this.reset(app, 'Cut-out cancelled.');
    }
    const ev = this.select.update(this.input.xr, this.world.renderer.xr.getSession(), () => {
      this.pending = this.current;
    });
    if (ev && !ev.pressedUi) this.place(app, free);
    this.draw(free);
    this.root.visible = interaction.roomPointerActive;
    if (!interaction.roomPointerActive) this.hud.clearFrom(0);
  }

  /** Where the ray meets a real wall's face (or, once started, the same wall's plane). */
  private aim(): void {
    this.o.copy(interaction.ray.origin);
    this.d.copy(interaction.ray.direction);
    this.ray = interaction.ray;
    if (!interaction.roomPointerActive) {
      this.current = null;
      this.planned = null;
      return;
    }
    const plan = editTarget().plan;
    if (!this.points.length) {
      const real = { ...plan, walls: plan.walls.filter((w) => w.kind === 'existing' && !w.demolish) } as Plan;
      const hit = pickWall(real, appContext().transform, this.ray, 15);
      this.face = hit ? this.faceOf(plan, hit.wall) : null;
      this.planned = null;
      if (!hit) {
        // A planned wall under the ray: say why nothing will happen there.
        const any = pickWall(plan, appContext().transform, this.ray, 15);
        if (any) {
          const f = this.faceOf(plan, any.wall);
          this.plannedCache.at.copy(this.d).multiplyScalar(any.distance).add(this.o);
          this.plannedCache.n.copy(f.n);
          this.planned = this.plannedCache;
        }
      }
    }
    const f = this.face;
    if (!f) {
      this.current = null;
      return;
    }
    // Ray against the wall's middle plane.
    const denom = this.d.x * f.n.x + this.d.z * f.n.z;
    if (Math.abs(denom) < 1e-4) {
      this.current = null;
      return;
    }
    const t = ((f.a.x - this.o.x) * f.n.x + (f.a.z - this.o.z) * f.n.z) / denom;
    if (t <= 0 || t > 15) {
      this.current = null;
      return;
    }
    this.tmp.copy(this.d).multiplyScalar(t).add(this.o);
    const u = ((this.tmp.x - f.a.x) * f.dir.x + (this.tmp.z - f.a.z) * f.dir.z) / INCH_M;
    const v = this.tmp.y / INCH_M;
    // Snap reach grows with distance: about 1.5 in per meter, at least 1.5 in.
    const tol = Math.max(1.5, (t / INCH_M) * 0.04);
    this.current = snapFacePoint({ u, v }, { length: f.length, height: f.wall.height }, this.points, tol);
    // Near the first corner of a shape with 3 or more: it snaps onto it, to close.
    const first = this.points[0];
    this.closing = false;
    if (
      first &&
      this.points.length >= 3 &&
      Math.hypot(this.current.p.u - first.u, this.current.p.v - first.v) <= Math.max(CLOSE_IN, tol)
    ) {
      this.current = { p: { ...first }, guides: [] };
      this.closing = true;
    }
  }

  private faceOf(plan: Plan, wall: Wall): Face {
    const { transform } = appContext();
    const { a, b } = wallEnds(plan, wall);
    const wa = planToWorld(transform, a);
    const wb = planToWorld(transform, b);
    const dir = this.faceCache.dir.set(wb.x - wa.x, 0, wb.z - wa.z);
    const lenM = dir.length() || 1;
    dir.divideScalar(lenM);
    const n = this.faceCache.n.set(-dir.z, 0, dir.x);
    // Face the side you are on.
    if ((this.o.x - wa.x) * n.x + (this.o.z - wa.z) * n.z < 0) n.negate();
    const f = this.faceCache;
    f.wall = wall;
    f.length = lenM / INCH_M;
    f.a.set(wa.x, 0, wa.z);
    f.out = (wall.thickness / 2 + 0.3) * INCH_M;
    return f;
  }

  private place(app: Entity, free: boolean): void {
    const hit = this.pending;
    this.pending = null;
    if (!hit || !this.face) {
      say(app, this.points.length ? 'Point at the same wall.' : 'Point at a real wall (trace or import it first).');
      return;
    }
    const p = hit.p;
    if (!free) {
      if (!this.points.length) {
        this.points.push(p);
        return say(app, 'Now pinch the opposite corner.');
      }
      return this.commit(app, rectCutout(this.points[0]!, p));
    }
    const first = this.points[0];
    if (first && this.points.length >= 3 && (this.closing || Math.hypot(p.u - first.u, p.v - first.v) <= CLOSE_IN))
      return this.commit(app, this.points);
    if (this.points.length >= 256) return say(app, 'Close the cut-out before adding more corners.');
    this.points.push(p);
    say(
      app,
      this.points.length < 3
        ? 'Pinch the next corner.'
        : 'Next corner, or pinch the first corner again to close the shape.',
    );
  }

  private commit(app: Entity, points: FacePoint[]): void {
    const { session } = appContext();
    if (session.review.isCurrent(session.store.plan) && session.review.previewCompareMode === 'before') {
      this.reset(app, 'Switch to Show after before editing a cut-out.');
      return;
    }
    const wallId = this.face!.wall.id;
    const id = editTarget().edit('Cut-out', (d) => addCutout(d, wallId, points));
    if (id) feedback.emit('commit');
    // Saved in the plan now; what it shows (or what is still needed for that) follows.
    this.reset(app, id ? `Cut-out added. ${previewStatus(id)}` : 'Use a larger outline without crossing its edges.');
  }

  private reset(app?: Entity, message?: string): void {
    this.points.length = 0;
    this.face = null;
    if (app && message) say(app, message);
  }

  /** Corners so far, the edge to the pointer, guides and the size. */
  private draw(free: boolean): void {
    const f = this.face;
    const cur = this.current;
    this.cursor.visible = !!(f && cur);
    (this.cursor.material as MeshBasicMaterial).color.setHex(f ? COLOR : NOT_HERE);
    if (!f && this.planned && !this.points.length) {
      this.cursor.visible = true;
      this.cursor.scale.setScalar(1);
      this.cursor.position.copy(this.planned.at);
      this.cursor.lookAt(this.tmp.copy(this.planned.at).add(this.planned.n));
    }
    if (!f) {
      this.outline.visible = false;
      this.guides.visible = false;
      this.closingLine.visible = false;
      this.setLabel('', null);
      return;
    }
    const at = (p: FacePoint, out = f.out, target = this.vertexA) =>
      target.set(
        f.a.x + f.dir.x * p.u * INCH_M + f.n.x * out,
        p.v * INCH_M,
        f.a.z + f.dir.z * p.u * INCH_M + f.n.z * out,
      );
    if (cur) {
      this.cursor.position.copy(at(cur.p));
      this.cursor.lookAt(this.tmp.copy(this.cursor.position).add(f.n));
    }
    const shape =
      !free && this.points.length && cur
        ? rectCutout(this.points[0]!, cur.p)
        : [...this.points, ...(cur && this.points.length ? [cur.p] : [])];
    const pts = this.outlinePts;
    pts.length = 0;
    // A rectangle preview is closed; a free shape is open until you close it.
    const edges = !free && shape.length === 4 ? 4 : shape.length - 1;
    for (let i = 0; i < edges; i++) {
      const p = at(shape[i]!);
      const q = at(shape[(i + 1) % shape.length]!, f.out, this.vertexB);
      pts.push(p.x, p.y, p.z, q.x, q.y, q.z);
    }
    if (pts.length) {
      setPositions(this.outline, pts);
      this.outline.visible = true;
    } else this.outline.visible = false;
    // Free shape: show where it would close (pointer back to the first corner).
    if (free && cur && this.points.length >= 2 && !this.closing) {
      const p = at(cur.p);
      const q = at(this.points[0]!, f.out, this.vertexB);
      this.closingPts[0] = p.x;
      this.closingPts[1] = p.y;
      this.closingPts[2] = p.z;
      this.closingPts[3] = q.x;
      this.closingPts[4] = q.y;
      this.closingPts[5] = q.z;
      setPositions(this.closingLine, this.closingPts);
      updateDashDistances(this.closingLine);
      this.closingLine.visible = true;
    } else this.closingLine.visible = false;
    // On the first corner: a bigger ring says "pinch to close".
    this.cursor.scale.setScalar(this.closing ? 1.8 : 1);
    // Level and plumb guides across the wall where the pointer lined up.
    const g = this.guidePts;
    g.length = 0;
    for (const guide of cur?.guides ?? []) {
      const [p, q] =
        guide.axis === 'u'
          ? [at({ u: guide.at, v: 0 }), at({ u: guide.at, v: f.wall.height }, f.out, this.vertexB)]
          : [at({ u: 0, v: guide.at }), at({ u: f.length, v: guide.at }, f.out, this.vertexB)];
      g.push(p.x, p.y, p.z, q.x, q.y, q.z);
    }
    if (g.length) {
      setPositions(this.guides, g);
      updateDashDistances(this.guides);
      this.guides.visible = true;
    } else this.guides.visible = false;
    // Size of the rectangle, or the edge being drawn.
    const last = cur && this.points.length ? (free ? this.points[this.points.length - 1]! : this.points[0]!) : null;
    if (cur && last && this.closing) this.setLabel('Pinch to close', at({ u: cur.p.u, v: cur.p.v + 9 }, f.out + 0.02));
    else if (cur && last && Math.hypot(cur.p.u - last.u, cur.p.v - last.v) >= 1) {
      // Size once the pointer has moved off the corner (no "0 x 0").
      const text = free
        ? formatLength(Math.hypot(cur.p.u - last.u, cur.p.v - last.v))
        : `${formatLength(Math.abs(cur.p.u - last.u))} x ${formatLength(Math.abs(cur.p.v - last.v))}`;
      this.setLabel(text, at({ u: (cur.p.u + last.u) / 2, v: Math.max(cur.p.v, last.v) + 3 }, f.out + 0.02));
    } else this.setLabel('', null);
  }

  private setLabel(text: string, at: Vector3 | null): void {
    if (text && at) this.hud.show(0, text, at);
    else this.hud.clearFrom(0);
  }
}
