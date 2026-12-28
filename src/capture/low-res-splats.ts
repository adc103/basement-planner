import {
  ArrayCamera,
  Color,
  CustomBlending,
  ExternalTexture,
  GLSL3,
  HalfFloatType,
  LinearFilter,
  Matrix4,
  Mesh,
  OneFactor,
  OneMinusSrcAlphaFactor,
  PerspectiveCamera,
  PlaneGeometry,
  ShaderMaterial,
  Vector2,
  Vector4,
  WebGLRenderTarget,
  type Camera,
  type WebGLRenderer,
} from '@iwsdk/core';
import { debugLog } from '../app/debug-report.js';
import { profiler } from '../app/frame-profiler.js';
import type { CutSplatMesh } from './cut-splat-mesh.js';
import { openCorners } from './cut-windows.js';
import { REVEAL_ORDER, testOpeningStencil } from './reveal-pass.js';

/** Pixels kept round the openings, for the smoothing when the image is laid over the frame. */
const EDGE_PX = 3;

/**
 * The part of a w x h image the openings can fill, as seen by these eyes together (x, y, w, h from the bottom left);
 * all of it when a corner is beside or behind an eye.
 */
export function openingRect(corners: ArrayLike<number>, eyes: readonly Matrix4[], w: number, h: number, out: Vector4): Vector4 {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const { elements: m } of eyes)
    for (let i = 0; i + 2 < corners.length; i += 3) {
      const x = corners[i]!, y = corners[i + 1]!, z = corners[i + 2]!, d = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
      if (d < 0.05) return out.set(0, 0, w, h);
      const px = (((m[0]! * x + m[4]! * y + m[8]! * z + m[12]!) / d + 1) / 2) * w, py = (((m[1]! * x + m[5]! * y + m[9]! * z + m[13]!) / d + 1) / 2) * h;
      x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
    }
  if (x0 > x1) return out.set(0, 0, w, h);
  const a = Math.max(0, Math.floor(x0) - EDGE_PX), b = Math.max(0, Math.floor(y0) - EDGE_PX);
  return out.set(a, b, Math.max(1, Math.min(w, Math.ceil(x1) + EDGE_PX) - a), Math.max(1, Math.min(h, Math.ceil(y1) + EDGE_PX) - b));
}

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
 *
 * Both eyes go into one two-layer image in a single multiview draw where the
 * browser has Quest's multiview extension (OCULUS_multiview), as the full-resolution
 * splats are drawn into the headset's own layer. Drawn once per eye instead,
 * every splat's vertex work (placing its quad and the cheap visibility checks)
 * is paid twice, and that work stays the same however little of the view the
 * cut fills. three's own multiview render target is not exported (and does
 * not allocate its colour storage), so the two-layer image is attached to an
 * ordinary target here, and the draw goes through three's multiview path for
 * an ArrayCamera (see drawMultiview).
 */
export class LowResSplats {
  readonly quad: Mesh<PlaneGeometry, ShaderMaterial>;
  private source: CutSplatMesh | null = null;
  private readonly targets: WebGLRenderTarget[] = [];
  private readonly eyes = [new PerspectiveCamera(), new PerspectiveCamera()];
  /** Both eyes in one draw: the target, its two-layer colour image, and how the quad samples it. */
  private multi: {
    target: WebGLRenderTarget;
    layers: WebGLTexture;
    map: ExternalTexture;
    gl: WebGL2RenderingContext;
  } | null = null;
  private readonly both = new ArrayCamera([this.eyes[0]!, this.eyes[1]!]);
  /** Whether the last frame drew both eyes in one pass (for the debug report). */
  private multiviewUsed: boolean | null = null;
  private readonly size = new Vector2();
  private readonly clearColor = new Color();
  private readonly seen = [new Matrix4(), new Matrix4()];
  /** Only the part of the image the openings fill is cleared and drawn: splats at their edge reach far past them. */
  private limit(target: WebGLRenderTarget, eyes: readonly PerspectiveCamera[]): void {
    const views = eyes.map((e, i) => this.seen[i]!.multiplyMatrices(e.projectionMatrix, e.matrixWorldInverse));
    openingRect(openCorners, views, target.width, target.height, target.scissor);
    target.scissorTest = true;
  }

