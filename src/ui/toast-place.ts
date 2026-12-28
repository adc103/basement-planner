import type { Object3D, UIKit, UIKitMLAsset, World } from '@iwsdk/core';
import { FLOATING_PANEL_IDS } from '../input/panel-pointer.js';
import { PanelScreenBounds, type ScreenBounds } from './panel-screen-bounds.js';

/** Where a message sits when nothing is in the way: a little below where you look (rise per meter ahead). */
export const TOAST_SLOPE = -0.26;
const HALF_WIDTH = 0.36;
const HALF_HEIGHT = 0.075;
/** Past these you would have to look for it. */
const LOWEST = -0.62;
const HIGHEST = 0.42;

/** The height for a message so it is not over a panel's buttons: under the panels it would cover, or over them. */
export function toastSlope(panels: readonly ScreenBounds[]): number {
  let bottom = Infinity;
  let top = -Infinity;
  for (const b of panels) {
    if (b.left > HALF_WIDTH || b.right < -HALF_WIDTH) continue;
    if (b.bottom > TOAST_SLOPE + HALF_HEIGHT || b.top < TOAST_SLOPE - HALF_HEIGHT) continue;
    bottom = Math.min(bottom, b.bottom);
    top = Math.max(top, b.top);
  }
  if (bottom === Infinity) return TOAST_SLOPE;
  const under = bottom - HALF_HEIGHT, over = top + HALF_HEIGHT;
  return under >= LOWEST ? under : over <= HIGHEST ? over : TOAST_SLOPE;
}

/** Reads where the open panels are from the head, for toastSlope. */
export class ToastPlace {
  private readonly projection = new PanelScreenBounds();
  private readonly panels: { object: Object3D; root: UIKit.Component<any>; bounds: ScreenBounds }[] = [];
  private readonly open: ScreenBounds[] = [];

  constructor(world: World) {
    for (const id of FLOATING_PANEL_IDS) {
      const object = world.getSceneEntity(id)?.object3D;
      const root = world.getSceneObject<UIKitMLAsset>(id)?.getElementById(`${id}-root`);
      if (object && root) this.panels.push({ object, root, bounds: { left: 0, right: 0, bottom: 0, top: 0, near: 0 } });
    }
  }

  slope(head: Object3D): number {
    this.open.length = 0;
    this.projection.start(head);
    for (const { object, root, bounds } of this.panels) {
      const size = object.visible ? root.size.peek() : undefined;
      if (size && this.projection.panel(root, size[0] * 0.01, size[1] * 0.01, bounds)) this.open.push(bounds);
    }
    return toastSlope(this.open);
  }
}
