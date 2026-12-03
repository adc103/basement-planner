import {
  BufferAttribute,
  BufferGeometry,
  createSystem,
  Mesh,
  MeshBasicMaterial,
  Pressed,
  Quaternion,
  Vector3,
  VisibilityState,
  type Entity,
} from '@iwsdk/core';
import { appContext } from '../app/context.js';
import { AppState, Selection, Tool } from '../app-state-component.js';
import { worldToPlan } from '../core/alignment.js';
import { sub, type Vec2 } from '../core/geom2d.js';
import {
  addOpening,
  clampOpeningOffset,
  deleteOpening,
  deleteWall,
  mergeNode,
  moveNode,
  moveOpening,
  moveWall,
  openingOverlaps,
  wallEnds,
} from '../core/ops.js';
import { pickNode, pickWall, type NodePick, type Ray3, type WallPick } from '../core/pick.js';
import type { Opening } from '../core/plan.js';
import { prismPositions } from '../core/prismMesh.js';
import { defaultSnapOptions, primaryAxis, snap } from '../core/snapping.js';
import { formatLength } from '../core/units.js';
import { computeFootprints, footprintPoly, wallPrisms, type WallPrism } from '../core/wallGeometry.js';

const COLOR = { select: 0x38bdf8, delete: 0xef4444, door: 0x22c55e, blocked: 0xef4444 };
const DOOR_HEIGHT = 80;
/** A press that moves less than this is a click (select), not a drag. */
const DRAG_START_IN = 1;
/** Frames a press must be held (with no panel pressed) before it becomes a drag. */
const HOLD_FRAMES = 3;
/** Pressing a wall this close to one of its ends grabs that corner. */
const CORNER_GRAB_IN = 8;

type Drag =
  | { kind: 'node'; nodeId: string; moved: boolean }
  | { kind: 'wall'; wallId: string; start: Vec2; moved: boolean }
  | { kind: 'door'; openingId: string; wallId: string; moved: boolean };

/**
 * Doors, Select and Delete tools. All aim with the right ray at walls,
 * doors and corners:
 * - Doors: preview a door where the ray meets a wall; pinch to add it.
 * - Select: pinch a wall or door to select it; hold and move to drag a
 *   corner, slide a wall, or slide a door along its wall.
 * - Delete: pinch a wall or door to remove it.
 */