  /** Share of each side of the eye's resolution the splats are drawn at. */
  constructor(public scale: number) {
    const material = new ShaderMaterial({
      glslVersion: GLSL3,
      uniforms: { map0: { value: null }, map1: { value: null }, maps: { value: null }, eye: { value: 0 } },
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
        uniform highp sampler2DArray maps;
        uniform int eye;
        in vec2 vUv;
        layout(location = 0) out highp vec4 fragColor;
        void main() {
        #ifdef VIEW_ID
          int e = int(VIEW_ID);
        #else
          int e = eye;
        #endif
        #ifdef BOTH_EYES_ONE_IMAGE
          fragColor = texture(maps, vec3(vUv, float(e)));
        #else
          fragColor = e == 0 ? texture(map0, vUv) : texture(map1, vUv);
        #endif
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
    for (const e of [...this.eyes, this.both]) {
      e.matrixAutoUpdate = false;
      e.matrixWorldAutoUpdate = false;
      e.layers.set(LOW_RES_LAYER);
    }
    for (const e of this.eyes) (e as PerspectiveCamera & { viewport?: Vector4 }).viewport = new Vector4();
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
    const token = profiler.begin('scan eyes at reduced resolution');
    try {
      this.drawEyes(renderer, camera, source);
    } finally {
      profiler.end(token);
    }
  }

  private drawEyes(renderer: WebGLRenderer, camera: Camera, source: CutSplatMesh): void {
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
    const multiview = cams.length === 2 && this.drawMultiview(renderer, cams, source);
    if (multiview !== this.multiviewUsed) {
      this.multiviewUsed = multiview;
      const material = this.quad.material;
      if (multiview) material.defines.BOTH_EYES_ONE_IMAGE = '';
      else delete material.defines.BOTH_EYES_ONE_IMAGE;
      material.needsUpdate = true;
      debugLog.live.splatLowResPass = multiview ? 'both eyes in one pass' : 'one pass per eye';
    }
    if (multiview) {
      renderer.setRenderTarget(target);
      return;
    }
    const xrEnabled = renderer.xr.enabled;
    const autoClear = renderer.autoClear;
    const clearAlpha = renderer.getClearAlpha();
    renderer.getClearColor(this.clearColor);
    renderer.xr.enabled = false;
    renderer.autoClear = true;
    renderer.setClearColor(0x000000, 0);
    for (const [i, cam] of cams.entries()) {
      const at = (xrCameras as Camera[]).indexOf(cam);
      const eye = at >= 0 ? at : i;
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
      this.limit(t, [e]);
      renderer.setRenderTarget(t);
      renderer.render(source, e);
      this.quad.material.uniforms[eye === 0 ? 'map0' : 'map1']!.value = t.texture;
    }
    renderer.setClearColor(this.clearColor, clearAlpha);
    renderer.autoClear = autoClear;
    renderer.xr.enabled = xrEnabled;
    renderer.setRenderTarget(target);
  }

  /**
   * Both eyes into one two-layer image in a single multiview draw. False (nothing drawn) when the
   * browser has no multiview extension or the two eyes differ in size.
   */
  private drawMultiview(
    renderer: WebGLRenderer,
    cams: (PerspectiveCamera & { viewport?: { z: number; w: number } })[],
    source: CutSplatMesh,
  ): boolean {
    const gl = renderer.getContext() as WebGL2RenderingContext;
    type Multiview = {
      framebufferTextureMultiviewOVR(t: number, a: number, tex: WebGLTexture, l: number, b: number, n: number): void;
    };
    // three keeps per-view matrices only when OCULUS_multiview is there (Quest), whatever else is.
    if (!renderer.extensions.has('OCULUS_multiview')) return false;
    const ext = renderer.extensions.get('OCULUS_multiview') as Multiview;
    const [a, b] = cams as [(typeof cams)[0], (typeof cams)[0]];
    if (a.viewport && b.viewport && (a.viewport.z !== b.viewport.z || a.viewport.w !== b.viewport.w)) return false;
    if (a.viewport && a.viewport.z > 0) this.size.set(a.viewport.z, a.viewport.w);
    else renderer.getDrawingBufferSize(this.size);
    const w = Math.max(1, Math.round(this.size.x * this.scale)),
      h = Math.max(1, Math.round(this.size.y * this.scale));
    let m = this.multi;
    if (!m || m.target.width !== w || m.target.height !== h || m.gl !== gl) {
      this.disposeMulti();
      debugLog.live.splatLowRes = `${w}x${h} per eye (${Math.round(this.scale * 100)}% of ${this.size.x}x${this.size.y})`;
      const target = new WebGLRenderTarget(w, h, { type: HalfFloatType, depthBuffer: false, stencilBuffer: false });
      // An ordinary target, then its colour swapped for a two-layer image attached for multiview.
      renderer.setRenderTarget(target);
      const layers = gl.createTexture()!;
      // Bound behind three's back: put back what three thinks is bound on this unit afterwards.
      const bound = gl.getParameter(gl.TEXTURE_BINDING_2D_ARRAY) as WebGLTexture | null;
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, layers);
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA16F, w, h, 2);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      ext.framebufferTextureMultiviewOVR(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, layers, 0, 0, 2);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, bound);
      const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      if (!complete) {
        gl.deleteTexture(layers);
        target.dispose();
        debugLog.live.splatLowResPass = 'multiview target incomplete: one pass per eye';
        return false;
      }
      // From here three draws into it with its multiview shaders (two views, matrices per view).
      Object.assign(target, { isWebGLMultiviewRenderTarget: true, numViews: 2 });
      m = this.multi = { target, layers, map: new ExternalTexture(layers), gl };
    }
    for (let i = 0; i < 2; i++) {
      const cam = cams[i]!,
        e = this.eyes[i]! as PerspectiveCamera & { viewport: Vector4 };
      e.projectionMatrix.copy(cam.projectionMatrix);
      e.projectionMatrixInverse.copy(cam.projectionMatrixInverse);
      e.matrixWorld.copy(cam.matrixWorld);
      e.matrixWorldInverse.copy(cam.matrixWorldInverse);
      e.viewport.set(0, 0, w, h);
    }
    this.both.projectionMatrix.copy(a.projectionMatrix);
    this.both.matrixWorld.copy(a.matrixWorld);
    this.both.matrixWorldInverse.copy(a.matrixWorldInverse);
    source.renderSizeOverride = source.renderSizeOverride ?? new Vector2();
    source.renderSizeOverride.set(w, h);
    // three draws an ArrayCamera in one multiview pass only on its XR path: enabled, multiview, and (so it
    // keeps this camera and adds nothing of the session's) not presenting.
    const xr = renderer.xr as typeof renderer.xr & { isMultiview: boolean };
    const was = { enabled: xr.enabled, presenting: xr.isPresenting, multiview: xr.isMultiview };
    const autoClear = renderer.autoClear;
    const clearAlpha = renderer.getClearAlpha();
    renderer.getClearColor(this.clearColor);
    try {
      xr.enabled = true;
      xr.isPresenting = false;
      xr.isMultiview = true;
      renderer.autoClear = true;
      renderer.setClearColor(0x000000, 0);
      this.limit(m.target, this.eyes);
      renderer.setRenderTarget(m.target);
      renderer.render(source, this.both);
    } finally {
      xr.enabled = was.enabled;
      xr.isPresenting = was.presenting;
      xr.isMultiview = was.multiview;
      renderer.autoClear = autoClear;
      renderer.setClearColor(this.clearColor, clearAlpha);
    }
    this.quad.material.uniforms.maps!.value = m.map;
    return true;
  }

  private disposeMulti(): void {
    if (!this.multi) return;
    this.multi.gl.deleteTexture(this.multi.layers);
    this.multi.target.dispose();
    this.multi.map.dispose();
    this.multi = null;
  }

  dispose(): void {
    this.show(null, false);
    this.disposeMulti();
    for (const t of this.targets) t.dispose();
    this.targets.length = 0;
    this.quad.geometry.dispose();
    this.quad.material.dispose();
    this.quad.removeFromParent();
  }
}
