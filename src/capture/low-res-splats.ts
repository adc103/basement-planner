import {
  Color,
  CustomBlending,
  GLSL3,
  HalfFloatType,
  LinearFilter,
  Mesh,
  OneFactor,
  OneMinusSrcAlphaFactor,
  PerspectiveCamera,
  PlaneGeometry,
  ShaderMaterial,
  Vector2,
  WebGLRenderTarget,
  type Camera,
  type WebGLRenderer,
} from '@iwsdk/core';
import { debugLog } from '../app/debug-report.js';
import type { CutSplatMesh } from './cut-splat-mesh.js';
import { REVEAL_ORDER, testOpeningStencil } from './reveal-pass.js';

/** A layer no camera of the app's own draws, so the main pass skips a set drawn here. */
const LOW_RES_LAYER = 30;

/**
 * The cut-out splats drawn at a lower resolution, then laid over the frame.
 *
 * Splats through a cut cost pixels: each pixel of the opening blends many
 * layers, and the cost grows with how much of the view the opening fills
 * (standing close to a cut halves the frame rate). Drawn at 70% of each side,
 * the splats cost about half the pixel work, and a scan is soft enough that
 * the picture barely changes (about 50 dB PSNR on a real Hyperscape scan).
 *
 * Each eye's splats go into their own half-float image, cleared transparent,
 * with the same premultiplied blending, so its colour and coverage are what
 * the splats would have added to the frame. A full-screen quad then lays each
 * eye's image over the frame, through the opening's stencil only, at the
 * splats' place in the reveal pass (backdrop before, jambs after).
 *
 * The eyes are drawn by prepare(), from the scene's onBeforeRender: after
 * three has updated the XR cameras for this frame and before anything is
 * cleared or drawn. Drawing them mid-frame (from the quad's own
 * onBeforeRender, as three's Reflector does) works in the emulator, but on
 * Quest switching away from the headset's multisampled multiview layer
 * resolves it and drops its stencil, so the opening's mask was gone and the
 * cut showed only its gray backdrop.
 */
export class LowResSplats {
  readonly quad: Mesh<PlaneGeometry, ShaderMaterial>;
  private source: CutSplatMesh | null = null;
  private readonly targets: WebGLRenderTarget[] = [];
  private readonly eyes = [new PerspectiveCamera(), new PerspectiveCamera()];
  private readonly size = new Vector2();
  private readonly clearColor = new Color();

  /** Share of each side of the eye's resolution the splats are drawn at. */
  constructor(public scale: number) {
    const material = new ShaderMaterial({
      glslVersion: GLSL3,
      uniforms: { map0: { value: null }, map1: { value: null }, eye: { value: 0 } },
      vertexShader: /* glsl */ `
        out vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform sampler2D map0;
        uniform sampler2D map1;
        uniform int eye;
        in vec2 vUv;
        layout(location = 0) out highp vec4 fragColor;
        void main() {
        #ifdef VIEW_ID
          int e = int(VIEW_ID);
        #else
          int e = eye;
        #endif
          fragColor = e == 0 ? texture(map0, vUv) : texture(map1, vUv);
        }`,
      ...testOpeningStencil,
      transparent: false,
      depthTest: false,
      depthWrite: false,
      blending: CustomBlending,
      blendSrc: OneFactor,
      blendDst: OneMinusSrcAlphaFactor,
    });
    this.quad = new Mesh(new PlaneGeometry(2, 2), material);
    this.quad.name = 'CutSplatsLowRes';
    this.quad.frustumCulled = false;
    this.quad.renderOrder = REVEAL_ORDER.splats;
    this.quad.visible = false;
    // Without multiview the quad draws once per eye: pick that eye's image.
    this.quad.onBeforeRender = (renderer, _scene, camera) => {
      const eye = (renderer.xr.getCamera().cameras as Camera[]).indexOf(camera);
      this.quad.material.uniforms.eye!.value = Math.max(0, eye);
      this.quad.material.uniformsNeedUpdate = true;
    };
    for (const e of this.eyes) {
      e.matrixAutoUpdate = false;
      e.matrixWorldAutoUpdate = false;
      e.layers.set(LOW_RES_LAYER);
    }
  }

