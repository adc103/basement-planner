import { ROOM_COLOR } from '../ui/room-colors.js';
import { say } from '../app/say.js';
import { RENDER_ORDER } from '../plan/surface-style.js';
import { feedback } from '../input/feedback.js';
import { registerSpatialTool, type ToolContext } from './tool-host.js';
import type { DimensionHUD } from '../ui/dimension-hud.js';
import { interaction } from '../input/interaction-router.js';
import {
  BufferAttribute,
  BufferGeometry,
  createSystem,
  InputComponent,
  LineBasicMaterial,
  LineDashedMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  RingGeometry,
  Vector3,
  type Entity,
  type Object3D,
} from '@iwsdk/core';
import { planSpace } from '../app/plan-space.js';
import { appContext } from '../app/context.js';
import { AppState, Selection, Tool } from '../app-state-component.js';
import { planToWorld, worldToPlan } from '../core/alignment.js';
import { dist, norm, perp, scale, add, sub, type Vec2 } from '../core/geom2d.js';
import { addWallBetween, clearSpan, nameNewRooms } from '../core/ops.js';
import { faceAt, findRoomFaces } from '../core/rooms.js';
import { prismPositions } from '../core/prismMesh.js';
import { reducedMotion } from '../ui/motion-preference.js';
import { SNAP_COLOR } from '../ui/snap-visuals.js';
import { CornerMotion, SnapMotion } from '../core/edit-motion.js';
import { defaultSnapOptions, primaryAxis, snap, type SnapResult } from '../core/snapping.js';
import { wallHint } from '../core/wall-run.js';
import { formatLength, INCH_M } from '../core/units.js';
import { RightSelectTracker } from '../input/right-select.js';
import { setPositions, reservePositions, updateDashDistances } from '../ui/dynamic-geometry.js';

const MAX_RAY_M = 15;
const GUIDE_REACH_M = 0.6;
const LABEL_HEIGHT_M = 0.9;

/**
 * Walls tool: aim the right hand or controller at the floor, pinch or pull the
 * trigger to place corners. Each new corner adds a wall from the last one.
 * Finish by placing the same corner twice, closing the loop on the first
 * corner, pressing B, or the menu's New run button.
 */
