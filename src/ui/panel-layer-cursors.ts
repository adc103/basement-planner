import { CircleGeometry, Group, Mesh, MeshBasicMaterial, Scene, Vector3, type Object3D, type OrthographicCamera } from '@iwsdk/core';

import { PANEL_HANDS, type PanelHand, type PanelPointerHit } from '../input/panel-pointer.js';

/** Native composition layers overlay the eye buffer regardless of world Z.
 * Draw a small, high-contrast cursor into the same texture at the SDK's live
 * intersection. This does not participate in hit-testing or change input. */
export class PanelLayerCursors {
  readonly scene = new Scene();
  private readonly geometry = new CircleGeometry(1, 24);
  private readonly outline = new MeshBasicMaterial({ color: 0x111827, depthTest: false, depthWrite: false, toneMapped: false });
  private readonly center = new MeshBasicMaterial({ color: 0xffffff, depthTest: false, depthWrite: false, toneMapped: false });
  private readonly projected = new Vector3();
  readonly dots: Record<PanelHand, Group>;

  constructor() {
    this.dots = { left: this.createDot(), right: this.createDot() };
  }
  private createDot(): Group {
    const dot = new Group();
    const rim = new Mesh(this.geometry, this.outline), inner = new Mesh(this.geometry, this.center);
    rim.renderOrder = 1;inner.renderOrder = 2;inner.scale.setScalar(.69);
    rim.frustumCulled = inner.frustumCulled = false;
    dot.add(rim,inner);dot.visible = false;this.scene.add(dot);
    return dot;
  }

  /** Reused by every panel render. Never paint a hit on another panel, a
   * captured ray outside the bounds, or a grab handle. */
  sync(panel: Object3D, camera: OrthographicCamera, hits: Readonly<Record<PanelHand,PanelPointerHit>>): boolean {
    let any = false;
    for (const hand of PANEL_HANDS) {
      const dot=this.dots[hand];dot.visible=false;
      const hit=hits[hand];
      if(hit.owner?.root!==panel||!panel.visible||(hand==='left'&&hit.owner.id==='menu'))continue;
      // Both routing and rendering consume this one native hit. In particular,
      // do not reject renderless UIKit nodes using Object3D.visible.
      dot.position.copy(hit.localPoint);
      panel.localToWorld(dot.position);
      this.projected.copy(dot.position).applyMatrix4(camera.matrixWorldInverse);
      if (!Number.isFinite(this.projected.x+this.projected.y+this.projected.z) || this.projected.x < camera.left || this.projected.x > camera.right ||
          this.projected.y < camera.bottom || this.projected.y > camera.top ||
          this.projected.z > -camera.near || this.projected.z < -camera.far) continue;
      dot.quaternion.copy(camera.quaternion);
      dot.scale.setScalar(.006 * (1 + Math.max(0, hit.distance - .3)));
      dot.visible = any = true;
    }
    return any;
  }
  dispose(): void {
    this.scene.clear();this.geometry.dispose();this.outline.dispose();this.center.dispose();
  }
}
