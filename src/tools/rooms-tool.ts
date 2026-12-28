import { ROOM_COLOR } from '../ui/room-colors.js';
import { PANEL_IDS } from '../input/panel-pointer.js';
import { say } from '../app/say.js';
import { registerSpatialTool, type ToolContext } from './tool-host.js';
import { SnapVisuals } from '../ui/snap-visuals.js';
import { interaction } from '../input/interaction-router.js';
import { BufferGeometry, createSystem, Group, LineBasicMaterial, LineSegments, Vector3, type Entity, type Sprite, type UIKit, type UIKitMLAsset } from '@iwsdk/core';
import { appContext } from '../app/context.js';
import { AppState, Selection } from '../app-state-component.js';
import { PLAN_SPACE, planSpace } from '../app/plan-space.js';
import { planToWorld, worldToPlan } from '../core/alignment.js';
import { PanelScreenBounds, type ScreenBounds } from '../ui/panel-screen-bounds.js';
import { upsertRoom } from '../core/ops.js';
import { faceAt, RoomTargets, resolveRooms, uniqueRoomFaces, type RoomFace } from '../core/rooms.js';
import { INCH_M } from '../core/units.js';
import { reservePositions, setPositions } from '../ui/dynamic-geometry.js';
import { RightSelectTracker } from '../input/right-select.js';
import { disposeTextSprite, makeTextSprite } from '../ui/text-sprite.js';
import { layerShown, reportDrawn, selectedOf } from '../app/show-layers.js';

export const ROOM_NAMES = [
  'Family room',
  'Bedroom',
  'Bathroom',
  'Office',
  'Gym',
  'Laundry',
  'Storage',
  'Utility',
  'Room',
];
const LABEL_Y_M = 0.17; // clear of the floor at full size (labels grow with distance)

/**
 * Rooms tool: pinch the floor inside an area closed in by walls to name it
 * (or select it if already named); the inspector sets its name and floor.
 * Every named room shows its name and area on the floor.
 */
