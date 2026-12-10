import { feedback } from '../input/feedback.js';
import { registerSpatialTool, type ToolContext } from './tool-host.js';
import { SnapVisuals } from '../ui/snap-visuals.js';
import { interaction } from '../input/interaction-router.js';
import { createSystem, Group, Vector3, type Entity, type Sprite } from '@iwsdk/core';
import { appContext } from '../app/context.js';
import { AppState, Selection } from '../app-state-component.js';
import { PLAN_SPACE, planSpace, planSpaceEntity } from '../app/plan-space.js';
import { planToWorld, worldToPlan } from '../core/alignment.js';
import { upsertRoom } from '../core/ops.js';
import { faceAt, findRoomFaces, resolveRooms } from '../core/rooms.js';
import { RightSelectTracker } from '../input/right-select.js';
import { disposeTextSprite, makeTextSprite } from '../ui/text-sprite.js';
import { layerShown, reportDrawn, selectedOf } from '../app/show-layers.js';

export const ROOM_NAMES = ['Family room', 'Bedroom', 'Bathroom', 'Office', 'Gym', 'Laundry', 'Storage', 'Utility', 'Room'];
const LABEL_Y_M = 0.08;

/**
 * Rooms tool: pinch the floor inside an area closed in by walls to name it
 * (or select it if already named); the inspector sets its name and floor.
 * Every named room shows its name and area on the floor.
 */
export class RoomsToolSystem extends createSystem({
  app: { required: [AppState] },
}) {
  private select = new RightSelectTracker();
  private pending: { x: number; z: number } | null = null;
  private labels!: Group;
  private labelKey = '';
  private o = new Vector3();
  private d = new Vector3();
  private ring!: SnapVisuals;

  init(): void {
    this.ring = new SnapVisuals(this.world, 'RoomsCursor');
    this.cleanupFuncs.push(() => this.ring.dispose());
    this.labels = new Group();
    this.labels.name = 'RoomLabels';
    planSpace.add(this.labels); // built in plan space
    this.cleanupFuncs.push(registerSpatialTool(this.world, ['rooms'], {
      id: 'rooms', onUpdate: ctx => this.onUpdate(ctx), onExit: () => {
        this.select.reset(); this.pending = null; this.ring.hide();
      },
    }));
    this.cleanupFuncs.push(() => {
      for (const child of [...this.labels.children]) disposeTextSprite(child as Sprite);
      this.labels.removeFromParent();
    });
  }

  update(): void {
    const app = this.queries.app.entities.values().next().value;
    if (!app) return;
    this.drawLabels();
    this.labels.visible = layerShown(app, 'roomNames') || selectedOf(app, Selection.Room) !== '';
    reportDrawn('roomNames', this.labels.visible && this.labels.children.length ? 1 : 0);
  }

  private onUpdate({app}: ToolContext): void {
    // A ring where you'd name a room; none while pointing at a panel.
    const spot = !interaction.roomPointerActive ? null : this.floorPoint();
    if (spot) this.ring.showRing(spot.x, spot.z, 0x38bdf8);
    else this.ring.hide();
    const ev = this.select.update(this.input.xr, this.world.renderer.xr.getSession(), () => {
      this.pending = this.floorPoint();
    });
    if (ev && !ev.pressedUi) this.pick(app);
  }

  private floorPoint(): { x: number; z: number } | null {
    this.o.copy(interaction.ray.origin);
    this.d.copy(interaction.ray.direction);
    if (this.d.y > -0.02) return null;
    const t = -this.o.y / this.d.y;
    if (t <= 0 || t > 15) return null;
    return { x: this.o.x + this.d.x * t, z: this.o.z + this.d.z * t };
  }

  private pick(app: Entity): void {
    const w = this.pending;
    this.pending = null;
    if (!w) return this.say(app, 'Aim at the floor inside a room.');
    const { session, transform } = appContext();
    const { store } = session;
    const p = worldToPlan(transform, w);
    const faces = findRoomFaces(store.plan);
    const face = faceAt(faces, p);
    if (!face) return this.say(app, 'That spot is not closed in by walls. Close the walls around it first.');
    const existing = resolveRooms(store.plan, faces).find((r) => r.face?.key === face.key);
    if (existing) {
      this.selectRoom(app, existing.room.id);
      return this.say(app, `${existing.room.name}: ${face.areaSqFt.toFixed(0)} sq ft.`);
    }
    const used = new Set(store.plan.rooms.map((r) => r.name));
    const name = ROOM_NAMES.find((n) => !used.has(n)) ?? `Room ${store.plan.rooms.length + 1}`;
    const id = store.edit('Name room', (d) => upsertRoom(d, p, { name }));
    this.selectRoom(app, id);
    this.say(app, `${name} added: ${face.areaSqFt.toFixed(0)} sq ft. Change the name or floor in the panel.`);
  }

  private selectRoom(app: Entity, id: string): void {
    app.setValue(AppState, 'selectedKind', Selection.Room);
    app.setValue(AppState, 'selectedId', id);
  }

  /** Name and area of each named room, flat on its floor; rebuilt when the plan or alignment changes. */
  private drawLabels(): void {
    const { session } = appContext();
    const transform = PLAN_SPACE;
    const plan = session.store.plan;
    const key = plan.updatedAt;
    if (key === this.labelKey) return;
    this.labelKey = key;
    for (const c of [...this.labels.children]) disposeTextSprite(c as Sprite);
    for (const { room, face } of resolveRooms(plan)) {
      if (!face) continue;
      const at = planToWorld(transform, face.center);
      const label = makeTextSprite(`${room.name}  ${face.areaSqFt.toFixed(0)} sq ft`, 0.07);
      label.position.set(at.x, LABEL_Y_M, at.z);
      this.labels.add(label);
    }
  }

  private say(app: Entity, message: string): void {
    if(/deleted|removed/i.test(message))feedback.emit('delete');
    else if(/added|Measured|found from|found:|Ceiling.*set/i.test(message))feedback.emit('commit');
    app.setValue(AppState, 'message', message);
  }
}