export class WallsToolSystem extends createSystem({
  app: { required: [AppState] },
}) {
  private readonly snapMotion = new SnapMotion();
  private readonly confirmation = new CornerMotion();
  private corner!: Mesh<RingGeometry, MeshBasicMaterial>;
  private ripple!: Mesh<RingGeometry, MeshBasicMaterial>;
  private cursor!: Mesh;
  private cursorMat!: MeshBasicMaterial;
  private band!: Mesh;
  /** Outline of the wall being drawn: shows where it stands without tinting the room. */
  private outline!: LineSegments;
  private guidePts: number[] = [];
  private outlinePos = new Float32Array(24);
  private guides!: LineSegments;
  private hud!: DimensionHUD;
  private labelPos = new Vector3();
  private select = new RightSelectTracker();

  private first: Vec2 | null = null;
  private last: Vec2 | null = null;
  private chain = 0;
  /** The last room these walls closed: Done opens it, to name it and pick its finishes. */
  private closedRoom = '';
  private run?: symbol;
  private readonly points: Vec2[] = [];
  private painted: SnapResult | null = null;
  private hint = '';
  private current: SnapResult | null = null;
  private pending: Vec2 | null = null;
  private lastRaw = new Vector3(Infinity, 0, 0);

  private origin = new Vector3();
  private dir = new Vector3();

  init(): void {
    this.cursorMat = new MeshBasicMaterial({
      color: SNAP_COLOR.free,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      transparent: true,
    });
    this.cursor = new Mesh(new RingGeometry(0.03, 0.045, 32), this.cursorMat);
    this.cursor.rotation.x = -Math.PI / 2;
    this.cursor.renderOrder = RENDER_ORDER.wallCursor;
    this.cursor.name = 'WallsCursor';
    this.addObject(this.cursor);

    // Fixed floor marks are separate from the moving aim ring. No ray targets.
    this.corner = this.floorMark('WallCorner', 0, .019);
    this.ripple = this.floorMark('WallConfirmation', .031, .037);

    this.band = new Mesh(
      new BufferGeometry(),
      new MeshBasicMaterial({ color: ROOM_COLOR.aligned, transparent: true, opacity: 0.14, depthWrite: false }),
    );
    this.band.name = 'WallsPreview';
    this.band.frustumCulled = false;
    reservePositions(this.band, 36);
    this.addObject(this.band);
    this.outline = new LineSegments(
      new BufferGeometry(),
      new LineBasicMaterial({ color: ROOM_COLOR.aligned, transparent: true, opacity: 0.95 }),
    );
    this.outline.name = 'WallsPreviewOutline';
    this.outline.frustumCulled = false;
    reservePositions(this.outline, 8);
    this.addObject(this.outline);

    this.guides = new LineSegments(
      new BufferGeometry(),
      new LineDashedMaterial({ color: ROOM_COLOR.neutral, dashSize: 0.05, gapSize: 0.03, depthTest: false, transparent: true }),
    );
    this.guides.name = 'WallsGuides';
    this.guides.frustumCulled = false;
    this.guides.renderOrder = RENDER_ORDER.wallGuide;
    reservePositions(this.guides, 128, true);
    this.addObject(this.guides);

    this.cleanupFuncs.push(
      registerSpatialTool(this.world, ['walls'], {
        id: 'walls',
        onUpdate: (ctx, dt) => this.onUpdate(ctx, dt),
        onExit: (ctx) => this.onExit(ctx),
      }),
    );
    this.cleanupFuncs.push(() => {
      this.corner.removeFromParent();
      this.ripple.removeFromParent();
      for (const o of [this.cursor, this.corner, this.ripple, this.band, this.outline, this.guides]) {
        o.geometry.dispose();
        (o.material as MeshBasicMaterial).dispose();
      }
    });
    this.hideAll();

    // Only this run's own undo/redo steps can move its drawing cursor.
    const store = appContext().session.store;
    const unsubscribe = store.subscribe((_plan, reason, source) => {
      this.current = null;
      if (reason === 'edit') return;
      const app = this.queries.app.entities.values().next().value;
      if (!app || !this.run || source !== this.run) return this.endChain(app);
      const next = this.chain + (reason === 'undo' ? -1 : 1);
      const point = this.points[next - 1];
      if (!point) return this.endChain(app);
      this.pending = null;
      this.chain = next;
      this.last = point;
      this.confirmCorner(point, false);
      app.setValue(AppState, 'chain', next);
      app.setValue(AppState, 'liveLengthIn', 0);
    });
    this.cleanupFuncs.push(unsubscribe);
  }

  private floorMark(name: string, inner: number, outer: number): Mesh<RingGeometry, MeshBasicMaterial> {
    const mark = new Mesh(new RingGeometry(inner, outer, 40), new MeshBasicMaterial({
      color: ROOM_COLOR.aligned, transparent: true, depthWrite: false, depthTest: false, toneMapped: false,
    }));
    mark.name = name;
    mark.rotation.x = -Math.PI / 2;
    mark.pointerEvents = 'none';
    mark.renderOrder = RENDER_ORDER.wallCursor + 1;
    planSpace.add(mark);
    return mark;
  }

  private confirmCorner(point: Vec2, closed: boolean): void {
    this.corner.position.set(point.x * INCH_M, .004, point.y * INCH_M);
    this.ripple.position.copy(this.corner.position);
    this.confirmation.accept(closed);
  }

  private addObject(obj: Object3D): Entity {
    return this.world.createTransformEntity(obj);
  }

  private onExit(ctx: ToolContext): void {
    this.snapMotion.reset();
    feedback.edge('snap', null);
    this.select.reset();
    this.pending = null;
    this.endChain(ctx.app);
    this.clearHint(ctx.app);
    ctx.app.setValue(AppState, 'finishRequested', false);
    this.hideAll();
    this.openClosedRoom(ctx.app);
  }

  /** Done after closing a room opens it, so its name, floor and ceiling are the next thing you see. */
  private openClosedRoom(app: Entity): void {
    const room = appContext().session.store.plan.rooms.find((r) => r.id === this.closedRoom);
    this.closedRoom = '';
    if (!room || app.getValue(AppState, 'tool') !== Tool.Select || app.getValue(AppState, 'selectedId')) return;
    app.setValue(AppState, 'selectedKind', Selection.Room);
    app.setValue(AppState, 'selectedId', room.id);
    say(app, `${room.name}: name it, then pick its floor and ceiling.`);
  }

  private onUpdate(ctx: ToolContext, dt: number): void {
    const { app, dimensionHud } = ctx;
    this.hud = dimensionHud;
    if (app.getValue(AppState, 'finishRequested')) {
      app.setValue(AppState, 'finishRequested', false);
      this.endChain(app, 'Finished. Pick a new start corner.');
    }
    if (this.input.xr.gamepads.right?.getButtonDown(InputComponent.B_Button)) {
      this.endChain(app, 'Finished. Pick a new start corner.');
    }

    if (interaction.roomPointerActive) this.aim();
    else this.current = null;

    const ev = this.select.update(this.input.xr, this.world.renderer.xr.getSession(), () => {
      this.pending = this.current ? { ...this.current.point } : null;
    });
    if (ev && !ev.pressedUi) this.place(app);

    const target = this.current && this.current.kind !== 'free' && this.current.kind !== 'grid'
      ? (this.current.targetId ?? this.current.kind) : null;
    feedback.edge('snap', target);
    const reduced = reducedMotion();
    const radius = reduced ? 1 : this.snapMotion.step(target, dt);
    if (this.cursor.scale.x !== radius) this.cursor.scale.setScalar(radius);
    this.confirmation.step(dt, reduced);
    this.corner.visible = interaction.roomPointerActive && this.confirmation.showPoint;
    this.ripple.visible = this.corner.visible && this.confirmation.opacity > 0;
    if (this.ripple.visible) {
      this.ripple.scale.setScalar(this.confirmation.radius);
      this.ripple.material.opacity = this.confirmation.opacity;
    }
    this.drawPreview(app);
  }

  /** Floor point under the right ray, snapped. Recomputed only when the ray moves. */
  private aim(): void {
    this.origin.copy(interaction.ray.origin);
    this.dir.copy(interaction.ray.direction);
    if (this.dir.y > -0.02) {
      this.current = null;
      return;
    }
    const t = -this.origin.y / this.dir.y;
    if (t <= 0 || t > MAX_RAY_M) {
      this.current = null;
      return;
    }
    const x = this.origin.x + this.dir.x * t;
    const z = this.origin.z + this.dir.z * t;
    if (this.current && Math.abs(x - this.lastRaw.x) < 0.002 && Math.abs(z - this.lastRaw.z) < 0.002) return;
    this.lastRaw.set(x, 0, z);

    const { session, transform } = appContext();
    const plan = session.store.plan;
    const raw = worldToPlan(transform, { x, z });
    // Wider snap radius when aiming far away: about 1.5 in per meter of reach.
    const tolerance = Math.max(2, (t / INCH_M) * 0.04);
    this.current = snap(plan, raw, {
      ...defaultSnapOptions,
      tolerance,
      from: this.last ?? undefined,
      axisAngle: primaryAxis(plan),
      drawThickness: plan.settings.wallThickness,
    });
  }

  private place(app: Entity): void {
    const p = this.pending;
    this.pending = null;
    if (!p) {
      say(app, 'Aim at the floor to place a corner.');
      return;
    }
    if (!this.last || !this.first) {
      this.confirmCorner(p, false);
      feedback.emit('tap');
      this.run = Symbol('wall run');
      this.points.push(p);
      this.current = null;
      this.first = p;
      this.last = p;
      this.chain = 1;
      app.setValue(AppState, 'chain', 1);
      say(app, 'Start placed. Pinch the next corner.', 'done');
      return;
    }
    if (dist(p, this.last) < 1) {
      this.endChain(app, this.chain === 1 ? 'Start cancelled. Pick a new corner.' : 'Finished. Pick a new start corner.');
      return;
    }
    const { store } = appContext().session;
    const settings = store.plan.settings;
    const from = this.last;
    const refused = store.blocked.count;
    const before = store.plan;
    let rooms: string[] = [];
    const id = store.edit('Add wall', (d) => {
      const wall = addWallBetween(d, from, p, { height: settings.wallHeight, thickness: settings.wallThickness });
      rooms = wall ? nameNewRooms(d, before) : [];
      return wall;
    }, this.run);
    if (!id) {
      say(app, store.blocked.count !== refused ? store.blocked.message : 'That wall already exists.');
      return;
    }
    feedback.emit('commit');
    const room = store.plan.rooms.find((r) => r.id === rooms.at(-1));
    const area = room && faceAt(findRoomFaces(store.plan), room.seed)?.areaSqFt;
    if (room) this.closedRoom = room.id;
    const closed = this.chain >= 2 && dist(p, this.first) < 0.5;
    if (closed) {
      this.endChain(app, room ? `${room.name} closed: ${area!.toFixed(0)} sq ft. Tap Done to name and finish it, or start another wall.` : 'Loop closed. Pick a new start corner.');
      this.confirmCorner(p, true);
      return;
    }
    this.last = p;
    this.confirmCorner(p, false);
    this.points.length = this.chain;
    this.points.push(p);
    this.chain += 1;
    app.setValue(AppState, 'chain', this.chain);
    const added = `${formatLength(clearSpan(appContext().session.store.plan, from, p))} wall added.`;
    if (room) return say(app, `${added} ${room.name} closed: ${area!.toFixed(0)} sq ft. Tap Done to name and finish it.`, 'done');
    say(app, `${added} Next corner, or pinch the same spot to finish.`);
  }

  private endChain(app?: Entity, message?: string): void {
    this.confirmation.reset();
    this.corner.visible = this.ripple.visible = false;
    this.run = undefined;
    this.points.length = 0;
    this.pending = null;
    this.first = null;
    this.last = null;
    this.chain = 0;
    this.current = null;
    this.lastRaw.set(Infinity, 0, 0);
    if (app) {
      app.setValue(AppState, 'chain', 0);
      app.setValue(AppState, 'liveLengthIn', 0);
      if (message) say(app, message);
    }
  }

  private drawPreview(app: Entity): void {
    const cur = this.current;
    // Pointing at a panel: no dot or preview on the floor behind it.
    if (!cur || !interaction.roomPointerActive) {
      if (this.painted) this.clearHint(app);
      this.hideAll();
      return;
    }
    const { transform, session } = appContext();
    if (this.painted === cur) return;
    this.painted = cur;
    const w = planToWorld(transform, cur.point);
    this.cursor.position.set(w.x, 0.002, w.z);
    this.cursor.visible = true;
    this.cursorMat.color.setHex(SNAP_COLOR[cur.kind]);

    this.drawGuides(cur);

    const length = this.last ? dist(this.last, cur.point) : 0;
    const span = this.last && length >= 1 ? clearSpan(session.store.plan, this.last, cur.point) : 0;
    const closes = this.chain >= 3 && !!this.first && dist(cur.point, this.first) < 0.5;
    this.hint = wallHint(cur.kind, this.points[this.chain - 2], this.last, cur.point, span, closes);
    app.setValue(AppState, 'liveLengthIn', span);
    if (app.getValue(AppState, 'wallHint') !== this.hint) app.setValue(AppState, 'wallHint', this.hint);
    if (!this.last || length < 1) {
      this.band.visible = false;
      this.outline.visible = false;
      this.showLabel(w, 0.22);
      return;
    }
    const settings = session.store.plan.settings;
    const n = scale(perp(norm(sub(cur.point, this.last))), settings.wallThickness / 2);
    const poly = [add(this.last, n), add(cur.point, n), sub(cur.point, n), sub(this.last, n)];
    const positions = prismPositions([{ wallId: 'preview', poly, z0: 0, z1: settings.wallHeight }], transform);
    setPositions(this.band, positions);
    this.band.visible = true;
    // Its outline: floor line, top line and both ends.
    const a = planToWorld(transform, this.last);
    const b = planToWorld(transform, cur.point);
    const top = settings.wallHeight * INCH_M;
    const o = this.outlinePos;
    o.set([
      a.x,
      0.004,
      a.z,
      b.x,
      0.004,
      b.z,
      a.x,
      top,
      a.z,
      b.x,
      top,
      b.z,
      a.x,
      0.004,
      a.z,
      a.x,
      top,
      a.z,
      b.x,
      0.004,
      b.z,
      b.x,
      top,
      b.z,
    ]);
    setPositions(this.outline, o);
    this.outline.visible = true;

    const mid = planToWorld(transform, { x: (this.last.x + cur.point.x) / 2, y: (this.last.y + cur.point.y) / 2 });
    // Face to face where it runs into real walls: the length you would frame.
    this.showLabel(mid, LABEL_HEIGHT_M);
  }

  private drawGuides(cur: SnapResult): void {
    if (!cur.guides.length) {
      this.guides.visible = false;
      return;
    }
    const { transform } = appContext();
    const reach = GUIDE_REACH_M / INCH_M;
    const pts = this.guidePts;
    pts.length = 0;
    for (const g of cur.guides) {
      const d = norm(g.line.d);
      if (!Number.isFinite(d.x) || !Number.isFinite(d.y)) continue;
      const toward = sub(cur.point, g.origin);
      const sign = d.x * toward.x + d.y * toward.y >= 0 ? 1 : -1;
      const end = add(cur.point, scale(d, sign * reach));
      const a = planToWorld(transform, g.origin);
      const b = planToWorld(transform, end);
      pts.push(a.x, 0.003, a.z, b.x, 0.003, b.z);
    }
    setPositions(this.guides, pts);
    updateDashDistances(this.guides);
    this.guides.visible = true;
  }

  private clearHint(app: Entity): void {
    this.painted = null;
    this.hint = '';
    app.setValue(AppState, 'wallHint', '');
    app.setValue(AppState, 'liveLengthIn', 0);
  }

  private showLabel(at: { x: number; z: number }, height: number): void {
    if (!this.hint) {
      this.hud?.clearFrom(0);
      return;
    }
    this.hud.show(0, this.hint, this.labelPos.set(at.x, height, at.z));
    this.hud.clearFrom(1);
  }

  private hideAll(): void {
    this.corner.visible = this.ripple.visible = false;
    this.cursor.visible = false;
    this.band.visible = false;
    this.outline.visible = false;
    this.guides.visible = false;
    this.hud?.clearFrom(0);
  }
}
