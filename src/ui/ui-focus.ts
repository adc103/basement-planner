import { createSystem, Hovered, Pressed, RayInteractable } from '@iwsdk/core';

/**
 * Whether a ray is on a panel this frame. Tools read it to hide their floor
 * dot, previews and hover highlights while you point at a menu, so nothing
 * looks like it will land behind the panel you are about to press.
 */
export const uiFocus = { onPanel: false };

export class UiFocusSystem extends createSystem({
  hovered: { required: [RayInteractable, Hovered] },
  pressed: { required: [RayInteractable, Pressed] },
}) {
  update(): void {
    uiFocus.onPanel = this.queries.hovered.entities.size > 0 || this.queries.pressed.entities.size > 0;
  }
}
