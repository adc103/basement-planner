import { say } from '../app/say.js';
import {
  AlwaysDepth,
  BackSide,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  CustomBlending,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  OneFactor,
  ZeroFactor,
  DoubleSide,
  EdgesGeometry,
  FrontSide,
  OneMinusSrcAlphaFactor,
  SrcAlphaFactor,
  GLSL3,
  Group,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  ShapeUtils,
  SRGBColorSpace,
  Vector2,
  Vector3,
  Vector4,
  VisibilityState,
  WebGLRenderTarget,
  createSystem,
  type Entity,
  type World,
  type WebGLRenderer,
} from '@iwsdk/core';
import { statusBus } from '../app/status-bus.js';
import { interaction } from '../input/interaction-router.js';
import { AppState, Selection } from '../app-state-component.js';
import { appContext } from '../app/context.js';
import { planSpace, PLAN_SPACE, planSpaceEntity, roomState } from '../app/plan-space.js';
import { reportDrawn } from '../app/show-layers.js';
import { loadAIConfig, canInpaint, imageModelFor } from '../ai/config.js';
import { readFill, writeFill } from './fill-cache.js';
import { inpaintSurface, type InpaintSurface } from '../ai/inpaint.js';
import { captureService } from '../capture/capture-service.js';
import { SplatSystem } from '../capture/splat-system.js';
import type { CutSplatMesh } from '../capture/cut-splat-mesh.js';
import { HIDDEN_ORDER, writeHiddenStencil, testHiddenStencil, testRingStencil, testScanStencil, writeScanStencil } from '../capture/reveal-pass.js';
import {
  hiddenPortalState,
  syncReadyHiddenRegions,
  writeHiddenClip,
  MAX_HIDDEN_SCAN_REGIONS,
} from '../capture/hidden-portals.js';
import {
  hiddenRegionDistance,
  hiddenShare,
  hiddenBoundsSignature,
  sameHiddenBounds,
  HIDDEN_EXCLUSION_PAD_IN,
} from '../core/hidden-regions.js';
import { worldToPlan, planToWorld } from '../core/alignment.js';
import { floorRegions } from '../core/flooring.js';
import { wallEnds } from '../core/ops.js';
import { INCH_M } from '../core/units.js';
import { FINISH_COLORS } from '../core/plan2d.js';
import type { HiddenRegion, Plan, Wall } from '../core/plan.js';
import { computeFootprints, wallPrisms } from '../core/wallGeometry.js';
import { prismPositions } from '../core/prismMesh.js';
import { holedWallTriangles } from '../core/wallHoles.js';
import type { HideFill, HideTarget } from '../core/hide-fill.js';
import { floorTexture } from './floor-texture.js';
import { applyPhysicalUV, ProceduralMaterialCache } from './procedural-materials.js';

export const NO_SCAN_HINT =
  'No scan loaded - showing planned room clear-out. Enable a floor/wall finish or load a Hyperscape scan for realistic fill. Physical objects remain.';
export const FILLING_HINT = 'Hiding it. Rebuilding what is behind it from your scan. The real object is still there.';
export const FILLED_HINT = 'Hidden, filled in from your scan. The real object is still there; do not walk through it.';
export const NO_FILL_HINT = 'The scan could not fill this in, so it shows the planned finishes. The real object is still there.';
const SAFE_HINT = 'Visual removal only. Real objects are still present; do not walk through them.';
const SIZE = 512;
export const HIDDEN_SNAPSHOT_BACKGROUND = 0x55524e;
export const HIDDEN_CONTEXT_SCALE = 2.5;
export const HIDDEN_FEATHER_IN = 3;
const SNAPSHOT_DISTANCE = 12,
  SNAPSHOT_HALF_SLAB = 0.35;
const safetyStatus = new Map<string, string>();
const nearbyRegions = new Set<string>();
const PROXIMITY_HINT = 'Getting close. Showing the real object.';
export function hiddenRegionStatus(id: string): string {
  return nearbyRegions.has(id) ? PROXIMITY_HINT : (safetyStatus.get(id) ?? SAFE_HINT);
}
export function alignedCapture(): boolean {
  return !!captureService.current?.meta.hasSplat && !!captureService.current.meta.pose && roomState.ready;
}

interface PatchSpec {
  surface: InpaintSurface;
  center: Vector3;
  normal: Vector3;
  up: Vector3;
  width: number;
  height: number;
  maskWidth: number;
  maskHeight: number;
  offsetX: number;
  offsetY: number;
  yaw: number;
  floor: boolean;
}
interface Patch {
  mesh: Mesh<PlaneGeometry, MeshBasicMaterial>;
  texture: CanvasTexture;
}
/** What the scan gives in place of a hidden object, as drawn. */
interface Shown {
  /** Tightest first, so each one's depth leaves the next in front of it. */
  masks: Mesh<BufferGeometry, MeshBasicMaterial>[];
  backing: Mesh<BufferGeometry, MeshBasicMaterial>;
  block: Mesh<BufferGeometry, MeshBasicMaterial>;
  pictures: Mesh<BufferGeometry, MeshBasicMaterial>[];
  geometries: BufferGeometry[];
  textures: DataTexture[];
}
const triangles = (positions: Float32Array) => new BufferGeometry().setAttribute('position', new BufferAttribute(positions, 3));
/** Blending over what is there without letting the real object show through. */
const patchBlending = {
  blending: CustomBlending,
  blendSrc: SrcAlphaFactor,
  blendDst: OneMinusSrcAlphaFactor,
  blendSrcAlpha: ZeroFactor,
  blendDstAlpha: OneFactor,
} as const;
function showFill(fill: HideFill): Shown {
  const geometries = [...fill.masks, fill.block].map(triangles), textures: DataTexture[] = [], block = geometries.at(-1)!;
  const make = (g: BufferGeometry, m: MeshBasicMaterial, order: number, name: string) => {
    const mesh = new Mesh(g, m);
    mesh.name = name + ':' + fill.id;
    mesh.renderOrder = order;
    mesh.frustumCulled = false;
    mesh.visible = false;
    return mesh;
  };
  const masks = fill.masks
    .map((_, k) => make(geometries[k]!, new MeshBasicMaterial({ ...writeScanStencil(k), colorWrite: false, depthWrite: true, side: DoubleSide }), HIDDEN_ORDER.mask - k * 0.01, 'HiddenFillMask'))
    .reverse();
  const backing = make(
    geometries[0]!,
    new MeshBasicMaterial({ ...testScanStencil, depthTest: false, depthWrite: false, side: DoubleSide, toneMapped: false }),
    HIDDEN_ORDER.backing,
    'HiddenFillBacking',
  );
  backing.userData.color = new Color().setRGB(...fill.mean, SRGBColorSpace);
  const pictures = fill.pictures.map((p) => {
    const h = p.span / 2, at = (a: number, b: number) => [0, 1, 2].map((k) => p.origin[k]! + p.u[k]! * a + p.v[k]! * b);
    const g = triangles(new Float32Array([at(-h, -h), at(h, -h), at(h, h), at(-h, -h), at(h, h), at(-h, h)].flat()));
    g.setAttribute('uv', new BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1]), 2));
    geometries.push(g);
    const map = new DataTexture(p.rgba as Uint8Array<ArrayBuffer>, p.size, p.size);
    map.colorSpace = SRGBColorSpace;
    map.magFilter = LinearFilter;
    map.minFilter = LinearMipmapLinearFilter;
    map.generateMipmaps = true;
    map.anisotropy = 4;
    map.needsUpdate = true;
    textures.push(map);
    return make(g, new MeshBasicMaterial({ ...testScanStencil, ...patchBlending, map, side: DoubleSide, depthWrite: false, toneMapped: false }), HIDDEN_ORDER.patches, 'HiddenFillPicture');
  });
  return {
    masks,
    backing,
    block: make(block, new MeshBasicMaterial({ ...testScanStencil, colorWrite: false, depthWrite: true, side: DoubleSide }), HIDDEN_ORDER.block, 'HiddenFillBlock'),
    pictures,
    geometries,
    textures,
  };
}
const shownMeshes = (s: Shown) => [...s.masks, s.backing, s.block, ...s.pictures];
function disposeShown(s: Shown): void {
  for (const m of shownMeshes(s)) {
    m.removeFromParent();
    m.material.dispose();
  }
  for (const g of s.geometries) g.dispose();
  for (const t of s.textures) t.dispose();
}
function disposePatch(p: Patch): void {
  p.mesh.removeFromParent();
  p.mesh.geometry.dispose();
  p.mesh.material.dispose();
  p.texture.dispose();
}
interface Entry {
  region: HiddenRegion;
  mask: Mesh;
  entity: Entity;
  backdrop: Mesh<BoxGeometry, MeshBasicMaterial>;
  border: LineSegments<EdgesGeometry, LineBasicMaterial>;
  /** Rebuilt from the scan, always there once the scan is lined up. */
  shown?: Shown;
  /** An image model's version of the same surfaces, when asked for. */
  patches: Patch[];
  wantsImage: boolean;
  request?: AbortController;
  attempted: boolean;
  scanKey: string;
  /** What the current or requested fill was made for. */
  specs: PatchSpec[];
  /** Regenerate was asked for: skip the saved images. */
  fresh: boolean;
  /** Close enough that all of the real object shows. */
  safe: boolean;
  /** How much of the height is hidden now, 1 for all of it. */
  share: number;
}