export class RoomsToolSystem extends createSystem({
  app: { required: [AppState] },
}) {
  private select = new RightSelectTracker();
  private targets?: RoomTargets;
  private readonly spot = { x: 0, z: 0 };
  private readonly point = { x: 0, y: 0 };
  private readonly pending = { x: 0, y: 0 };
  private pressed?: RoomTargets;
  private readonly labelPos = new Vector3();
  private readonly outline = new LineSegments(new BufferGeometry(),
    new LineBasicMaterial({ color: ROOM_COLOR.aligned, transparent: true, opacity: .95, depthWrite: false, toneMapped: false }));
  private readonly vertices: number[] = [];
  private highlighted?: RoomFace;
  private labels!: Group;
  private o = new Vector3();
  private d = new Vector3();
  private ring!: SnapVisuals;
  private labelPlan?: import('../core/plan.js').Plan;
  private readonly panelProjection = new PanelScreenBounds();
  private readonly cover: { panel: Entity; root: UIKit.Component<any>; bounds: ScreenBounds; active: boolean }[] = [];

  init(): void {
    this.outline.name = 'RoomTargetOutline';
    this.outline.pointerEvents = 'none';
    this.outline.visible = false;
    reservePositions(this.outline, 128);
    planSpace.add(this.outline);
    this.cleanupFuncs.push(() => {
      this.outline.removeFromParent();
      this.outline.geometry.dispose();
      this.outline.material.dispose();
    });
    this.ring = new SnapVisuals(this.world, 'RoomsCursor');
    this.cleanupFuncs.push(() => this.ring.dispose());
    this.labels = new Group();
    this.labels.name = 'RoomLabels';
    // Panels with a <id>-root element hide the room labels behind them.
    for (const id of PANEL_IDS) {
      const panel = this.world.getSceneEntity(id);
      const root = this.world.getSceneObject<UIKitMLAsset>(id)?.getElementById(id + '-root');
      if (panel && root)
        this.cover.push({ panel, root, bounds: { left: 0, right: 0, bottom: 0, top: 0, near: 0 }, active: false });
    }
    planSpace.add(this.labels); // built in plan space
    this.cleanupFuncs.push(
      registerSpatialTool(this.world, ['rooms'], {
        id: 'rooms',
        onUpdate: (ctx) => this.onUpdate(ctx),
        onExit: () => {
          this.select.reset();
          this.pressed = this.targets = undefined;
          this.highlight(undefined);
          this.ring.hide();
        },
      }),
    );
    this.cleanupFuncs.push(() => {
      for (const child of [...this.labels.children]) disposeTextSprite(child as Sprite);
      this.labels.removeFromParent();
    });
  }

  update(): void {
    const app = this.queries.app.entities.values().next().value;
    if (!app) return;
    // Defer room resolution and text texture rebuilds until the edit settles.
    this.labels.visible = !interaction.movingObject &&
      (layerShown(app, 'roomNames') || selectedOf(app, Selection.Room) !== '');
    if (this.labels.visible) this.drawLabels();
    if (this.labels.visible && this.labels.children.length) this.clipLabels();
    reportDrawn('roomNames', this.labels.visible && this.labels.children.length ? 1 : 0);
  }

  private clipLabels(): void {
    this.panelProjection.start(this.player.head);
    for (const cover of this.cover) {
      const size = cover.root.size.peek();
      cover.active =
        !!cover.panel.object3D?.visible &&
        !!size &&
        this.panelProjection.panel(cover.root, size[0] * 0.01, size[1] * 0.01, cover.bounds);
    }
    for (const label of this.labels.children) {
      label.visible = true;
      for (const cover of this.cover)
        if (cover.active && this.panelProjection.hides(label, cover.bounds)) {
          label.visible = false;
          break;
        }
    }
  }

  private onUpdate({ app, dimensionHud }: ToolContext): void {
    const { session, transform } = appContext();
    const plan = session.store.plan;
    if (this.targets?.plan !== plan) this.targets = new RoomTargets(plan);
    const targets = this.targets;
    const spot = interaction.roomPointerActive ? this.floorPoint() : null;
    if (spot) {
      worldToPlan(transform, spot, this.point);
      const face = faceAt(targets.faces, this.point);
      this.highlight(face);
      const hint = face ? targets.byFace.get(face)!.hint : 'Open floor - Close the walls first';
      this.ring.showRing(spot.x, spot.z, face ? ROOM_COLOR.aligned : ROOM_COLOR.warn);
      dimensionHud.show(0, hint, this.labelPos.set(spot.x, .28, spot.z), .055);
    } else {
      this.ring.hide();
      dimensionHud.clearFrom(0);
      // Keep the selected perimeter visible during floor sampling.
      this.highlight(targets.byId.get(selectedOf(app, Selection.Room)));
    }
    this.aiming = !!spot;
    const ev = this.select.update(this.input.xr, this.world.renderer.xr.getSession(), this.capture);
    if (ev && !ev.pressedUi) this.pick(app);
  }

  private aiming = false;
  private readonly capture = () => {
    this.pressed = this.aiming ? this.targets : undefined;
    this.pending.x = this.point.x;
    this.pending.y = this.point.y;
  };

  private highlight(face: RoomFace | undefined): void {
    if (face === this.highlighted) return;
    this.highlighted = face;
    this.outline.visible = !!face;
    if (!face) return;
    const vertices = this.vertices;
    vertices.length = 0;
    for (let i = -1; i < face.holes.length; i++) {
      const poly = i < 0 ? face.inner : face.holes[i];
      for (let j = 0; j < poly.length; j++) {
        const a = poly[j], b = poly[(j + 1) % poly.length];
        vertices.push(a.x * INCH_M, .016, a.y * INCH_M, b.x * INCH_M, .016, b.y * INCH_M);
      }
    }
    setPositions(this.outline, vertices);
  }

  private floorPoint(): { x: number; z: number } | null {
    this.o.copy(interaction.ray.origin);
    this.d.copy(interaction.ray.direction);
    if (this.d.y > -0.02) return null;
    const t = -this.o.y / this.d.y;
    if (t <= 0 || t > 15) return null;
    this.spot.x = this.o.x + this.d.x * t;
    this.spot.z = this.o.z + this.d.z * t;
    return this.spot;
  }

  private pick(app: Entity): void {
    const targets = this.pressed;
    this.pressed = undefined;
    if (!targets) return say(app, 'Aim at the floor inside a room.');
    const { store } = appContext().session;
    if (store.plan !== targets.plan) return say(app, 'The plan changed. Pick the room again.');
    const p = this.pending;
    const face = faceAt(targets.faces, p);
    if (!face) return say(app, 'That spot is not closed in by walls. Close the walls around it first.');
    const { id: existing, name } = targets.byFace.get(face)!;
    if (existing) {
      this.selectRoom(app, existing);
      return say(app, `${name}: ${face.areaSqFt.toFixed(0)} sq ft.`);
    }
    const id = store.edit('Name room', (d) => upsertRoom(d, p, { name }));
    if (!id) return say(app, store.blocked.message);
    this.selectRoom(app, id);
    say(app, `${name} added: ${face.areaSqFt.toFixed(0)} sq ft. Change the name or floor in the panel.`, 'done');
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
    if (plan === this.labelPlan) return;
    this.labelPlan = plan;
    for (const c of [...this.labels.children]) disposeTextSprite(c as Sprite);
    for (const { room, face } of uniqueRoomFaces(resolveRooms(plan))) {
      if (!face) continue;
      const at = planToWorld(transform, face.center);
      const label = makeTextSprite(`${room.name}  ${face.areaSqFt.toFixed(0)} sq ft`, 0.07);
      label.position.set(at.x, LABEL_Y_M, at.z);
      label.userData.through = 1; // the room next to you is named, the ones past it are not
      this.labels.add(label);
    }
  }
}
