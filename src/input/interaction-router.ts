import { feedback } from './feedback.js';
import { createSystem, InputComponent, DistanceGrabbable, Grabbed, GrabSystem, MovementMode, Vector3, type Entity, type Object3D } from '@iwsdk/core';
import { AppState } from '../app-state-component.js';
import { OneEuroFilter } from '../ui/one-euro.js';
import { isFloatingPanel, panelPointers, PANEL_HANDS, PANEL_IDS, type PanelHand as Hand } from './panel-pointer.js';

type Priority = 'panel-grip' | 'ui' | 'object-drag' | 'room-tool';
export function nativePanelGripPriority(held: boolean, routed: boolean): boolean { return held || routed; }
const origin = new Vector3(), direction = new Vector3(0, 0, -1);
export const interaction = {
  ray: { origin, direction, dir: direction, rawOrigin: new Vector3(), rawDirection: new Vector3(0, 0, -1) },
  hoveredPanel: null as string | null,
  priority: 'room-tool' as Priority,
  roomPointerActive: false,
  selectBlocked: false,
  /** The press is a panel's. Unlike selectBlocked, not also set while the hand is lost: tracking drops out for a frame mid-pinch. */
  pressOnPanel: false,
  objectDrag: false,
  // Pointer ownership starts on grab. Only actual movement should clear the view.
  movingObject: false,
  hoveredHiddenRegion: '',
  draggedHiddenRegion: '',
  gripHand: null as Hand | null,
  /** The right input is a tracked hand (pinch), not a controller. */
  rightIsHand: false,
  gripPanel: null as Object3D | null,

};

/** Native pointer events own all UI targeting. Room tools use their smoothed
 * ray only when the same SDK panel hit/press/grab routing permits it. */
export class InteractionRouterSystem extends createSystem({
  app: { required: [AppState] },
}) {
  private readonly filters = Array.from({ length: 6 }, () => new OneEuroFilter(2.5, 12));
  private source: XRInputSource | null = null;
  private gripEntity: Entity | null = null;
  private readonly gripEvent = { timeStamp: 0 };
  private tracked = false;
  private lastPosition = new Vector3();
  private pressBlocked = false;

  init(): void {
    panelPointers.clear();
    for (const id of PANEL_IDS) {
      const entity = this.world.getSceneEntity(id);
      if (entity) {
        panelPointers.register(id,entity);
        // DistanceGrabbable normally consumes trigger presses. Arm its native
        // ray handle only for our squeeze gesture so ordinary UI clicks stay clicks.
        if (isFloatingPanel(id) && entity.hasComponent(DistanceGrabbable)) entity.removeComponent(DistanceGrabbable);
      }
    }
    this.cleanupFuncs.push(() => {this.reset();panelPointers.clear();});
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
    interaction.rightIsHand = !!source?.hand;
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

    const visible=session?.visibilityState==='visible';
    panelPointers.sample(this.input.xr.multiPointers,visible);
    this.routeGrip(visible);
    interaction.hoveredPanel = this.tracked ? panelPointers.hits.right.owner?.id ?? null : null;
    const selecting = this.input.xr.getSelectState('right');
    const selectInProgress=selecting.start||selecting.active||selecting.end;
    if(selecting.start||!this.tracked||!selectInProgress)this.pressBlocked=false;
    const panelGrip = nativePanelGripPriority(!!this.gripEntity?.hasComponent(Grabbed), interaction.gripHand !== null);
    // A move or resize already under way keeps the pointer until release, even
    // across a panel (the Inspector opens beside what you selected). The press
    // began in the room, so the panel can't take a click from it.
    const owned=interaction.objectDrag&&!panelGrip;
    const uiHit=!owned&&interaction.hoveredPanel!==null;
    if(selectInProgress&&(panelGrip||uiHit))this.pressBlocked=true;
    // A UI-originated press stays owned by UI until release, even if the
    // ray leaves the panel. It is not a second hover hit or a cursor fallback.
    const blocked=panelGrip||uiHit||this.pressBlocked;
    interaction.pressOnPanel=blocked;
    interaction.selectBlocked=blocked||!this.tracked;
    interaction.priority=panelGrip?'panel-grip':uiHit||this.pressBlocked?'ui':interaction.objectDrag?'object-drag':'room-tool';
    interaction.roomPointerActive=this.tracked&&!blocked;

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
    for (const hand of PANEL_HANDS) {
      if (!this.input.xr.gamepads[hand]?.getButtonDown(InputComponent.Squeeze)) continue;
      const owner=panelPointers.gripOwner(this.input.xr.multiPointers[hand]);
      if(!owner||!isFloatingPanel(owner.id))continue;
      this.gripEntity=owner.entity;
      interaction.gripHand=hand;
      interaction.gripPanel=owner.root;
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
    panelPointers.sample(undefined,false);
    interaction.gripHand = interaction.gripPanel = interaction.hoveredPanel = null;
    interaction.hoveredHiddenRegion = interaction.draggedHiddenRegion = '';
    interaction.movingObject = interaction.objectDrag = interaction.roomPointerActive = false;
  }
}