/** Match the square image's physical scale on both axes and keep only splats
 * within 35 cm of the target surface (not the opposite wall or ceiling). */
export function configureHiddenSnapshotCamera(cam: OrthographicCamera, width: number, height: number): void {
  const span = Math.max(width, height);
  cam.left = -span / 2;
  cam.right = span / 2;
  cam.top = span / 2;
  cam.bottom = -span / 2;
  cam.near = SNAPSHOT_DISTANCE - SNAPSHOT_HALF_SLAB;
  cam.far = SNAPSHOT_DISTANCE + SNAPSHOT_HALF_SLAB;
  cam.updateProjectionMatrix();
}

/** The mask and returned patch share the square snapshot's pixels-per-meter.
 * Image Y grows downward, opposite the camera's up direction. */
export function hiddenSnapshotMask(
  spec: Pick<PatchSpec, 'width' | 'height' | 'maskWidth' | 'maskHeight' | 'offsetX' | 'offsetY'>,
) {
  const span = Math.max(spec.width, spec.height),
    scale = SIZE / span;
  const mw = spec.maskWidth * scale,
    mh = spec.maskHeight * scale;
  return { mw, mh, x: (SIZE - mw) / 2 + spec.offsetX * scale, y: (SIZE - mh) / 2 - spec.offsetY * scale };
}

/** Binary mask in the same pixel coordinates as the scan: every pixel inside
 * the padded footprint, including unobserved/white scan voids, is regenerated. */
export function hiddenMaskPixels(
  spec: Pick<PatchSpec, 'width' | 'height' | 'maskWidth' | 'maskHeight' | 'offsetX' | 'offsetY'>,
): Uint8ClampedArray {
  const { x, y, mw, mh } = hiddenSnapshotMask(spec),
    data = new Uint8ClampedArray(SIZE * SIZE * 4);
  for (let row = 0; row < SIZE; row++)
    for (let col = 0; col < SIZE; col++) {
      const i = (row * SIZE + col) * 4,
        value = col + 0.5 >= x && col + 0.5 < x + mw && row + 0.5 >= y && row + 0.5 < y + mh ? 255 : 0;
      data[i] = data[i + 1] = data[i + 2] = value;
      data[i + 3] = 255;
    }
  return data;
}

/** Smooth physical-width feather, independent of snapshot pixel density. */
export function featherPatchAlpha(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  featherX: number,
  featherY: number,
): void {
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const d = Math.max(
        0,
        Math.min(
          1,
          Math.min(x, width - 1 - x) / Math.max(1, featherX),
          Math.min(y, height - 1 - y) / Math.max(1, featherY),
        ),
      );
      const a = d * d * (3 - 2 * d);
      const i = (y * width + x) * 4 + 3;
      data[i] = Math.round(data[i] * a);
    }
}

/** Reusable offscreen orthographic renderer. A temporary proxy shares only the
 * scan geometry/material; every renderer setting is restored in finally. */
