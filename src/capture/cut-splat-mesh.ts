import {
  type Camera,
  CustomBlending,
  DataTexture,
  DoubleSide,
  FloatType,
  GLSL3,
  GreaterDepth, LessEqualDepth,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  DynamicDrawUsage,
  Float32BufferAttribute,
  Mesh,
  NearestFilter,
  OneFactor,
  OneMinusSrcAlphaFactor,
  RGBAFormat,
  RGBAIntegerFormat,
  UnsignedIntType,
  ShaderMaterial,
  type WebGLRenderer,
  Vector2,
} from '@iwsdk/core';
import {HIDDEN_CLIP_GLSL,hiddenClip} from './hidden-portals.js';
import { CLIP_DECLS, revealClip } from './reveal-clip.js';
import { REVEAL_ORDER, testOpeningStencil,HIDDEN_ORDER, testScanStencil } from './reveal-pass.js';
import { FLOATS_PER_SPLAT, PACKED_UINTS_PER_SPLAT, packSplats } from '../core/cutSplatData.js';
import { splatWork } from '../app/perf-probe.js';
import { splatSettings } from './splat-settings.js';

/**
 * Draws one cut-out set (CutSplatWorker's output) with Hyperscape's
 * RayQuadratic kernel: a single instanced draw of fixed, pre-sorted,
 * colour-baked splats, with the see-through clip. No per-frame processing,
 * sorting or readback, unlike a general splat renderer: the set only changes
 * when the cuts do.
 *
 * It is an ordinary ShaderMaterial, so with multiview stereo three.js gives
 * each eye its own modelView, projection and view matrices: one draw, correct
 * per-eye geometry and clipping.
 */
/** Texels per row of the data texture (a multiple of 4: a splat's four texels never wrap). */
const DATA_WIDTH = 4096;

const vertexShader = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp usampler2D;

#if PACKED
// Two texels a splat (see packSplats): centre (float bits) + opacity and scale x (halves); the rest in halves.
uniform usampler2D splatData;
#else
uniform sampler2D splatData;
#endif
uniform vec2 renderSize;
#if ORDERED
in uint drawIndex;
#define SPLAT int(drawIndex)
#else
#define SPLAT gl_InstanceID
#endif

out vec4 vRgba;
out vec2 vSplatUv;
flat out float vCenterLength;

${CLIP_DECLS}
${HIDDEN_CLIP_GLSL}
uniform bool hiddenMode;
uniform bool snapshotMode;

// The rest of a splat's data: rotation t1 (xyzw), scales, colour t3.rgb.
#if PACKED
#define READ_REST \
    uvec4 p1 = texelFetch(splatData, at + ivec2(1, 0), 0); \
    vec2 h0 = unpackHalf2x16(p1.x), h1 = unpackHalf2x16(p1.y), h2 = unpackHalf2x16(p1.z), h3 = unpackHalf2x16(p1.w); \
    vec3 scales = vec3(alphaScaleX.y, h0); \
    vec4 t3 = vec4(h1, h2.x, 0.0); \
    vec3 qxyz = vec3(h2.y, h3); \
    vec4 t1 = vec4(qxyz, sqrt(max(0.0, 1.0 - dot(qxyz, qxyz))));
#else
#define READ_REST \
    vec4 t1 = texelFetch(splatData, at + ivec2(1, 0), 0); \
    vec3 scales = texelFetch(splatData, at + ivec2(2, 0), 0).xyz; \
    vec4 t3 = texelFetch(splatData, at + ivec2(3, 0), 0);
#endif

mat3 quatToMat3(vec4 q) {
    float x = q.x, y = q.y, z = q.z, w = q.w;
    return mat3(
        1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y + w * z), 2.0 * (x * z - w * y),
        2.0 * (x * y - w * z), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z + w * x),
        2.0 * (x * z + w * y), 2.0 * (y * z - w * x), 1.0 - 2.0 * (x * x + y * y)
    );
}

