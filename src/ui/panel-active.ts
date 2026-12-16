import { PokeInteractable, RayInteractable, type Entity } from '@iwsdk/core';

/**
 * Show or hide a scene-placed panel. Hidden panels also lose their ray and
 * poke targets, so they never swallow a click meant for something else.
 */
export function setPanelActive(panel: Entity | undefined, on: boolean): void {
  if (!panel) return;
  if (panel.object3D) {
    panel.object3D.visible = on;
    // A hidden panel skips matrix updates (HiddenMatricesSystem); a panel shown now is placed this frame.
    panel.object3D.matrixWorldAutoUpdate = on;
  }
  if (on) {
    if (!panel.hasComponent(RayInteractable)) panel.addComponent(RayInteractable);
    if (!panel.hasComponent(PokeInteractable)) panel.addComponent(PokeInteractable);
  } else {
    if (panel.hasComponent(RayInteractable)) panel.removeComponent(RayInteractable);
    if (panel.hasComponent(PokeInteractable)) panel.removeComponent(PokeInteractable);
  }
}