export class HiddenSnapshotRenderer {
  readonly target = new WebGLRenderTarget(SIZE, SIZE, { depthBuffer: true, stencilBuffer: false });
  private readonly camera = new OrthographicCamera(
    -1,
    1,
    1,
    -1,
    SNAPSHOT_DISTANCE - SNAPSHOT_HALF_SLAB,
    SNAPSHOT_DISTANCE + SNAPSHOT_HALF_SLAB,
  );
  private readonly scene = new Scene();
  private readonly pixels = new Uint8Array(SIZE * SIZE * 4);
  private readonly eye = new Vector3();
  private readonly aim = new Vector3();
  private readonly color = new Color();
  private readonly viewport = new Vector4();
  private readonly scissor = new Vector4();
  /** pictures: surfaces already rebuilt from the scan, which the image model then starts from. */
  snapshot(renderer: WebGLRenderer, scan: CutSplatMesh, spec: PatchSpec, pictures: readonly Mesh<BufferGeometry, MeshBasicMaterial>[] = []): HTMLCanvasElement {
    const cam = this.camera;
    configureHiddenSnapshotCamera(cam, spec.width, spec.height);
    planSpace.updateWorldMatrix(true, false);
    this.aim.copy(spec.center);
    planSpace.localToWorld(this.aim);
    this.eye.copy(spec.normal).multiplyScalar(SNAPSHOT_DISTANCE).add(spec.center);
    planSpace.localToWorld(this.eye);
    cam.position.copy(this.eye);
    cam.up.copy(spec.up).transformDirection(planSpace.matrixWorld);
    cam.lookAt(this.aim);
    cam.updateMatrixWorld(true);
    scan.updateWorldMatrix(true, false);
    const proxy = new Mesh(scan.geometry, scan.material);
    proxy.matrixAutoUpdate = false;
    proxy.matrix.copy(scan.matrixWorld);
    proxy.frustumCulled = false;
    this.scene.add(proxy);
    const copies = pictures.map((p) => {
      const copy = new Mesh(p.geometry, new MeshBasicMaterial({ map: p.material.map, transparent: true, side: DoubleSide, depthTest: false, depthWrite: false, toneMapped: false }));
      p.updateWorldMatrix(true, false);
      copy.matrixAutoUpdate = false;
      copy.matrix.copy(p.matrixWorld);
      copy.frustumCulled = false;
      copy.renderOrder = proxy.renderOrder + 1;
      this.scene.add(copy);
      return copy;
    });
    const mat = scan.material,
      stencil = mat.stencilWrite,
      depth = mat.depthTest,
      mode = mat.uniforms.snapshotMode.value;
    const oldTarget = renderer.getRenderTarget(),
      oldXR = renderer.xr.enabled,
      alpha = renderer.getClearAlpha(),
      auto = renderer.autoClear,
      scissorTest = renderer.getScissorTest();
    renderer.getClearColor(this.color);
    renderer.getViewport(this.viewport);
    renderer.getScissor(this.scissor);
    try {
      renderer.xr.enabled = false;
      mat.stencilWrite = false;
      mat.depthTest = false;
      mat.uniforms.snapshotMode.value = true;
      renderer.setRenderTarget(this.target);
      renderer.setViewport(0, 0, SIZE, SIZE);
      renderer.setScissorTest(false);
      renderer.setClearColor(HIDDEN_SNAPSHOT_BACKGROUND, 1);
      renderer.autoClear = true;
      renderer.render(this.scene, cam);
      renderer.readRenderTargetPixels(this.target, 0, 0, SIZE, SIZE, this.pixels);
    } finally {
      this.scene.remove(proxy, ...copies);
      for (const c of copies) c.material.dispose();
      mat.stencilWrite = stencil;
      mat.depthTest = depth;
      mat.uniforms.snapshotMode.value = mode;
      renderer.setRenderTarget(oldTarget);
      renderer.setViewport(this.viewport);
      renderer.setScissor(this.scissor);
      renderer.setScissorTest(scissorTest);
      renderer.setClearColor(this.color, alpha);
      renderer.autoClear = auto;
      renderer.xr.enabled = oldXR;
    }
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = SIZE;
    const ctx = canvas.getContext('2d')!;
    const image = ctx.createImageData(SIZE, SIZE);
    for (let y = 0; y < SIZE; y++)
      image.data.set(this.pixels.subarray((SIZE - 1 - y) * SIZE * 4, (SIZE - y) * SIZE * 4), y * SIZE * 4);
    ctx.putImageData(image, 0, 0);
    return canvas;
  }
  dispose(): void {
    this.target.dispose();
  }
}

export function specForFloor(r: HiddenRegion): PatchSpec {
  const maskWidth = (r.width + 2 * HIDDEN_EXCLUSION_PAD_IN) * INCH_M,
    maskHeight = (r.depth + 2 * HIDDEN_EXCLUSION_PAD_IN) * INCH_M;
  return {
    surface: 'floor',
    center: new Vector3(r.x * INCH_M, 0.008, r.y * INCH_M),
    normal: new Vector3(0, 1, 0),
    up: new Vector3(Math.sin(r.yaw), 0, -Math.cos(r.yaw)),
    width: maskWidth * HIDDEN_CONTEXT_SCALE,
    height: maskHeight * HIDDEN_CONTEXT_SCALE,
    maskWidth,
    maskHeight,
    offsetX: 0,
    offsetY: 0,
    yaw: r.yaw,
    floor: true,
  };
}
/** Build a separate aligned patch for each nearby physical wall face. */
export function specsForWalls(plan: Plan, r: HiddenRegion): PatchSpec[] {
  const result: PatchSpec[] = [];
  for (const wall of plan.walls) {
    if (wall.kind !== 'existing' || wall.demolish) continue;
    const spec = specForWall(plan, r, wall);
    if (spec) result.push(spec);
  }
  return result;
}
function specForWall(plan: Plan, r: HiddenRegion, best: Wall): PatchSpec | undefined {
  const { a, b } = wallEnds(plan, best),
    len = Math.hypot(b.x - a.x, b.y - a.y);
  if (len < 1) return;
  const dx = (b.x - a.x) / len,
    dz = (b.y - a.y) / len,
    along = (r.x - a.x) * dx + (r.y - a.y) * dz,
    v = (r.x - a.x) * -dz + (r.y - a.y) * dx;
  const c = Math.cos(r.yaw),
    s = Math.sin(r.yaw),
    radius = (Math.abs(-dz * c + dx * s) * r.width) / 2 + (Math.abs(dz * s + dx * c) * r.depth) / 2;
  const gap = Math.max(0, Math.abs(v) - best.thickness / 2 - radius);
  const nx = -dz * Math.sign(v || 1),
    nz = dx * Math.sign(v || 1);
  if (gap > 18) return;
  const projected = Math.abs(dx * c + dz * s) * r.width + Math.abs(-dx * s + dz * c) * r.depth;
  if (along + projected / 2 < 0 || along - projected / 2 > len) return;
  const pad = HIDDEN_EXCLUSION_PAD_IN,
    half = ((projected + 2 * pad) * HIDDEN_CONTEXT_SCALE) / 2;
  const vertical = ((r.height + pad) * (HIDDEN_CONTEXT_SCALE - 1)) / 2;
  const u0 = Math.max(0, along - half),
    u1 = Math.min(len, along + half),
    v0 = Math.max(0, r.z - vertical),
    v1 = Math.min(best.height, r.z + r.height + pad + vertical);
  if (u1 - u0 < 2 || v1 - v0 < 2) return;
  const mu0 = Math.max(0, along - projected / 2 - pad),
    mu1 = Math.min(len, along + projected / 2 + pad),
    mv0 = Math.max(0, r.z),
    mv1 = Math.min(best.height, r.z + r.height + pad);
  if (mu1 - mu0 < 1 || mv1 - mv0 < 1) return;
  const overlaps = (a: number, b: number, c: number, d: number) => a < d && b > c;
  if (
    plan.openings.some(
      (o) =>
        o.wallId === best!.id &&
        overlaps(mu0, mu1, o.offset - o.width / 2, o.offset + o.width / 2) &&
        overlaps(mv0, mv1, o.sill, o.sill + o.height),
    )
  )
    return;
  if (
    plan.cutouts.some(
      (o) =>
        o.wallId === best!.id &&
        overlaps(mu0, mu1, Math.min(...o.points.map((p) => p.u)), Math.max(...o.points.map((p) => p.u))) &&
        overlaps(mv0, mv1, Math.min(...o.points.map((p) => p.v)), Math.max(...o.points.map((p) => p.v))),
    )
  )
    return;
  const offsetX = ((mu0 + mu1 - u0 - u1) / 2) * INCH_M * (nz * dx - nx * dz),
    offsetY = ((mv0 + mv1 - v0 - v1) / 2) * INCH_M;
  const off = best.thickness / 2;
  return {
    surface: 'wall',
    center: new Vector3(
      (a.x + (dx * (u0 + u1)) / 2 + nx * off) * INCH_M + nx * 0.004,
      ((v0 + v1) / 2) * INCH_M,
      (a.y + (dz * (u0 + u1)) / 2 + nz * off) * INCH_M + nz * 0.004,
    ),
    normal: new Vector3(nx, 0, nz),
    up: new Vector3(0, 1, 0),
    width: (u1 - u0) * INCH_M,
    height: (v1 - v0) * INCH_M,
    maskWidth: (mu1 - mu0) * INCH_M,
    maskHeight: (mv1 - mv0) * INCH_M,
    offsetX,
    offsetY,
    yaw: Math.atan2(nx, nz),
    floor: false,
  };
}