void main() {
    // Not drawn unless the checks below all pass. One exit at the end (a chain
    // of early returns misrenders on some shader compilers): nested blocks only.
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    vRgba = vec4(0.0);
    vSplatUv = vec2(0.0);
    vCenterLength = 1.0;
#if PACKED
    int base = SPLAT * 2;
    ivec2 at = ivec2(base % ${DATA_WIDTH}, base / ${DATA_WIDTH});
    uvec4 p0 = texelFetch(splatData, at, 0);
    vec3 center = uintBitsToFloat(p0.xyz);
    vec2 alphaScaleX = unpackHalf2x16(p0.w);
    float alpha = alphaScaleX.x;
#else
    int base = SPLAT * 4;
    ivec2 at = ivec2(base % ${DATA_WIDTH}, base / ${DATA_WIDTH});
    vec4 t0 = texelFetch(splatData, at, 0);
    vec3 center = t0.xyz;
    float alpha = t0.w;
#endif
    vec3 viewCenter = (modelViewMatrix * vec4(center, 1.0)).xyz;
    if (snapshotMode) {
      READ_REST
      mat3 R=mat3(modelViewMatrix)*quatToMat3(t1);
      vec3 x=R[0]*scales.x,y=R[1]*scales.y,z=R[2]*scales.z;
      float a=x.x*x.x+y.x*y.x+z.x*z.x,b=x.x*x.y+y.x*y.y+z.x*z.y,d=x.y*x.y+y.y*y.y+z.y*z.y;
      float angle=.5*atan(2.*b,a-d),ca=cos(angle),sa=sin(angle);
      vec2 u=vec2(ca,sa),v=vec2(-sa,ca);
      float l0=max(1e-9,a*ca*ca+2.*b*ca*sa+d*sa*sa),l1=max(1e-9,a*sa*sa-2.*b*ca*sa+d*ca*ca);
      vSplatUv=position.xy*3.;vCenterLength=1e6;vRgba=vec4(t3.rgb,alpha);
      gl_Position=projectionMatrix*vec4(viewCenter+vec3(u*sqrt(l0)*vSplatUv.x+v*sqrt(l1)*vSplatUv.y,0.),1.);
    } else {
    // Cheap checks first, from the centre alone: in front of the eye, on screen, seen through a cut.
    vec4 clipCenter = projectionMatrix * vec4(viewCenter, 1.0);
    float clip = 1.4 * clipCenter.w;
    bool keep = viewCenter.z < 0.0 && abs(clipCenter.z) < clipCenter.w && abs(clipCenter.x) <= clip && abs(clipCenter.y) <= clip;
#if EARLY_REJECT
    if (keep && (hiddenMode || revealCount > 0)) {
#else
    if (hiddenMode || revealCount > 0) {
#endif
        mat3 revealRot = transpose(mat3(viewMatrix));
        vec3 revealP = revealRot * (viewCenter - viewMatrix[3].xyz);
        vec3 revealE = revealRot * (-viewMatrix[3].xyz);
        keep = keep && (hiddenMode?hiddenShows(revealP,revealE):revealShows(revealP, revealE));
    }
    // The rest of the splat's data and the kernel only for splats still kept
    // (with EARLY_REJECT 0, for every splat, as before: to compare on a headset).
#if EARLY_REJECT
    if (keep) {
#else
    {
#endif
    READ_REST

    // RayQuadratic, as Hyperscape, in view space.
    // The splat's rotation into this eye's view: R; R^T takes view vectors into the splat's frame.
    mat3 R = mat3(modelViewMatrix) * quatToMat3(t1);
    vec3 p = viewCenter * R;
    vec2 focal = 0.5 * renderSize * vec2(projectionMatrix[0][0], projectionMatrix[1][1]);
    vec3 s = scales;
    vec3 f = sqrt(s * s + vec3(0.1 * dot(p, p) / abs(focal.x * focal.y)));
    vec3 whitened = p / f;
    float c = max(length(whitened), 1e-6);
    float splatOpacity = alpha * length(p * s.yzx * s.zxy) / (f.x * f.y * f.z * c);
    keep = keep && c > 0.00001 && splatOpacity >= 0.05;
    vec3 normal = whitened / c;
    float signZ = normal.z > 0.0 ? 1.0 : -1.0;
    vec3 v = normal + vec3(0.0, 0.0, signZ);
    vec3 u = R * (f * (2.0 * v * v.x / dot(v, v) - vec3(1.0, 0.0, 0.0)) * signZ);
    vec3 w = R * (f * (2.0 * v * v.y / dot(v, v) - vec3(0.0, 1.0, 0.0)));
    float a = dot(u, u), b = dot(u, w), d = dot(w, w);
    float angle = (abs(a - d) + abs(b) > 1e-16) ? 0.5 * atan(2.0 * b, a - d) : 0.0;
    float ca = cos(angle), sa = sin(angle);
    vec3 qa = u * ca + w * sa, qb = -u * sa + w * ca;
    // The quad reaches where the splat fades to ALPHA_CUTOFF/255 (1 by default): a higher cutoff, smaller quads.
    float k = 9.0 - 9.0 * (float(ALPHA_CUTOFF) / 255.0) / max(splatOpacity, 1e-6);
    keep = keep && k > 0.0 && c * c > k;
    float extent = sqrt(max(k * c * c / max(c * c - k, 1e-6), 0.0));
    if (splatOpacity < 0.20) splatOpacity *= 1.0 - clamp((-viewCenter.z - 5.0) / 4.0, 0.0, 1.0);
    keep = keep && splatOpacity >= 0.05;
    // Radius in eye pixels, using the projected footprint's two axes.
    // The larger axis is conservative for thin, long splats.
    vec2 ndc = clipCenter.xy / max(clipCenter.w, 1e-6);
    vec3 radiusA = qa * extent, radiusB = qb * extent;
    vec4 clipA = projectionMatrix * vec4(viewCenter + radiusA, 1.0);
    vec4 clipB = projectionMatrix * vec4(viewCenter + radiusB, 1.0);
    float radiusPx = max(length((clipA.xy / max(clipA.w, 1e-6) - ndc) * renderSize * 0.5),
                         length((clipB.xy / max(clipB.w, 1e-6) - ndc) * renderSize * 0.5));
    keep = keep && radiusPx >= 0.5;
    if (keep) {
        vRgba = vec4(t3.rgb, splatOpacity);
        vCenterLength = c;
        vSplatUv = extent * position.xy;
        gl_Position = projectionMatrix * vec4(viewCenter + qa * vSplatUv.x + qb * vSplatUv.y, 1.0);
    }
    }
    }
}
`;

const fragmentShader = /* glsl */ `
precision highp float;
in vec4 vRgba;
in vec2 vSplatUv;
flat in float vCenterLength;
layout(location = 0) out highp vec4 fragColor;

void main() {
    float radial = dot(vSplatUv, vSplatUv), c2 = vCenterLength * vCenterLength;
    float d = radial / (1.0 + radial / c2);
    float alpha = vRgba.a * (1.0 - d / 9.0);
    if (alpha < float(ALPHA_CUTOFF) / 255.0) discard;
    fragColor = vec4(vRgba.rgb * alpha, alpha);
}
`;

export class CutSplatMesh extends Mesh<InstancedBufferGeometry, ShaderMaterial> {
  readonly count: number;
  /** The pixel size to draw for, when drawn somewhere other than the eye (see LowResSplats). */
  renderSizeOverride: Vector2 | null = null;
  /** GPU memory its data texture takes, bytes. */
  readonly bytes: number;
  private readonly texture: DataTexture;

  /**
   * data: the set as cutSplatData builds it (FLOATS_PER_SPLAT floats a splat),
   * or already packed (a Uint32Array, see packSplats). Float data is packed
   * here when `packed`. hidden: the layer it is of what stands in for a hidden
   * object; those are drawn in the order setOrder gives, as seen from the head.
   */
  constructor(data: Float32Array | Uint32Array, hidden: 'under' | 'over' | false = false, packed = data instanceof Uint32Array || splatSettings.packed > 0) {
    const count = data instanceof Uint32Array ? data.length / PACKED_UINTS_PER_SPLAT : data.length / FLOATS_PER_SPLAT;
    const texels = Math.max(4, count * (packed ? 2 : 4));
    const height = Math.ceil(texels / DATA_WIDTH);
    let pixels: Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>;
    let texture: DataTexture;
    if (packed) {
      pixels = new Uint32Array(DATA_WIDTH * height * 4);
      if (data instanceof Uint32Array) pixels.set(data);
      else packSplats(data, pixels);
      texture = new DataTexture(pixels, DATA_WIDTH, height, RGBAIntegerFormat, UnsignedIntType);
      texture.internalFormat = 'RGBA32UI';
    } else {
      if (data instanceof Uint32Array) throw new Error('packed splat data needs the packed renderer');
      pixels = new Float32Array(DATA_WIDTH * height * 4);
      pixels.set(data);
      texture = new DataTexture(pixels, DATA_WIDTH, height, RGBAFormat, FloatType);
    }
    texture.minFilter = texture.magFilter = NearestFilter;
    texture.generateMipmaps = false;
    texture.needsUpdate = true;
    // Once on the GPU, the copy here is not needed again (nothing re-uploads it): let it go.
    texture.onUpdate = () => {
      (texture.image as { data: Float32Array | Uint32Array | null }).data = null;
    };

    const geometry = new InstancedBufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    geometry.instanceCount = count;
    if (hidden) {
      const order = new InstancedBufferAttribute(Uint32Array.from({ length: count }, (_, i) => i), 1);
      order.setUsage(DynamicDrawUsage);
      geometry.setAttribute('drawIndex', order);
    }

    const material = new ShaderMaterial({
      ...(hidden ? testScanStencil : testOpeningStencil),
      glslVersion: GLSL3,
      defines: { ORDERED: hidden ? 1 : 0, EARLY_REJECT: splatSettings.early ? 1 : 0, PACKED: packed ? 1 : 0, ALPHA_CUTOFF: splatSettings.cutoff },
      vertexShader,
      fragmentShader,
      // The clip uniforms are shared with the RevealSystem (same value objects).
      uniforms: { ...revealClip,...hiddenClip,hiddenMode:{value:!!hidden},snapshotMode:{value:false}, splatData: { value: texture }, renderSize: { value: new Vector2(1, 1) } },
      transparent: false,
      // A splat's quad follows its own axes, so it can face either way.
      side: DoubleSide,
      depthWrite: false,
      depthTest: hidden !== 'under',
      depthFunc: hidden?LessEqualDepth:GreaterDepth,
      blending: CustomBlending,
      blendSrc: OneFactor,
      blendDst: OneMinusSrcAlphaFactor,
    });
    super(geometry, material);
    this.name = hidden ? 'HiddenRegionSplats:' + hidden : 'CutSplats';
    this.count = count;
    this.bytes = pixels.byteLength;
    this.texture = texture;
    this.frustumCulled = false;
    this.renderOrder = hidden === 'under' ? HIDDEN_ORDER.under : hidden ? HIDDEN_ORDER.splats : REVEAL_ORDER.splats;
  }

  /** The kernel's footprint depends on the eye's pixel size. */
  override onBeforeRender = (renderer: WebGLRenderer, _scene: unknown, camera: Camera): void => {
    // For the perf probe: each call is one draw (both eyes at once under multiview).
    splatWork.draws++;
    splatWork.splatsDrawn += this.count;
    const size = this.material.uniforms.renderSize!.value as Vector2;
    if (this.renderSizeOverride) {
      size.copy(this.renderSizeOverride);
      return;
    }
    const cams = (camera as Camera & { cameras?: (Camera & { viewport?: { z: number; w: number } })[] }).cameras;
    const vp = cams?.[0]?.viewport;
    if (vp && vp.z > 0) size.set(vp.z, vp.w);
    else renderer.getDrawingBufferSize(size);
  };

  /** Back to front for where the head is now (hidden layers only). */
  setOrder(order: Uint32Array): void {
    const a = this.geometry.getAttribute('drawIndex') as InstancedBufferAttribute | undefined;
    if (!a || order.length !== a.array.length) return;
    a.array.set(order);
    a.needsUpdate = true;
  }

  /** Uploads the data texture now (it would otherwise go up on the first draw, in the frame that shows it); ms on the main thread. */
  upload(renderer: WebGLRenderer): number {
    const t0 = performance.now();
    renderer.initTexture(this.texture);
    return performance.now() - t0;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
    this.texture.dispose();
    this.removeFromParent();
  }
}
