import { createSystem, Hovered, Pressed, Raycaster, RayInteractable, Vector3, type Intersection, type Object3D } from '@iwsdk/core';
import { panelGrip } from './panel-grip.js';

/**
 * Whether the right (tool) ray is on a panel this frame. Tools read it to hide
 * their floor dot, previews and hover highlights while you point at a menu, so
 * nothing looks like it will land behind the panel you are about to press.
 *
 * Only the right ray counts: the left ray passes through the wrist menu
 * whenever you raise that wrist to look at it, and must not switch the tools
 * off (it did: walls could not be selected with the menu up).
 */
export const uiFocus = { onPanel: false };

export class UiFocusSystem extends createSystem({
  hovered: { required: [RayInteractable, Hovered] },
  pressed: { required: [RayInteractable, Pressed] },
}) {
  private caster!: Raycaster;
  private origin!: Vector3;
  private dir!: Vector3;
  private hits!: Intersection<Object3D>[];

  init(): void {
    this.caster = new Raycaster();
    this.caster.far = 20;
    this.origin = new Vector3();
    this.dir = new Vector3();
    this.hits = [];
  }

  update(): void {
    uiFocus.onPanel = panelGrip.hand === 'right';
    if (uiFocus.onPanel) return;
    if (this.queries.hovered.entities.size === 0 && this.queries.pressed.entities.size === 0) return;
    const space = this.player.raySpaces.right;
    space.getWorldPosition(this.origin);
    space.getWorldDirection(this.dir).negate(); // ray spaces point down -Z
    this.caster.set(this.origin, this.dir);
    for (const set of [this.queries.hovered.entities, this.queries.pressed.entities]) {
      for (const e of set) {
        const obj = e.object3D;
        if (!obj?.visible) continue;
        this.hits.length = 0;
        if (this.caster.intersectObject(obj, true, this.hits).length > 0) {
          uiFocus.onPanel = true;
          return;
        }
      }
    }
  }
}