/** The area as the scan worker takes it, with the real walls beside it (still there even when marked for removal). */
export function hideTarget(plan: Plan, r: HiddenRegion): HideTarget {
  const walls = plan.walls.flatMap((w) => {
    if (w.kind !== 'existing') return [];
    const { a, b } = wallEnds(plan, w), len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 12) return [];
    const dx = (b.x - a.x) / len, dz = (b.y - a.y) / len, along = (r.x - a.x) * dx + (r.y - a.y) * dz;
    const across = (r.x - a.x) * -dz + (r.y - a.y) * dx, side = across < 0 ? -1 : 1;
    const c = Math.cos(r.yaw), s = Math.sin(r.yaw);
    const deep = (Math.abs(-dz * c + dx * s) * r.width + Math.abs(dz * s + dx * c) * r.depth) / 2;
    const wide = (Math.abs(dx * c + dz * s) * r.width + Math.abs(-dx * s + dz * c) * r.depth) / 2;
    if (Math.abs(across) - w.thickness / 2 - deep > 14 || along + wide < 0 || along - wide > len) return [];
    const nx = -dz * side, nz = dx * side;
    const round = (v: number) => Math.round(v * 1e4) / 1e4;
    return [{ nx: round(nx), nz: round(nz), d: round((a.x * nx + a.y * nz + w.thickness / 2) * INCH_M) }];
  });
  return { id: r.id, x: r.x * INCH_M, y: r.y * INCH_M, z: r.z * INCH_M, width: r.width * INCH_M, depth: r.depth * INCH_M, height: r.height * INCH_M, yaw: r.yaw, walls };
}
export function specsFor(plan: Plan, r: HiddenRegion): PatchSpec[] {
  return [specForFloor(r), ...specsForWalls(plan, r)];
}
const FILL_SLACK_M = 1.5 * INCH_M;
/** The same surfaces in the same places, give or take the jitter between two room scans. */
export function sameFill(a: readonly PatchSpec[], b: readonly PatchSpec[]): boolean {
  const near = (x: number, y: number) => Math.abs(x - y) <= FILL_SLACK_M;
  return (
    a.length === b.length &&
    a.every((p, i) => {
      const q = b[i]!;
      return (
        p.surface === q.surface &&
        p.center.distanceTo(q.center) <= FILL_SLACK_M &&
        p.normal.dot(q.normal) > 0.999 &&
        p.up.dot(q.up) > 0.999 &&
        near(p.maskWidth, q.maskWidth) &&
        near(p.maskHeight, q.maskHeight) &&
        near(p.offsetX, q.offsetX) &&
        near(p.offsetY, q.offsetY)
      );
    })
  );
}
/** Names a saved fill: the scan and its placement, the model, and the patch to the centimeter. */
export function fillKey(scanKey: string, model: string, s: PatchSpec): string {
  const cm = [...s.center, s.width, s.height, s.maskWidth, s.maskHeight, s.offsetX, s.offsetY].map((v) => Math.round(v * 100));
  const turn = [...s.normal, ...s.up].map((v) => Math.round(v * 100));
  return [scanKey, model, s.surface, ...cm, ...turn].join('|');
}