  /** Draw `mesh` through this pass this frame, or (null, or not active) directly as before. */
  show(mesh: CutSplatMesh | null, active: boolean): void {
    const next = active ? mesh : null;
    if (this.source && this.source !== next) {
      this.source.layers.set(0);
      this.source.renderSizeOverride = null;
    }
    this.source = next;
    if (next) next.layers.set(LOW_RES_LAYER);
    this.quad.visible = !!next && next.visible;
  }

  /** Draw this frame's eye images; call before the frame is cleared or drawn (see the class note). */
  prepare(renderer: WebGLRenderer, camera: Camera): void {
    const source = this.source;
    if (!source || !this.quad.visible) return;
    const xrCameras = renderer.xr.getCamera().cameras;
    const array = camera as Camera & {
      isArrayCamera?: boolean;
      cameras?: (PerspectiveCamera & { viewport?: { z: number; w: number } })[];
    };
    // Multiview: one call for both eyes. Otherwise: one call per eye, with that eye's camera.
    const cams =
      array.isArrayCamera && array.cameras
        ? array.cameras
        : [camera as PerspectiveCamera & { viewport?: { z: number; w: number } }];
    const target = renderer.getRenderTarget();
    const xrEnabled = renderer.xr.enabled;
    const autoClear = renderer.autoClear;
    const clearAlpha = renderer.getClearAlpha();
    renderer.getClearColor(this.clearColor);
    renderer.xr.enabled = false;
    renderer.autoClear = true;
    renderer.setClearColor(0x000000, 0);
    for (const cam of cams) {
      const eye = Math.max(0, (xrCameras as Camera[]).indexOf(cam));
      const vp = cam.viewport;
      if (vp && vp.z > 0) this.size.set(vp.z, vp.w);
      else renderer.getDrawingBufferSize(this.size);
      const w = Math.max(1, Math.round(this.size.x * this.scale)),
        h = Math.max(1, Math.round(this.size.y * this.scale));
      let t = this.targets[eye];
      if (!t || t.width !== w || t.height !== h) {
        t?.dispose();
        // For the debug report: the pass is on, and at what size (only when it changes).
        debugLog.live.splatLowRes = `${w}x${h} per eye (${Math.round(this.scale * 100)}% of ${this.size.x}x${this.size.y})`;
        t = this.targets[eye] = new WebGLRenderTarget(w, h, {
          type: HalfFloatType,
          minFilter: LinearFilter,
          magFilter: LinearFilter,
          depthBuffer: false,
          stencilBuffer: false,
        });
      }
      const e = this.eyes[eye]!;
      e.projectionMatrix.copy(cam.projectionMatrix);
      e.projectionMatrixInverse.copy(cam.projectionMatrixInverse);
      e.matrixWorld.copy(cam.matrixWorld);
      e.matrixWorldInverse.copy(cam.matrixWorldInverse);
      source.renderSizeOverride = source.renderSizeOverride ?? new Vector2();
      source.renderSizeOverride.set(w, h);
      renderer.setRenderTarget(t);
      renderer.render(source, e);
      this.quad.material.uniforms[eye === 0 ? 'map0' : 'map1']!.value = t.texture;
    }
    renderer.setClearColor(this.clearColor, clearAlpha);
    renderer.autoClear = autoClear;
    renderer.xr.enabled = xrEnabled;
    renderer.setRenderTarget(target);
  }

  dispose(): void {
    this.show(null, false);
    for (const t of this.targets) t.dispose();
    this.targets.length = 0;
    this.quad.geometry.dispose();
    this.quad.material.dispose();
    this.quad.removeFromParent();
  }
}
