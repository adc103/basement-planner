import { createSystem, InputComponent, Raycaster, Vector3, type Intersection, type Object3D } from '@iwsdk/core';

type Hand = 'left' | 'right';
const HANDS: readonly Hand[] = ['right', 'left'];

/** The wrist dock stays wrist-mounted. Either controller can move a floating panel. */
export const panelGrip = { hand: null as Hand | null };

export class PanelGripSystem extends createSystem({}) {
  private readonly panels: Object3D[] = [];
  private readonly ray = new Raycaster();
  private readonly hits: Intersection[] = [];
  private readonly offset = new Vector3();
  private readonly worldPosition = new Vector3();
  private readonly face = new Vector3();
  private held?: Object3D;
  private distance = 0;

  init(): void {
    for (const id of ['workspace', 'inspector', 'keypad']) {
      const panel = this.world.getSceneEntity(id)?.object3D;
      if (panel) this.panels.push(panel);
    }
    this.ray.far = 6;
    this.cleanupFuncs.push(() => this.release());
  }

  update(): void {
    if (this.world.renderer.xr.getSession()?.visibilityState !== 'visible') {
      this.release();
      return;
    }
    if (this.held && panelGrip.hand) {
      const grip = this.input.xr.gamepads[panelGrip.hand];
      if (!this.held.visible || !grip?.getButtonPressed(InputComponent.Squeeze)) {
        this.release();
        return;
      }
      this.aim(panelGrip.hand);
      this.ray.ray.at(this.distance, this.worldPosition).add(this.offset);
      this.held.position.copy(this.worldPosition);
      this.held.parent?.worldToLocal(this.held.position);
      this.player.head.getWorldPosition(this.face);
      this.face.y = this.worldPosition.y;
      if (this.face.distanceToSquared(this.worldPosition) > 0.001) this.held.lookAt(this.face);
      return;
    }
    for (const hand of HANDS) {
      if (this.input.xr.gamepads[hand]?.getButtonDown(InputComponent.Squeeze) && this.pickUp(hand)) return;
    }
  }

  private aim(hand: Hand): void {
    const controller = this.player.raySpaces[hand];
    controller.getWorldPosition(this.ray.ray.origin);
    controller.getWorldDirection(this.ray.ray.direction).negate();
  }

  private pickUp(hand: Hand): boolean {
    this.aim(hand);
    let nearest = Infinity;
    for (const panel of this.panels) {
      if (!panel.visible) continue;
      this.hits.length = 0;
      this.ray.intersectObject(panel, true, this.hits);
      for (const hit of this.hits) {
        if (hit.distance >= nearest) break;
        let shown = true;
        for (let object: Object3D | null = hit.object; object && object !== panel; object = object.parent) {
          if (!object.visible) { shown = false; break; }
        }
        if (!shown) continue;
        nearest = hit.distance;
        this.held = panel;
        // Some UIKit targets have hit surfaces in front of the visible card.
        // Use the card center depth to keep angular motion consistent.
        panel.getWorldPosition(this.offset).sub(this.ray.ray.origin);
        this.distance = this.offset.dot(this.ray.ray.direction);
        this.offset.addScaledVector(this.ray.ray.direction, -this.distance);
        break;
      }
    }
    if (!this.held) return false;
    panelGrip.hand = hand;
    return true;
  }

  private release(): void {
    this.held = undefined;
    panelGrip.hand = null;
  }
}