/** Owns all portal resources. Rebuilds only immutable plan/region changes. */
export class DiminishedView {
  readonly entries = new Map<string, Entry>();
  readonly snapshot = new HiddenSnapshotRenderer();
  private readonly box = new BoxGeometry(1, 1, 1);
  private readonly borderGeometry = new EdgesGeometry(this.box);
  private readonly maskMat = new MeshBasicMaterial({
    ...writeHiddenStencil,
    colorWrite: false,
    depthWrite: true,
    side: FrontSide,
  });
  private readonly backgroundMat = new MeshBasicMaterial({
    ...testHiddenStencil,
    color: 0x77736c,
    side: BackSide,
    depthWrite: false,
  });
  private readonly reset = new Mesh(
    new PlaneGeometry(2, 2),
    new ShaderMaterial({
      ...testHiddenStencil,
      colorWrite: false,
      depthWrite: true,
      depthFunc: AlwaysDepth,
      glslVersion: GLSL3,
      vertexShader: 'void main(){gl_Position=vec4(position.xy,1.,1.);}',
      fragmentShader: 'precision highp float; layout(location=0) out vec4 fragColor; void main(){fragColor=vec4(0.);}',
    }),
  );
  /** The planned surfaces' depth must not hide the scan where the scan stands in. */
  private readonly scanReset = new Mesh(this.reset.geometry, this.reset.material.clone());
  /** Fades the edge: one pass for each ring between two masks. */
  private readonly soften = [0.3, 0.68].map((keep, k) => {
    const m = new Mesh(
      this.reset.geometry,
      new ShaderMaterial({
        ...testRingStencil(k),
        depthTest: false,
        depthWrite: false,
        blending: CustomBlending,
        blendSrc: ZeroFactor,
        blendDst: SrcAlphaFactor,
        blendSrcAlpha: ZeroFactor,
        blendDstAlpha: SrcAlphaFactor,
        glslVersion: GLSL3,
        vertexShader: 'void main(){gl_Position=vec4(position.xy,0.,1.);}',
        fragmentShader: `precision highp float; layout(location=0) out vec4 fragColor; void main(){fragColor=vec4(0.,0.,0.,${keep.toFixed(2)});}`,
      }),
    );
    m.name = 'HiddenFillEdge';
    m.renderOrder = HIDDEN_ORDER.soften;
    m.frustumCulled = false;
    m.visible = false;
    return m;
  });
  private readonly surfaces = new Group();
  private readonly cache = new ProceduralMaterialCache();
  private readonly builtin = new Map<string, MeshStandardMaterial>();
  private plan?: Plan;
  constructor(private readonly world: World) {
    this.reset.name = 'HiddenPortalDepthReset';
    this.reset.renderOrder = HIDDEN_ORDER.reset;
    this.reset.frustumCulled = false;
    this.reset.visible = false;
    this.surfaces.name = 'HiddenPortalPlannedSurfaces';
    this.surfaces.visible = false;
    this.scanReset.name = 'HiddenScanDepthReset';
    Object.assign(this.scanReset.material, testScanStencil);
    this.scanReset.renderOrder = HIDDEN_ORDER.scanReset;
    this.scanReset.frustumCulled = false;
    this.scanReset.visible = false;
    planSpace.add(this.reset, this.surfaces, this.scanReset, ...this.soften);
  }
  sync(plan: Plan): void {
    const previous = this.plan;
    if (previous === plan) return;
    this.plan = plan;
    const wallChanged = previous?.walls !== plan.walls || previous.nodes !== plan.nodes;
    const structureChanged = wallChanged || previous?.openings !== plan.openings || previous?.cutouts !== plan.cutouts;
    const hadRegions = this.entries.size > 0;
    for (const [id, entry] of this.entries) {
      const region = plan.hiddenRegions.find((item) => item.id === id);
      if (!region) {
        this.release(entry);
        this.entries.delete(id);
        continue;
      }
      const boundsChanged = !sameHiddenBounds(entry.region, region);
      if (boundsChanged) {
        this.placeRegion(entry.mask, region, HIDDEN_EXCLUSION_PAD_IN);
        this.placeRegion(entry.backdrop, region, HIDDEN_EXCLUSION_PAD_IN);
        this.placeRegion(entry.border, region);
        entry.share = 1;
        this.clearShown(entry);
      }
      // A fill costs a request, so only a change to the surfaces behind this area drops it.
      if ((boundsChanged || structureChanged) && entry.attempted && !sameFill(entry.specs, specsFor(plan, region))) {
        this.clearPatches(entry);
      } else if (entry.region.mode !== region.mode && region.mode !== 'auto' && entry.request) {
        entry.request.abort();
        entry.request = undefined;
        entry.attempted = entry.patches.length > 0;
      }
      entry.region = region;
      this.updateBrightness(entry);
    }
    for (const region of plan.hiddenRegions) {
      if (this.entries.has(region.id)) continue;
      const mask = new Mesh(this.box, this.maskMat);
      const backdrop = new Mesh(this.box, this.backgroundMat.clone());
      const border = new LineSegments(
        this.borderGeometry,
        new LineBasicMaterial({
          color: 0xf6b94f,
          transparent: true,
          opacity: 0.55,
          depthWrite: false,
          depthTest: false,
        }),
      );
      for (const mesh of [mask, backdrop, border]) {
        this.placeRegion(mesh, region, mesh === border ? 0 : HIDDEN_EXCLUSION_PAD_IN);
        mesh.frustumCulled = false;
        mesh.visible = false;
      }
      mask.name = 'HiddenRegionMask:' + region.id;
      backdrop.name = 'HiddenRegionFallback:' + region.id;
      border.name = 'HiddenRegionSafety:' + region.id;
      mask.renderOrder = HIDDEN_ORDER.mask;
      backdrop.renderOrder = HIDDEN_ORDER.backdrop;
      border.renderOrder = HIDDEN_ORDER.border;
      // Live depth contains the very object being hidden, so the mask only uses the plan depth pass.
      const entity = this.world.createTransformEntity(mask, { parent: planSpaceEntity(this.world) });
      planSpace.add(backdrop, border);
      const entry: Entry = {
        region,
        mask,
        entity,
        backdrop,
        border,
        patches: [],
        wantsImage: false,
        attempted: false,
        scanKey: '',
        specs: [],
        fresh: false,
        safe: false,
        share: 1,
      };
      this.updateBrightness(entry);
      this.entries.set(region.id, entry);
    }
    if (
      hadRegions !== this.entries.size > 0 ||
      wallChanged ||
      previous?.openings !== plan.openings ||
      previous?.cutouts !== plan.cutouts ||
      previous?.rooms !== plan.rooms ||
      previous?.materials !== plan.materials ||
      previous?.settings.defaultFloorFinish !== plan.settings.defaultFloorFinish ||
      previous?.settings.defaultFloorMaterialId !== plan.settings.defaultFloorMaterialId
    )
      this.rebuildSurfaces(plan);
  }

  /** pad reaches past the sides and top. share keeps only that much of the height, from the bottom. */
  private placeRegion(mesh: Mesh | LineSegments, region: HiddenRegion, pad = 0, share = 1): void {
    const height = (region.height + pad) * share;
    mesh.position.set(region.x * INCH_M, (region.z + height / 2) * INCH_M, region.y * INCH_M);
    mesh.scale.set((region.width + 2 * pad) * INCH_M, height * INCH_M, (region.depth + 2 * pad) * INCH_M);
    mesh.rotation.y = -region.yaw;
  }

  private updateBrightness(entry: Entry): void {
    const brightness = entry.region.brightness ?? 1;
    entry.backdrop.material.color.copy(this.backgroundMat.color).multiplyScalar(brightness);
    for (const patch of entry.patches) patch.mesh.material.color.setScalar(brightness);
    const s = entry.shown;
    if (!s) return;
    s.backing.material.color.copy(s.backing.userData.color as Color).multiplyScalar(brightness);
    for (const p of s.pictures) p.material.color.setScalar(brightness);
  }

