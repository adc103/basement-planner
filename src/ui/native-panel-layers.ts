import {
  Color,
  createSystem,
  Group,
  OrthographicCamera,
  Quaternion,
  Vector3,
  XRLayerState,
  XRQuadLayer,
  type Entity,
  type UIKitMLAsset,
  type UIKit,
} from '@iwsdk/core';
import { panelPointers, PANEL_IDS } from '../input/panel-pointer.js';
import { PanelLayerCursors } from './panel-layer-cursors.js';
import { loadSharpTextLayers, sharpTextLayersEnabled } from '../app/panel-layer-preference.js';

/** Require an actual projection-layer session, not just the presence of a global XR class. */
export function supportsPanelLayers(
  session: Pick<XRSession, 'enabledFeatures' | 'renderState'> | null | undefined,
  binding: { createQuadLayer?: unknown } | null | undefined,
): boolean {
  return (
    !!session?.enabledFeatures?.includes('layers') &&
    !session.renderState.baseLayer &&
    !!session.renderState.layers?.length &&
    typeof binding?.createQuadLayer === 'function'
  );
}

interface PanelLayer {
  id: string;
  panel: Entity;
  root: UIKit.Component<any>;
  layer: Entity;
  camera: OrthographicCamera;
  width: number;
  height: number;
  pixelAspect: number;
  pixelLayoutWidth: number;
  painted: boolean;
  hiddenForEye: boolean;
  render: () => void;
}

/** A rendered quad replaces, rather than overlays, the eye-buffer panel.
 * Keep the original live UI visible for input and restore it after the eye pass.
 * Hover, press and native grabs all use the same render path. The compositor
 * follows the panel transform and never accepts input. */
