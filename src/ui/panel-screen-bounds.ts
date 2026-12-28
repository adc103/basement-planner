import { Matrix4, Vector3, type Object3D } from '@iwsdk/core';

export interface ScreenBounds { left: number; right: number; bottom: number; top: number; near: number; }

export function overlapsPanel(bounds: ScreenBounds, x: number, y: number, depth: number, width: number, height: number): boolean {
  if (depth <= bounds.near) return false;
  return x + width / 2 > bounds.left && x - width / 2 < bounds.right &&
    y + height / 2 > bounds.bottom && y - height / 2 < bounds.top;
}

/** View-relative projection is used only for label visibility. Panel input stays with IWSDK. */
export class PanelScreenBounds {
  private view = new Matrix4();
  private panelView = new Matrix4();
  private corner = new Vector3();

  start(head: Object3D): void {
    head.updateWorldMatrix(true, false);
    this.view.copy(head.matrixWorld).invert();
  }

  /** The corners of a flat thing `width` by `height` in its own space. A UIKit element's matrix already carries its size: 1 by 1. */
  panel(root: Object3D, width: number, height: number, bounds: ScreenBounds): boolean {
    root.updateWorldMatrix(true, false);
    this.panelView.multiplyMatrices(this.view, root.matrixWorld);
    bounds.left = bounds.bottom = Infinity;
    bounds.right = bounds.top = -Infinity;
    bounds.near = Infinity;
    for (let i = 0; i < 4; i++) {
      const p = this.corner.set(i & 1 ? width / 2 : -width / 2, i & 2 ? height / 2 : -height / 2, 0).applyMatrix4(this.panelView);
      const depth = -p.z;
      if (depth < 0.025) return false;
      bounds.left = Math.min(bounds.left, p.x / depth);
      bounds.right = Math.max(bounds.right, p.x / depth);
      bounds.bottom = Math.min(bounds.bottom, p.y / depth);
      bounds.top = Math.max(bounds.top, p.y / depth);
      bounds.near = Math.min(bounds.near, depth);
    }
    return true;
  }

  hides(label: Object3D, bounds: ScreenBounds, width = label.scale.x, height = label.scale.y): boolean {
    const p = label.getWorldPosition(this.corner).applyMatrix4(this.view);
    const depth = -p.z;
    return depth > 0 && overlapsPanel(bounds, p.x / depth, p.y / depth, depth, width / depth, height / depth);
  }
}