  private built(key: string, color: number | string, finish?: string): MeshStandardMaterial {
    let m = this.builtin.get(key);
    if (!m) {
      m = new MeshStandardMaterial({
        ...testHiddenStencil,
        color,
        side: DoubleSide,
        roughness: 0.9,
        map:
          finish && finish !== 'none' && typeof document !== 'undefined'
            ? floorTexture(finish as Exclude<Plan['settings']['defaultFloorFinish'], 'none'>)
            : null,
      });
      this.builtin.set(key, m);
    }
    return m;
  }
  private addSurface(g: BufferGeometry, m: MeshStandardMaterial): void {
    const mesh = new Mesh(g, m);
    mesh.renderOrder = HIDDEN_ORDER.planes;
    mesh.frustumCulled = false;
    this.surfaces.add(mesh);
  }
  private rebuildSurfaces(plan: Plan): void {
    for (const mesh of this.surfaces.children) if (mesh instanceof Mesh) mesh.geometry.dispose();
    this.surfaces.clear();
    this.cache.sync(plan.materials);
    if (!this.entries.size) return;
    // Neutral floor catches gaps in an unclosed plan; finished face meshes sit slightly above it.
    const floor = new PlaneGeometry(100, 100);
    floor.rotateX(-Math.PI / 2);
    floor.translate(0, -0.003, 0);
    this.addSurface(floor, this.built('neutral-floor', 0x88847c));
    for (const r of floorRegions(plan)) {
      const outline = r.outline.map((p) => new Vector2(p.x, p.y)),
        holes = r.holes.map((h) => h.map((p) => new Vector2(p.x, p.y))),
        pts = outline.concat(...holes),
        p: number[] = [],
        uv: number[] = [];
      for (const tri of ShapeUtils.triangulateShape(outline, holes))
        for (const i of tri) {
          const at = pts[i];
          p.push(at.x * INCH_M, 0.004, at.y * INCH_M);
          uv.push(at.x / 24, at.y / 24);
        }
      const g = new BufferGeometry()
        .setAttribute('position', new BufferAttribute(new Float32Array(p), 3))
        .setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
      g.computeVertexNormals();
      const d = r.materialId ? plan.materials[r.materialId] : undefined;
      if (d && r.materialId) {
        applyPhysicalUV(g, d);
        this.addSurface(g, this.cache.get(r.materialId, d, 'hidden-floor', testHiddenStencil));
      } else
        this.addSurface(
          g,
          this.built(
            'floor:' + r.finish,
            r.finish === 'none' ? 0x88847c : (FINISH_COLORS[r.finish] ?? 0x88847c),
            r.finish,
          ),
        );
    }
    const footprints = computeFootprints(plan);
    for (const w of plan.walls) {
      const fp = footprints.get(w.id);
      if (!fp || w.demolish) continue;
      const openings = plan.openings.filter((o) => o.wallId === w.id),
        cuts = plan.cutouts.filter((c) => c.wallId === w.id);
      let p: Float32Array;
      if (w.kind === 'existing' && cuts.length) {
        const triangles = holedWallTriangles(fp, w.height, [
          ...cuts.map((c) => c.points),
          ...openings.map((o) => [
            { u: o.offset - o.width / 2, v: o.sill },
            { u: o.offset + o.width / 2, v: o.sill },
            { u: o.offset + o.width / 2, v: o.sill + o.height },
            { u: o.offset - o.width / 2, v: o.sill + o.height },
          ]),
        ]);
        p = new Float32Array(triangles.length * 3);
        for (let i = 0; i < triangles.length; i++) {
          const v = triangles[i],
            at = planToWorld(PLAN_SPACE, v.p);
          p.set([at.x, v.h * INCH_M, at.z], i * 3);
        }
      } else p = prismPositions(wallPrisms(fp, w, openings), PLAN_SPACE);
      const g = new BufferGeometry().setAttribute('position', new BufferAttribute(p, 3));
      g.computeVertexNormals();
      const d = w.materialId ? plan.materials[w.materialId] : undefined;
      if (d && w.materialId) {
        const { a, b } = wallEnds(plan, w),
          l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        applyPhysicalUV(g, d, 'wall', (b.x - a.x) / l, (b.y - a.y) / l);
        this.addSurface(g, this.cache.get(w.materialId, d, 'hidden-wall', testHiddenStencil));
      } else
        this.addSurface(
          g,
          this.built(
            'wall:' + (w.paint ?? 'neutral'),
            w.paint === 'black' ? 0x252626 : w.paint === 'gray' ? 0x86878a : w.paint === 'white' ? 0xe8e4db : 0x99948a,
          ),
        );
    }
  }
  /** Takes what the scan worker rebuilt. Areas that changed meanwhile wait for the next one. */
  show(fills: readonly HideFill[], bounds: (id: string) => string | undefined): void {
    for (const e of this.entries.values()) {
      const fill = fills.find((f) => f.id === e.region.id);
      this.clearShown(e);
      if (!fill || !fill.masks[0]?.length || bounds(e.region.id) !== hiddenBoundsSignature(e.region)) continue;
      e.shown = showFill(fill);
      planSpace.add(...shownMeshes(e.shown));
      e.share = 1;
      this.updateBrightness(e);
    }
  }
  ready(id: string): boolean {
    return !!this.entries.get(id)?.shown;
  }
  private clearShown(e: Entry): void {
    if (e.shown) disposeShown(e.shown);
    e.shown = undefined;
  }
  /** Visibility and safety distance use reusable transforms, not geometry allocations. */
  paint(
    enabled: boolean,
    head: Vector3,
    scan: boolean,
    scanKey: string,
    now: number,
    selectedId = '',
    hoveredId = '',
  ): number {
    let visible = 0,
      portals = 0,
      filled = 0;
    for (const e of this.entries.values()) {
      if (e.scanKey !== scanKey) {
        this.clearPatches(e);
        this.clearShown(e);
        e.scanKey = scanKey;
      }
      if (!enabled && e.request) {
        e.request.abort();
        e.request = undefined;
        e.attempted = e.patches.length > 0;
      }
      const r = e.region;
      const share =
        enabled && r.mode !== 'ghost' ? hiddenShare(hiddenRegionDistance(r, head.x / INCH_M, head.z / INCH_M)) : 1;
      e.safe = share <= 0;
      if (share < 0.9) {
        if (!nearbyRegions.has(r.id)) statusBus.confirm(PROXIMITY_HINT, now);
        nearbyRegions.add(r.id);
      } else if (share === 1) nearbyRegions.delete(r.id);
      // Only the mask shrinks: it decides which pixels are replaced.
      if (!e.safe && e.share !== share) {
        this.placeRegion(e.mask, r, HIDDEN_EXCLUSION_PAD_IN, share);
        const base = r.z * INCH_M;
        for (const m of e.shown?.masks ?? []) {
          m.scale.y = share;
          m.position.y = base * (1 - share);
        }
      }
      e.share = share;
      const show = enabled && !e.safe && r.mode !== 'ghost';
      const fromScan = show && scan && r.mode === 'auto' && !!e.shown;
      e.mask.visible = e.backdrop.visible = show && !fromScan;
      if (e.shown) for (const m of shownMeshes(e.shown)) m.visible = fromScan;
      if (fromScan) filled++;
      const inpainting = e.request?.signal.aborted === false;
      e.border.visible =
        enabled && (share < 1 || r.mode === 'ghost' || inpainting || r.id === selectedId || r.id === hoveredId);
      e.border.material.opacity = inpainting ? 0.45 + 0.15 * Math.sin(now * 0.008) : share < 1 ? 0.85 : 0.55;
      for (const p of e.patches) p.mesh.visible = fromScan;
      if (enabled) visible++;
      if (show) portals++;
    }
    this.reset.visible = this.surfaces.visible = portals > 0;
    this.scanReset.visible = filled > 0;
    for (const m of this.soften) m.visible = filled > 0;
    return visible;
  }
  /** Has the image model redo the surfaces, over what the scan gave. */
  retry(id: string): void {
    const e = this.entries.get(id);
    if (e) {
      e.fresh = e.patches.length > 0;
      this.clearPatches(e);
      e.wantsImage = true;
    }
  }
  private clearPatches(e: Entry): void {
    e.request?.abort();
    e.request = undefined;
    e.attempted = false;
    for (const p of e.patches) disposePatch(p);
    e.patches.length = 0;
  }
  private release(e: Entry): void {
    this.clearPatches(e);
    this.clearShown(e);
    if (e.entity.active) e.entity.dispose({ disposeResources: false });
    e.backdrop.removeFromParent();
    e.backdrop.material.dispose();
    e.border.removeFromParent();
    e.border.material.dispose();
    safetyStatus.delete(e.region.id);
    nearbyRegions.delete(e.region.id);
  }
  async inpaint(e: Entry, scan: CutSplatMesh, plan: Plan, onStatus: (text: string) => void): Promise<void> {
    if (e.attempted || e.request) return;
    const config = loadAIConfig();
    if (!canInpaint(config)) return;
    e.attempted = true;
    const request = (e.request = new AbortController()),
      signal = request.signal;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const fresh = e.fresh;
    e.fresh = false;
    onStatus('AI is redoing the fill. The real object is still there.');
    // All of the surfaces at once, so they match each other.
    const pending: Patch[] = [];
    try {
      const specs = (e.specs = specsFor(plan, e.region));
      for (const spec of specs) {
        // Each surface gets its own minute: a corner has three.
        clearTimeout(timeout);
        timeout = setTimeout(() => request.abort(new Error('Image request timed out')), 60000);
        signal.throwIfAborted();
        const canvas = this.snapshot.snapshot(this.world.renderer, scan, spec, e.shown?.pictures),
          ctx = canvas.getContext('2d')!;
        const { mw, mh, x, y } = hiddenSnapshotMask(spec);
        // Keep scan context unmodified and pass a separate binary edit mask.
        const mask = document.createElement('canvas');
        mask.width = mask.height = SIZE;
        const mc = mask.getContext('2d')!,
          pixels = mc.createImageData(SIZE, SIZE);
        pixels.data.set(hiddenMaskPixels(spec));
        mc.putImageData(pixels, 0, 0);
        const key = fillKey(e.scanKey, imageModelFor(config) ?? '', spec);
        const saved = fresh ? null : await readFill(key);
        signal.throwIfAborted();
        const blob =
          saved ??
          (await inpaintSurface(
            config,
            canvas.toDataURL('image/png'),
            mask.toDataURL('image/png'),
            spec.surface,
            signal,
          ));
        if (!blob) break;
        const bitmap = await createImageBitmap(blob);
        try {
          signal.throwIfAborted();
          if (!bitmap.width || !bitmap.height) break;
          if (!saved) void writeFill(key, blob);
          ctx.drawImage(bitmap, 0, 0, SIZE, SIZE);
        } finally {
          bitmap.close();
        }
        signal.throwIfAborted();
        // Mask is composited into the returned image only on the actual hidden blind spot;
        // the padded surrounding scan stays visible through the clipped splat.
        const cropped = document.createElement('canvas');
        cropped.width = Math.max(1, Math.round(mw));
        cropped.height = Math.max(1, Math.round(mh));
        const c = cropped.getContext('2d')!;
        c.drawImage(canvas, x, y, mw, mh, 0, 0, cropped.width, cropped.height);
        const rgba = c.getImageData(0, 0, cropped.width, cropped.height);
        const feather = HIDDEN_FEATHER_IN * INCH_M;
        featherPatchAlpha(
          rgba.data,
          cropped.width,
          cropped.height,
          Math.min(cropped.width / 4, (feather / spec.maskWidth) * cropped.width),
          Math.min(cropped.height / 4, (feather / spec.maskHeight) * cropped.height),
        );
        c.putImageData(rgba, 0, 0);
        const texture = new CanvasTexture(cropped);
        texture.colorSpace = SRGBColorSpace;
        const g = new PlaneGeometry(spec.maskWidth, spec.maskHeight);
        if (spec.floor) g.rotateX(-Math.PI / 2);
        // Stay in the ordered portal pass, blending over the scan and planned fill.
        const mat = new MeshBasicMaterial({
          ...testScanStencil,
          ...patchBlending,
          map: texture,
          side: DoubleSide,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
          toneMapped: false,
        });
        mat.color.setScalar(e.region.brightness ?? 1);
        const mesh = new Mesh(g, mat);
        mesh.name = 'HiddenInpaint:' + e.region.id + ':' + spec.surface;
        mesh.position.copy(spec.center);
        if (!spec.floor) {
          mesh.position.x += spec.normal.z * spec.offsetX;
          mesh.position.z -= spec.normal.x * spec.offsetX;
          mesh.position.y += spec.offsetY;
        }
        mesh.rotation.y = spec.floor ? -spec.yaw : spec.yaw;
        mesh.renderOrder = HIDDEN_ORDER.inpaint;
        mesh.visible = false;
        pending.push({ mesh, texture });
      }
      signal.throwIfAborted();
      if (
        pending.length === specs.length &&
        e.request === request &&
        this.entries.get(e.region.id) === e &&
        e.region.mode === 'auto'
      ) {
        for (const p of pending) {
          p.mesh.material.color.setScalar(e.region.brightness ?? 1);
          planSpace.add(p.mesh);
          e.patches.push(p);
        }
        pending.length = 0;
        onStatus('AI fill ready. The real object is still there.');
      } else onStatus('AI fill was not available, so the scan fill stays. Tap AI fill to try again.');
    } catch {
      if (!signal.aborted) onStatus('AI fill failed, so the scan fill stays. Tap AI fill to try again.');
    } finally {
      for (const p of pending) disposePatch(p);
      clearTimeout(timeout);
      if (e.request === request) {
        e.request = undefined;
        if (signal.aborted && signal.reason instanceof Error && signal.reason.message === 'Image request timed out')
          onStatus('AI fill timed out, so the scan fill stays. Tap AI fill to try again.');
      }
    }
  }
  dispose(): void {
    for (const e of this.entries.values()) this.release(e);
    this.entries.clear();
    for (const m of this.surfaces.children) if (m instanceof Mesh) m.geometry.dispose();
    this.surfaces.removeFromParent();
    this.surfaces.clear();
    this.reset.removeFromParent();
    this.scanReset.removeFromParent();
    this.scanReset.material.dispose();
    for (const m of this.soften) {
      m.removeFromParent();
      m.material.dispose();
    }
    this.reset.geometry.dispose();
    this.reset.material.dispose();
    this.box.dispose();
    this.borderGeometry.dispose();
    this.maskMat.dispose();
    this.backgroundMat.dispose();
    this.cache.dispose();
    for (const m of this.builtin.values()) {
      m.map?.dispose();
      m.dispose();
    }
    this.builtin.clear();
    this.snapshot.dispose();
  }
}

