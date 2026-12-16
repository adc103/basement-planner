import { Object3D, PokeHand, PokeInteractable, RayInteractable, type Entity } from '@iwsdk/core';

/**
 * three's matrix update walks every object each frame, and it recurses into
 * children whatever their flags. A closed panel (hundreds of UIKit objects)
 * nothing draws or hit-tests, so its update returns at once while hidden; the
 * frame it is shown, the scene's update places it before it is drawn.
 */
function updateWhenShown(this: Object3D, force?: boolean): void {
  if (this.visible) Object3D.prototype.updateMatrixWorld.call(this, force);
}

/**
 * Show or hide a scene-placed panel. Hidden panels also lose their ray and
 * poke targets, so they never swallow a click meant for something else, and
 * skip matrix updates (updateWhenShown).
 */
export function setPanelActive(
  panel: Entity | undefined,
  on: boolean,
  hand: (typeof PokeHand)[keyof typeof PokeHand] = PokeHand.Both,
): void {
  if (!panel) return;
  if (panel.object3D) {
    panel.object3D.visible = on;
    panel.object3D.updateMatrixWorld = updateWhenShown;
  }
  if (on) {
    if (!panel.hasComponent(RayInteractable)) panel.addComponent(RayInteractable);
    if (!panel.hasComponent(PokeInteractable)) panel.addComponent(PokeInteractable, { hand });
  } else {
    if (panel.hasComponent(RayInteractable)) panel.removeComponent(RayInteractable);
    if (panel.hasComponent(PokeInteractable)) panel.removeComponent(PokeInteractable);
  }
}