export class NativePanelLayersSystem extends createSystem({}) {
  private readonly entries: PanelLayer[] = [];
  private readonly position = new Vector3();
  private readonly orientation = new Quaternion();
  private readonly scale = new Vector3();
  private readonly offset = new Vector3();
  private readonly previousClear = new Color();
  private failedSession: XRSession | null = null;
  private referenceSpace: XRReferenceSpace | null = null;
  private layerSession: XRSession | null = null;
  private cursors!: PanelLayerCursors;
  init(): void {
    loadSharpTextLayers();
    const renderer = this.world.renderer;
    this.cursors = new PanelLayerCursors();
    for (const id of PANEL_IDS) {
      const panel = this.world.getSceneEntity(id);
      const asset = this.world.getSceneObject<UIKitMLAsset>(id);
      const root = asset?.getElementById(id + '-root');
      if (!panel?.object3D || !root) continue;
      const object = new Group();
      object.name = id + ' compositor';
      object.visible = false;
      object.pointerEvents = 'none';
      const layer = this.world.createTransformEntity(object);
      const camera = new OrthographicCamera(-0.5, 0.5, 0.5, -0.5, 0.01, 5);
      const entry: PanelLayer = {
        id,
        panel,
        root,
        layer,
        camera,
        width: 0,
        height: 0,
        pixelAspect: 0,
        pixelLayoutWidth: 0,
        painted: false,
        hiddenForEye: false,
        render: () => {},
      };
      entry.render = () => {
        entry.painted = false;
        renderer.getClearColor(this.previousClear);
        const alpha = renderer.getClearAlpha(),
          autoClear = renderer.autoClear;
        try {
          // SDK supplies the layer target and camera mode. Explicitly erase
          // stale texels even if the panel is now hidden or being moved.
          renderer.setClearColor(0x000000, 0);
          renderer.clear(true, true, true);
          renderer.autoClear = false;
          if (object.visible && panel.object3D?.visible && sharpTextLayersEnabled()) {
            // SDK callbacks also run against an internal fallback texture while
            // the native layer is queued or unsupported. Do not count that as
            // an active compositor frame.
            const native = layer.hasComponent(XRLayerState) ? layer.getValue(XRLayerState, 'xrLayer') : null;
            const active = !!native && renderer.xr.getSession()?.renderState.layers?.includes(native as XRLayer);
            const fallback = layer.hasComponent(XRLayerState) ? layer.getValue(XRLayerState, 'fallbackMaterial') : null;
            // Our live panel is the fallback, not an SDK texture plane. Keep
            // that plane out of the eye pass to avoid double rendering.
            if (fallback) (fallback as { visible: boolean }).visible = false;
            if (active) {
              renderer.render(panel.object3D, camera);
              // Hardware composition layers are drawn over the projection
              // layer, including the SDK's ordinary 3D ray cursor. Paint the
              // SDK's actual hit into the same quad texture, not a second ray.
              if (this.cursors.sync(panel.object3D, camera, panelPointers.hits))
                renderer.render(this.cursors.scene, camera);
              entry.painted = true;
            }
          }
        } catch {
          // A failed layer render must not hide the working eye-buffer UI.
          this.failedSession = renderer.xr.getSession();
          object.visible = entry.painted = false;
          renderer.clear(true, true, true);
        } finally {
          renderer.autoClear = autoClear;
          renderer.setClearColor(this.previousClear, alpha);
        }
      };
      this.entries.push(entry);
    }
    const scene = this.world.scene,
      before = scene.onBeforeRender,
      after = scene.onAfterRender;
    // Scene hooks run only for the main eye-buffer render, not the offscreen
    // panel render. No material changes, alternate input hierarchies or
    // per-frame allocation; ray/poke tests see the live original panel.
    const hide: typeof before = (renderer, sc, camera, geometry, material, group) => {
      before.call(scene, renderer, sc, camera, geometry, material, group);
      if (!renderer.xr.isPresenting || !renderer.xr.enabled || !sharpTextLayersEnabled()) return;
      const session = renderer.xr.getSession();
      if (session !== this.layerSession || renderer.xr.getReferenceSpace() !== this.referenceSpace) return;
      for (const entry of this.entries) {
        const native = entry.layer.hasComponent(XRLayerState) ? entry.layer.getValue(XRLayerState, 'xrLayer') : null;
        if (
          entry.painted &&
          native &&
          session?.renderState.layers?.includes(native as XRLayer) &&
          entry.layer.object3D?.visible &&
          entry.panel.object3D?.visible
        ) {
          entry.panel.object3D.visible = false;
          entry.hiddenForEye = true;
        }
      }
    };
    const restore: typeof after = (renderer, sc, camera, geometry, material, group) => {
      this.restoreEyePanels();
      after.call(scene, renderer, sc, camera, geometry, material, group);
    };
    scene.onBeforeRender = hide;
    scene.onAfterRender = restore;
    this.cleanupFuncs.push(() => {
      this.restoreEyePanels();
      if (scene.onBeforeRender === hide) scene.onBeforeRender = before;
      if (scene.onAfterRender === restore) scene.onAfterRender = after;
      for (const entry of this.entries) {
        if (entry.layer.hasComponent(XRQuadLayer)) entry.layer.removeComponent(XRQuadLayer);
        entry.layer.dispose();
      }
      this.entries.length = 0;
      this.cursors.dispose();
    });
  }
  private restoreEyePanels(): void {
    for (const entry of this.entries)
      if (entry.hiddenForEye) {
        const panel = entry.panel.object3D;
        if (panel) panel.visible = true;
        entry.hiddenForEye = false;
      }
  }
  update(): void {
    this.restoreEyePanels();
    const xr = this.world.renderer.xr,
      session = xr.getSession();
    if (!session) this.failedSession = null;
    const space = xr.getReferenceSpace();
    // Native quads are bound to the reference space supplied at creation.
    // FloorSpaceSystem replaces that space after levelling or a tracking reset.
    // Recreate the quad instead of moving it in an obsolete coordinate frame.
    const changed = session !== this.layerSession || space !== this.referenceSpace;
    this.layerSession = session;
    this.referenceSpace = space;
    const supported =
      sharpTextLayersEnabled() &&
      !!session &&
      !!space &&
      session !== this.failedSession &&
      supportsPanelLayers(session, xr.getBinding());
    for (const e of this.entries) {
      const panel = e.panel.object3D,
        object = e.layer.object3D;
      if (!panel || !object) continue;
      e.painted = false; // Only a successful draw into an active native quad THIS frame suppresses the live panel.
      if (changed && e.layer.hasComponent(XRQuadLayer)) e.layer.removeComponent(XRQuadLayer);
      if (!supported || session === this.failedSession) {
        if (e.layer.hasComponent(XRQuadLayer)) e.layer.removeComponent(XRQuadLayer);
        object.visible = e.painted = false;
        continue;
      }
      const size = e.root.size.peek();
      if (!size || !size[0] || !size[1] || !panel.visible) {
        object.visible = e.painted = false;
        // Retire the hidden dock's native layer rather than reusing an old
        // compositor allocation when the wrist re-enters the viewing cone.
        if (e.id === 'menu' && e.layer.hasComponent(XRQuadLayer)) e.layer.removeComponent(XRQuadLayer);
        continue;
      }
      object.visible = true;
      e.root.getWorldPosition(this.position);
      e.root.getWorldQuaternion(this.orientation);
      panel.getWorldScale(this.scale);
      const width = size[0] * 0.01 * this.scale.x,
        height = size[1] * 0.01 * this.scale.y;
      // The SDK may activate a native layer synchronously on addComponent.
      // Set its actual pose and camera before allocating/registering the quad.
      object.position.copy(this.position);
      object.quaternion.copy(this.orientation);
      this.offset.set(0, 0, -0.001).applyQuaternion(this.orientation);
      object.position.add(this.offset);
      this.offset.set(0, 0, 1).applyQuaternion(this.orientation);
      e.camera.position.copy(this.position).add(this.offset);
      e.camera.quaternion.copy(this.orientation);
      e.camera.updateMatrixWorld();
      if (e.width !== width || e.height !== height) {
        e.width = width;
        e.height = height;
        e.camera.left = -width / 2;
        e.camera.right = width / 2;
        e.camera.top = height / 2;
        e.camera.bottom = -height / 2;
        e.camera.updateProjectionMatrix();
      }
      const pixelWidth = e.id === 'workspace' && size[0] > 700 ? 2048 : 1536;
      const aspect = Math.min(pixelWidth, Math.max(1, Math.round((pixelWidth * size[1]) / size[0])));
      if (e.layer.hasComponent(XRQuadLayer) && (e.pixelLayoutWidth !== size[0] || e.pixelAspect !== aspect)) {
        e.layer.removeComponent(XRQuadLayer);
        e.painted = false;
      }
      if (!e.layer.hasComponent(XRQuadLayer)) {
        try {
          e.layer.addComponent(XRQuadLayer, {
            width,
            height,
            pixelWidth,
            pixelHeight: aspect,
            stencil: true,
            renderCallback: e.render,
          });
          e.pixelAspect = aspect;
          e.pixelLayoutWidth = size[0];
        } catch {
          // Some runtimes advertise Layers but reject quad creation.
          this.failedSession = session;
          object.visible = e.painted = false;
          if (e.layer.hasComponent(XRQuadLayer)) e.layer.removeComponent(XRQuadLayer);
          continue;
        }
      }
      // Keep the native quad physically matched to the current UIKit bounds.
      if (e.layer.getValue(XRQuadLayer, 'width') !== Math.fround(width)) e.layer.setValue(XRQuadLayer, 'width', width);
      if (e.layer.getValue(XRQuadLayer, 'height') !== Math.fround(height))
        e.layer.setValue(XRQuadLayer, 'height', height);
    }
  }
}
