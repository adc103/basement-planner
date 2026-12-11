import { feedback } from './feedback.js';
import { createSystem, InputComponent, DistanceGrabbable, Grabbed, GrabSystem, MovementMode, Pressed, Raycaster, RayInteractable, Vector3, type Entity, type Intersection, type Object3D } from '@iwsdk/core';
import { AppState } from '../app-state-component.js';
import { OneEuroFilter } from '../ui/one-euro.js';

type Hand = 'right' | 'left';
type Priority = 'panel-grip' | 'ui' | 'object-drag' | 'room-tool';
const PANEL_IDS = ['menu', 'workspace', 'inspector', 'keypad', 'keyboard', 'settings', 'scan-panel', 'welcome-panel'];
const FLOATING_PANELS = new Set(['workspace', 'inspector', 'keypad', 'keyboard', 'settings', 'scan-panel']);
export function nativePanelGripPriority(held: boolean, routed: boolean): boolean { return held || routed; }
const HANDS: readonly Hand[] = ['right', 'left'];
const origin = new Vector3(), direction = new Vector3(0, 0, -1);
export const interaction = {
  ray: { origin, direction, dir: direction, rawOrigin: new Vector3(), rawDirection: new Vector3(0, 0, -1) },
  hoveredPanel: null as string | null,
  priority: 'room-tool' as Priority,
  roomPointerActive: false,
  selectBlocked: false,
  objectDrag: false,
  gripHand: null as Hand | null,
  gripPanel: null as Object3D | null,

};

/** Native RayInteractable owns button events. Geometric panel intersections
 * resolve the right/left pointer separately, including non-button surfaces. */