export class EditToolsSystem extends createSystem({
  app: { required: [AppState] },
  pressed: { required: [Pressed] },
}) {
  private highlight!: Mesh;
  private highlightMat!: MeshBasicMaterial;
  private ray: Ray3 = { origin: { x: 0, y: 0, z: 0 }, dir: { x: 0, y: 0, z: -1 } };
  private o = new Vector3();
  private q = new Quaternion();
  private d = new Vector3();
  private hoverKey = '';
  private wallHit: WallPick | null = null;
  private nodeHit: NodePick | null = null;
  /** What was under the ray when the press began; acted on at release or as a drag. */
  private armed: { wall: WallPick | null; node: NodePick | null } | null = null;
  private drag: Drag | null = null;
  private pressUi = false;
  private held = 0;

  init(): void {
    this.highlightMat = new MeshBasicMaterial({ color: COLOR.select, transparent: true, opacity: 0.45, depthWrite: false });
    this.highlight = new Mesh(new BufferGeometry(), this.highlightMat);
    this.highlight.name = 'EditHighlight';
    this.highlight.frustumCulled = false;
    this.highlight.renderOrder = 5;
    this.highlight.visible = false;
    this.world.createTransformEntity(this.highlight);
    // A changed plan can change what the highlight should show.
    const unsubscribe = appContext().session.store.subscribe(() => {
      this.hoverKey = '';
    });
    this.cleanupFuncs.push(unsubscribe);
  }

  update(): void {
    const app = this.queries.app.entities.values().next().value;
    if (!app) return;
    const tool = app.getValue(AppState, 'tool');
    const inXR = this.world.visibilityState.peek() !== VisibilityState.NonImmersive;
    if (!inXR || (tool !== Tool.Doors && tool !== Tool.Select && tool !== Tool.Delete)) {
      this.cancelDrag();
      this.setHighlight('', null);
      return;
    }

    this.updateRay();
    const { session, transform } = appContext();
    const plan = session.store.plan;
    if (!this.drag) {
      this.wallHit = pickWall(plan, transform, this.ray);
      this.nodeHit = tool === Tool.Select ? pickNode(plan, transform, this.ray) : null;
    }

    const sel = this.input.xr.getSelectState('right');
    const pressed = this.queries.pressed.entities.size > 0;
    if (sel.start) {
      this.pressUi = pressed;
      this.held = 0;
      this.armed = { wall: this.wallHit, node: this.nodeHit };
    }
    if (sel.active || sel.end) {
      if (pressed) this.pressUi = true;
      this.held += 1;
      // Holding (not a panel press) in Select starts a drag after a few frames.
      if (this.armed && !this.pressUi && tool === Tool.Select && sel.active && this.held >= HOLD_FRAMES) {
        this.beginDrag(this.armed);
        this.armed = null;
      }
    }
    if (this.drag && sel.active) this.continueDrag(app);
    if (sel.end) {
      if (this.drag) this.endDrag(app);
      else if (this.armed && !this.pressUi) this.click(app, tool, this.armed);
      this.armed = null;
    }

    this.drawHover(tool);
  }

  private updateRay(): void {
    const raySpace = this.player.raySpaces.right;
    raySpace.getWorldPosition(this.o);
    raySpace.getWorldQuaternion(this.q);
    this.d.set(0, 0, -1).applyQuaternion(this.q);
    this.ray.origin.x = this.o.x;
    this.ray.origin.y = this.o.y;
    this.ray.origin.z = this.o.z;
    this.ray.dir.x = this.d.x;
    this.ray.dir.y = this.d.y;
    this.ray.dir.z = this.d.z;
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

  private click(app: Entity, tool: string, at: { wall: WallPick | null; node: NodePick | null }): void {
    const { store } = appContext().session;
    const hit = at.wall;
    if (tool === Tool.Delete) {
      if (!hit) return this.say(app, 'Point at a wall or door to delete it.');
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

  /** The corner to grab: one the ray passes close to, or the end of a wall pressed near its end. */
  private cornerAt(at: { wall: WallPick | null; node: NodePick | null }): string | null {
    if (at.node && (!at.wall || at.node.distance <= at.wall.distance + 0.1)) return at.node.nodeId;
    const hit = at.wall;
    if (!hit || hit.opening) return null;
    if (hit.along <= CORNER_GRAB_IN) return hit.wall.a;
    if (hit.along >= hit.length - CORNER_GRAB_IN) return hit.wall.b;
    return null;
  }

  // --- Drags -----------------------------------------------------------------

  private beginDrag(at: { wall: WallPick | null; node: NodePick | null }): void {
    const { store } = appContext().session;
    // A corner wins over the wall it ends, a door over its wall.
    const corner = this.cornerAt(at);
    if (corner) {
      this.drag = { kind: 'node', nodeId: corner, moved: false };
      store.begin('Move corner');
      return;
    }
    if (at.wall?.opening) {
      this.drag = { kind: 'door', openingId: at.wall.opening.id, wallId: at.wall.wall.id, moved: false };
      store.begin('Move door');
      return;
    }
    const start = this.floorPoint();
    if (at.wall && start) {
      this.drag = { kind: 'wall', wallId: at.wall.wall.id, start, moved: false };
      store.begin('Move wall');
    }
  }

  private continueDrag(app: Entity): void {
    const drag = this.drag!;
    const { session, transform } = appContext();
    const { store } = session;
    const plan = store.plan;
    if (drag.kind === 'node') {
      const raw = this.floorPoint();
      if (!raw) return;
      const node = plan.nodes.find((n) => n.id === drag.nodeId);
      if (!node) return this.cancelDrag();
      const snapped = snap(plan, raw, {
        ...defaultSnapOptions,
        tolerance: 3,
        axisAngle: primaryAxis(plan),
        excludeNodeId: drag.nodeId,
        drawThickness: plan.settings.wallThickness,
      }).point;
      if (!drag.moved && Math.hypot(snapped.x - node.x, snapped.y - node.y) < DRAG_START_IN) return;
      drag.moved = true;
      store.edit('Move corner', (d) => moveNode(d, drag.nodeId, snapped));
      app.setValue(AppState, 'message', 'Moving corner. Drop it on another corner to join them.');
    } else if (drag.kind === 'wall') {
      const p = this.floorPoint();
      if (!p) return;
      const delta = sub(p, drag.start);
      // Slide only across the wall, in whole inches, so it stays parallel.
      const wall = plan.walls.find((w) => w.id === drag.wallId);
      if (!wall) return this.cancelDrag();
      const { a, b } = wallEnds(plan, wall);
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const n = { x: -(b.y - a.y) / len, y: (b.x - a.x) / len };
      const across = Math.round(delta.x * n.x + delta.y * n.y);
      if (!drag.moved && Math.abs(across) < DRAG_START_IN) return;
      drag.moved = true;
      if (across === 0) return;
      store.edit('Move wall', (d) => moveWall(d, drag.wallId, { x: n.x * across, y: n.y * across }));
      drag.start = { x: drag.start.x + n.x * across, y: drag.start.y + n.y * across };
      app.setValue(AppState, 'message', 'Sliding wall.');
    } else {
      const hit = pickWall(plan, transform, this.ray);
      if (!hit || hit.wall.id !== drag.wallId) return;
      const door = plan.openings.find((o) => o.id === drag.openingId);
      if (!door) return this.cancelDrag();
      const offset = Math.round(hit.along);
      if (!drag.moved && Math.abs(offset - door.offset) < DRAG_START_IN) return;
      drag.moved = true;
      store.edit('Move door', (d) => void moveOpening(d, drag.openingId, offset));
      app.setValue(AppState, 'message', 'Sliding door.');
    }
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
    if (!drag.moved) {
      // A press with no movement is a click: select what was under the ray.
      if (drag.kind === 'door') this.selectItem(app, Selection.Door, drag.openingId);
      else if (drag.kind === 'wall') this.selectItem(app, Selection.Wall, drag.wallId);
    } else {
      app.setValue(AppState, 'message', 'Moved. Undo puts it back.');
    }
  }

  private cancelDrag(): void {
    if (!this.drag) return;
    appContext().session.store.end();
    this.drag = null;
  }

  // --- Hover highlight -------------------------------------------------------

  private drawHover(tool: string): void {
    const plan = appContext().session.store.plan;
    const app = this.queries.app.entities.values().next().value;
    const hit = this.wallHit;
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
    const corner = this.drag?.kind === 'node' ? this.drag.nodeId : !this.drag && tool === Tool.Select ? this.cornerAt({ wall: hit, node: this.nodeHit }) : null;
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

  private setHighlight(key: string, prisms: WallPrism[] | null, color = COLOR.select): void {
    this.hoverKey = key;
    if (!prisms || !prisms.length) {
      this.highlight.visible = false;
      return;
    }
    const geo = this.highlight.geometry;
    geo.setAttribute('position', new BufferAttribute(prismPositions(prisms, appContext().transform), 3));
    geo.computeBoundingSphere();
    this.highlightMat.color.setHex(color);
    this.highlight.visible = true;
  }

  private say(app: Entity, message: string): void {
    app.setValue(AppState, 'message', message);
  }
}