export class DiminishedViewSystem extends createSystem({ app: { required: [AppState] } }) {
  private view!: DiminishedView;
  private head = new Vector3();
  private scanKey = '';
  private previousPlan?: Plan;
  private previousEnabled = false;
  private captureKey = '';
  private previousDrag = '';
  private readonly visibleScanRegions: HiddenRegion[] = [];
  private scanVisibleKey = 0;
  private imageAvailable = false;
  private nextImageCheck = 0;
  private readonly fillReady = (id: string) => this.view.ready(id);
  /** The scan request whose fills the view has. */
  private shownFills = 0;
  /** What each area's box was when it was last sent to the worker. */
  private readonly sentBounds = new Map<string, string>();
  private priorX = NaN;
  private priorZ = NaN;
  private priorTheta = NaN;
  private statusKey = '';
  init(): void {
    this.view = new DiminishedView(this.world);
    this.cleanupFuncs.push(() => {
      this.view.dispose();
      hiddenPortalState.regions.length = 0;
      hiddenPortalState.key = '';
      hiddenPortalState.candidates.length = 0;
      hiddenPortalState.targets.length = 0;
      hiddenPortalState.candidateKey = '';
      hiddenClipClear();
    });
  }
  retry(id: string): void {
    this.view.retry(id);
  }
  update(): void {
    const app = this.queries.app.entities.values().next().value;
    if (!app) return;
    const { session, transform } = appContext(),
      plan = session.displayPlan;
    const enabled =
      !!app.getValue(AppState, 'showHiddenRegions') &&
      roomState.ready &&
      this.world.visibilityState.peek() !== VisibilityState.NonImmersive;
    const capture = captureService.current,
      scan = alignedCapture();
    const scanKey =
      scan && capture
        ? capture.meta.importedAt +
          ':' +
          capture.meta.pose!.x +
          ',' +
          capture.meta.pose!.y +
          ',' +
          capture.meta.pose!.yaw
        : '';
    this.view.sync(plan);
    this.player.head.getWorldPosition(this.head);
    planSpace.worldToLocal(this.head);
    const moving = interaction.draggedHiddenRegion;
    const selected =
      app.getValue(AppState, 'selectedKind') === Selection.HiddenRegion
        ? (app.getValue(AppState, 'selectedId') ?? '')
        : '';
    reportDrawn(
      'hiddenRegions',
      this.view.paint(
        enabled,
        this.head,
        scan,
        scanKey,
        performance.now(),
        selected,
        moving || interaction.hoveredHiddenRegion,
      ),
    );
    if (
      plan !== this.previousPlan ||
      enabled !== this.previousEnabled ||
      scanKey !== this.captureKey ||
      moving !== this.previousDrag
    ) {
      this.previousPlan = plan;
      this.previousEnabled = enabled;
      this.captureKey = scanKey;
      this.previousDrag = moving;
      // While one is being dragged the rest stay as they are; it is rebuilt when let go.
      if (!moving) {
        const list = hiddenPortalState.candidates;
        list.length = 0;
        if (enabled && scan)
          for (const r of plan.hiddenRegions)
            if (r.mode === 'auto' && list.length < MAX_HIDDEN_SCAN_REGIONS) list.push(r);
        hiddenPortalState.targets = list.map((r) => hideTarget(plan, r));
        this.sentBounds.clear();
        for (const r of list) this.sentBounds.set(r.id, hiddenBoundsSignature(r));
        hiddenPortalState.candidateKey = JSON.stringify(hiddenPortalState.targets);
      }
      this.priorTheta = NaN;
      if (enabled && plan.hiddenRegions.some((r) => r.mode !== 'ghost')) {
        const finish =
          plan.settings.defaultFloorFinish !== 'none' ||
          !!plan.settings.defaultFloorMaterialId ||
          plan.rooms.some((r) => r.finish !== 'none' || r.floorMaterialId);
        const wallFinish = plan.walls.some((w) => w.paint || w.materialId);
        const status = !scan && !finish && !wallFinish ? NO_SCAN_HINT : SAFE_HINT;
        if (this.statusKey !== status) {
          this.statusKey = status;
          say(app, status);
        }
        for (const r of plan.hiddenRegions)
          if (!safetyStatus.has(r.id) || !scan)
            safetyStatus.set(
              r.id,
              scan && r.mode === 'auto' && r.id !== moving && !hiddenPortalState.candidates.includes(r)
                ? 'Scan portal limit reached; planned fill remains. Physical object remains.'
                : status,
            );
      } else this.statusKey = '';
    }
    const splats = this.world.getSystem?.(SplatSystem),
      made = splats?.hiddenFills;
    if (made && made.id !== this.shownFills) {
      this.shownFills = made.id;
      this.view.show(made.fills, (id) => this.sentBounds.get(id));
      if (made.id)
        for (const r of hiddenPortalState.candidates) safetyStatus.set(r.id, this.view.ready(r.id) ? FILLED_HINT : NO_FILL_HINT);
    }
    if (scan && enabled)
      for (const r of hiddenPortalState.candidates)
        if (!this.view.ready(r.id) && !made?.failed) safetyStatus.set(r.id, FILLING_HINT);
    // The fills arrive without a plan edit.
    if (syncReadyHiddenRegions(hiddenPortalState, this.fillReady)) this.priorTheta = NaN;
    const visible = this.visibleScanRegions;
    visible.length = 0;
    let bits = 0;
    for (let i = 0; i < hiddenPortalState.regions.length; i++) {
      const r = hiddenPortalState.regions[i];
      if (!this.view.entries.get(r.id)?.safe) {
        visible.push(r);
        bits |= 1 << i;
      }
    }
    if (
      bits !== this.scanVisibleKey ||
      transform.theta !== this.priorTheta ||
      transform.tx !== this.priorX ||
      transform.tz !== this.priorZ
    ) {
      this.scanVisibleKey = bits;
      this.priorTheta = transform.theta;
      this.priorX = transform.tx;
      this.priorZ = transform.tz;
      writeHiddenClip(visible, transform);
    }
    if (!enabled || !scan || moving) return;
    const now = performance.now();
    if (now >= this.nextImageCheck) {
      this.nextImageCheck = now + 1000;
      this.imageAvailable = canInpaint(loadAIConfig());
    }
    if (!this.imageAvailable) return;
    const splat = splats?.hiddenScan;
    if (!splat || !splat.count) return;
    for (const e of this.view.entries.values()) if (e.request) return;
    for (const e of this.view.entries.values())
      if (
        e.region.mode === 'auto' &&
        hiddenPortalState.candidates.includes(e.region) &&
        e.wantsImage &&
        !!e.shown &&
        !e.safe &&
        !e.attempted &&
        !e.request
      ) {
        // Defer snapshot work until after the frame's renderer/system pass.
        e.attempted = true;
        queueMicrotask(() => {
          if (
            this.view.entries.get(e.region.id) !== e ||
            !alignedCapture() ||
            this.world.getSystem(SplatSystem)?.hiddenScan !== splat
          ) {
            e.attempted = false;
            return;
          }
          e.attempted = false;
          e.wantsImage = false;
          void this.view.inpaint(e, splat, plan, (text) => {
            safetyStatus.set(e.region.id, text);
            say(app, text);
          });
        });
        break;
      }
  }
}
function hiddenClipClear() {
  writeHiddenClip([], PLAN_SPACE);
}