export class InteractionRouterSystem extends createSystem({
  panels: { required: [RayInteractable] },
  app: { required: [AppState] },
}) {
  private readonly ids = new Map<Entity, string>();
  private readonly cast = new Raycaster();
  private readonly hits: Intersection[] = [];
  private readonly filters = Array.from({ length: 6 }, () => new OneEuroFilter(2.5, 12));
  private source: XRInputSource | null = null;
  private hitPanel: Object3D | null = null;
  private hitEntity: Entity | null = null;
  private gripEntity: Entity | null = null;
  private readonly gripOrigin = new Vector3();
  private readonly gripDirection = new Vector3();
  private readonly gripEvent = { timeStamp: 0 };
  private hitId: string | null = null;
  private tracked = false;
  private lastPosition = new Vector3();
  private pressBlocked = false;
  private pressedPanel: string | null = null;

  init(): void {
    for (const id of PANEL_IDS) {
      const entity = this.world.getSceneEntity(id);
      if (entity) {
        this.ids.set(entity, id);
        // DistanceGrabbable normally consumes trigger presses. Arm its native
        // ray handle only for our squeeze gesture so ordinary UI clicks stay clicks.
        if (FLOATING_PANELS.has(id) && entity.hasComponent(DistanceGrabbable)) entity.removeComponent(DistanceGrabbable);
      }
    }
    this.cast.far = 20;
    this.cleanupFuncs.push(() => this.reset());
  }

  update(delta: number): void {
    const session = this.world.renderer.xr.getSession();
    let source: XRInputSource | null = null;
    if (session?.visibilityState === 'visible') for (const input of session.inputSources) {
      if (input.handedness === 'right') { source = input; break; }
    }
    const frame = this.world.renderer.xr.getFrame();
    const reference = this.world.renderer.xr.getReferenceSpace();
    if (source && frame && reference && !frame.getPose(source.targetRaySpace, reference)) source = null;
    const ray = interaction.ray;
    const space = this.player.raySpaces.right;
    space.getWorldPosition(ray.rawOrigin);
    space.getWorldDirection(ray.rawDirection).negate();
    const reset = !this.tracked || source !== this.source || this.lastPosition.distanceToSquared(ray.rawOrigin) > 0.25;
    this.source = source;
    this.tracked = source !== null;
    this.lastPosition.copy(ray.rawOrigin);
    ray.origin.set(this.filter(0, ray.rawOrigin.x, delta, reset), this.filter(1, ray.rawOrigin.y, delta, reset), this.filter(2, ray.rawOrigin.z, delta, reset));
    ray.direction.set(this.filter(3, ray.rawDirection.x, delta, reset), this.filter(4, ray.rawDirection.y, delta, reset), this.filter(5, ray.rawDirection.z, delta, reset)).normalize();
    if (ray.direction.lengthSq() < 0.5) ray.direction.copy(ray.rawDirection);

    this.routeGrip(session?.visibilityState === 'visible');
    interaction.hoveredPanel = null;
    if (this.tracked) {
      this.pick(ray.rawOrigin, ray.rawDirection);
      interaction.hoveredPanel = this.hitId;
      // The smoothed room pointer can briefly lag as the native UI ray moves.
      if (!this.hitId) {
        this.pick(ray.origin, ray.direction);
        interaction.hoveredPanel = this.hitId;
      }
    }
    const selecting = this.input.xr.getSelectState('right');
    // Native UI may already have accepted a poke/press even if a geometric
    // ray has left the surface. Left-hand-only presses must not block the right.
    if (this.tracked && !interaction.hoveredPanel && (selecting.start || selecting.active || selecting.end)) {
      const left = this.input.xr.getSelectState('left');
      if (!left.start && !left.active && !left.end) for (const entity of this.queries.panels.entities) {
        const id = this.ids.get(entity);
        if (id && entity.object3D?.visible && entity.hasComponent(Pressed)) {
          interaction.hoveredPanel = id;
          break;
        }
      }
    }
    if (selecting.start || !this.tracked || (!selecting.active && !selecting.end)) {
      this.pressBlocked = false;
      this.pressedPanel = null;
    }
    if (selecting.start || selecting.active || selecting.end) {
      if (interaction.hoveredPanel) this.pressedPanel = interaction.hoveredPanel;
      interaction.hoveredPanel ??= this.pressedPanel;
    }
    const panelGrip = nativePanelGripPriority(!!this.gripEntity?.hasComponent(Grabbed), interaction.gripHand !== null);
    const blocked = panelGrip || interaction.hoveredPanel !== null;
    if ((selecting.start || selecting.active || selecting.end) && blocked) this.pressBlocked = true;
    interaction.selectBlocked = this.pressBlocked || blocked || !this.tracked;
    interaction.priority = panelGrip ? 'panel-grip' : interaction.hoveredPanel ? 'ui' : interaction.objectDrag ? 'object-drag' : 'room-tool';
    interaction.roomPointerActive = this.tracked && !blocked;

    const app = this.queries.app.entities.values().next().value;
    if (app) {
      app.setValue(AppState, 'interactionPriority', interaction.priority);
      app.setValue(AppState, 'hoveredPanel', interaction.hoveredPanel ?? '');
      app.setValue(AppState, 'roomPointerActive', interaction.roomPointerActive);
    }
  }

  private filter(index: number, value: number, delta: number, reset: boolean): number {
    return reset ? this.filters[index].reset(value) : this.filters[index].update(value, delta);
  }

  private pick(origin: Vector3, direction: Vector3): void {
    this.cast.set(origin, direction);
    let nearest = this.cast.far;
    this.hitPanel = this.hitId = this.hitEntity = null;
    for (const entity of this.queries.panels.entities) {
      const id = this.ids.get(entity), panel = entity.object3D;
      if (!id || !panel?.visible) continue;
      this.hits.length = 0;
      this.cast.intersectObject(panel, true, this.hits);
      for (const hit of this.hits) {
        if (hit.distance >= nearest) break;
        let visible = true;
        for (let obj: Object3D | null = hit.object; obj && obj !== panel; obj = obj.parent) {
          if (!obj.visible) { visible = false; break; }
        }
        if (!visible) continue;
        nearest = hit.distance;
        this.hitPanel = panel;
        this.hitId = id;
        this.hitEntity = entity;
        break;
      }
    }
  }

  private releaseGrip(): void {
    const hand = interaction.gripHand, entity = this.gripEntity;
    if (hand) {
      this.gripEvent.timeStamp = performance.now();
      this.input.xr.multiPointers[hand].routeUp('squeeze', 'ray', this.gripEvent);
      feedback.emit('hover',hand);
    }
    if (entity) {
      this.world.getSystem(GrabSystem)?.forceRelease(entity);
      if (entity.hasComponent(DistanceGrabbable)) entity.removeComponent(DistanceGrabbable);
    }
    this.gripEntity = null;
    interaction.gripHand = interaction.gripPanel = null;
  }

  private routeGrip(visible: boolean): void {
    const current = interaction.gripHand;
    if (current && (!visible || !interaction.gripPanel?.visible || !this.input.xr.gamepads[current]?.getButtonPressed(InputComponent.Squeeze))) this.releaseGrip();
    if (!visible || interaction.objectDrag || interaction.gripHand) return;
    for (const hand of HANDS) {
      if (!this.input.xr.gamepads[hand]?.getButtonDown(InputComponent.Squeeze)) continue;
      const ray = this.player.raySpaces[hand];
      ray.getWorldPosition(this.gripOrigin);
      ray.getWorldDirection(this.gripDirection).negate();
      this.pick(this.gripOrigin, this.gripDirection);
      if (!this.hitId || !FLOATING_PANELS.has(this.hitId) || !this.hitEntity) continue;
      this.gripEntity = this.hitEntity;
      interaction.gripHand = hand;
      interaction.gripPanel = this.hitPanel;
      this.gripEntity.addComponent(DistanceGrabbable, { movementMode: MovementMode.MoveFromTarget,
        returnToOrigin: false, detachOnGrab: false, translate: true, rotate: false, scale: false });
      this.gripEvent.timeStamp = performance.now();
      this.input.xr.multiPointers[hand].routeDown('squeeze', 'ray', this.gripEvent);
      feedback.emit('detent',hand);
      break;
    }
  }

  private reset(): void {
    this.releaseGrip();
    this.source = null;
    this.tracked = false;
    this.pressBlocked = false;
    interaction.gripHand = interaction.gripPanel = interaction.hoveredPanel = null;
    interaction.objectDrag = interaction.roomPointerActive = false;
  }
}
