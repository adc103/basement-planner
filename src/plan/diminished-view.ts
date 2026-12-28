import { say } from '../app/say.js';
import {
  AlwaysDepth,
  Box3,
  Frustum,
  Matrix4,
  Sphere,
  BackSide,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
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
  PlaneGeometry,
  ShaderMaterial,
  ShapeUtils,
  SRGBColorSpace,
  Vector2,
  Vector3,
  VisibilityState,
  createSystem,
  type Entity,
  type World,
} from '@iwsdk/core';
import { statusBus } from '../app/status-bus.js';
import { interaction } from '../input/interaction-router.js';
import { AppState, Selection } from '../app-state-component.js';
import { appContext } from '../app/context.js';
import { planSpace, PLAN_SPACE, planSpaceEntity, roomState } from '../app/plan-space.js';
import { reportDrawn } from '../app/show-layers.js';
import { captureService } from '../capture/capture-service.js';
import { SplatSystem } from '../capture/splat-system.js';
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
import { floorLook } from '../core/finishes.js';
import type { HiddenRegion, Plan } from '../core/plan.js';
import { computeFootprints, wallPrisms } from '../core/wallGeometry.js';
import { prismPositions } from '../core/prismMesh.js';
import { holedWallTriangles } from '../core/wallHoles.js';
import type { HideFill, HideTarget } from '../core/hide-fill.js';
import { applyPhysicalUV, ProceduralMaterialCache } from './procedural-materials.js';

/** What a hidden area is doing, for its panel and for announcing. */
export interface HiddenStatus { tone: 'busy' | 'good' | 'note'; title: string; detail: string }
const REAL = 'The real object is still there, so do not walk through it.';
const status = (tone: HiddenStatus['tone'], title: string, detail = REAL): HiddenStatus => ({ tone, title, detail });
export const HIDDEN_STATUS = {
  off: status('note', 'Hiding is turned off', 'Turn on Hidden objects under View to hide it again.'),
  near: status('note', 'You are close to it', 'It is showing so you do not bump into it. Step back to hide it again.'),
  outline: status('note', 'Only the outline shows', 'Pick Scan or Planned to hide it.'),
  planned: status('good', 'Hidden, showing your plan'),
  working: status('busy', 'Hiding it now', 'Rebuilding what is behind it from your scan. This takes a few seconds.'),
  scan: status('good', 'Hidden, filled in from your scan'),
  failed: status('note', 'Showing your plan instead', 'The real object is still there. To fill it from the scan, try moving or resizing the box.'),
  limit: status('note', 'Showing your plan instead', `The real object is still there. The scan can fill in ${MAX_HIDDEN_SCAN_REGIONS} areas at a time.`),
  noScan: status('note', 'Showing your plan instead', 'The real object is still there. Load a room scan to see what is behind it.'),
} as const;
export interface HiddenState { on: boolean; mode: HiddenRegion['mode']; near: boolean; scan: boolean; chosen: boolean; ready: boolean; failed: boolean }
export function hiddenStatusFor(s: HiddenState): HiddenStatus {
  if (!s.on) return HIDDEN_STATUS.off;
  if (s.mode === 'ghost') return HIDDEN_STATUS.outline;
  if (s.near) return HIDDEN_STATUS.near;
  if (s.mode === 'planned') return HIDDEN_STATUS.planned;
  if (!s.scan) return HIDDEN_STATUS.noScan;
  if (!s.chosen) return HIDDEN_STATUS.limit;
  return s.ready ? HIDDEN_STATUS.scan : s.failed ? HIDDEN_STATUS.failed : HIDDEN_STATUS.working;
}
export const NO_SCAN_HINT = `${HIDDEN_STATUS.noScan.title}. ${HIDDEN_STATUS.noScan.detail}`;
const statuses = new Map<string, HiddenStatus>();
const nearbyRegions = new Set<string>();
const PROXIMITY_HINT = 'Getting close. Showing the real object.';
export function hiddenRegionStatus(id: string): HiddenStatus {
  return nearbyRegions.has(id) ? HIDDEN_STATUS.near : (statuses.get(id) ?? HIDDEN_STATUS.noScan);
}
export function alignedCapture(): boolean {
  return !!captureService.current?.meta.hasSplat && !!captureService.current.meta.pose && roomState.ready;
}

/** What the scan gives in place of a hidden object, as drawn. */
interface Shown {
  /** Everything it covers, plan space. */
  bounds: Box3;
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
  const bounds = new Box3().setFromArray(fill.masks[0]!).expandByScalar(0.02);
  // One plain colour under everything, wherever the mask is: the far sides of a box do, without the mask's thousands of triangles.
  const backing = make(
    new BoxGeometry(1, 1, 1),
    new MeshBasicMaterial({ ...testScanStencil, depthTest: false, depthWrite: false, side: BackSide, toneMapped: false }),
    HIDDEN_ORDER.backing,
    'HiddenFillBacking',
  );
  geometries.push(backing.geometry);
  bounds.getCenter(backing.position);
  bounds.getSize(backing.scale);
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
    bounds,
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
/**
 * The far sides of boxes round the areas, to run a step over only their part of the picture: drawn at any
 * depth, and still there with your head inside one. The stencil picks the exact pixels.
 */
const COVER_VERTEX = 'void main(){gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);gl_Position.z=gl_Position.w;}';
class Cover {
  readonly geometry = new BufferGeometry();
  private key = '';
  /** Boxes as matrices of a unit cube. */
  set(key: string, boxes: () => Matrix4[]): void {
    if (key === this.key) return;
    this.key = key;
    const unit = new BoxGeometry(1, 1, 1).toNonIndexed().getAttribute('position'), list = boxes(), at = new Float32Array(list.length * unit.count * 3), p = new Vector3();
    list.forEach((m, b) => {
      for (let i = 0; i < unit.count; i++) p.fromBufferAttribute(unit, i).applyMatrix4(m).toArray(at, (b * unit.count + i) * 3);
    });
    this.geometry.dispose();
    this.geometry.setAttribute('position', new BufferAttribute(at, 3));
  }
}
interface Entry {
  /** Was in sight last frame. */
  seen: boolean;
  region: HiddenRegion;
  mask: Mesh;
  entity: Entity;
  backdrop: Mesh<BoxGeometry, MeshBasicMaterial>;
  border: LineSegments<EdgesGeometry, LineBasicMaterial>;
  /** Rebuilt from the scan, always there once the scan is lined up. */
  shown?: Shown;
  scanKey: string;
  /** Close enough that all of the real object shows. */
  safe: boolean;
  /** How much of the height is hidden now, 1 for all of it. */
  share: number;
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
/** Owns all portal resources. Rebuilds only immutable plan/region changes. */
export class DiminishedView {
  readonly entries = new Map<string, Entry>();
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
  private readonly planCover = new Cover();
  private readonly scanCover = new Cover();
  private readonly reset = new Mesh(
    this.planCover.geometry,
    new ShaderMaterial({
      ...testHiddenStencil,
      colorWrite: false,
      depthWrite: true,
      depthFunc: AlwaysDepth,
      side: BackSide,
      glslVersion: GLSL3,
      vertexShader: COVER_VERTEX,
      fragmentShader: 'precision highp float; layout(location=0) out vec4 fragColor; void main(){fragColor=vec4(0.);}',
    }),
  );
  /** The planned surfaces' depth must not hide the scan where the scan stands in. */
  private readonly scanReset = new Mesh(this.scanCover.geometry, this.reset.material.clone());
  /** Fades the edge: one pass for each ring between two masks. */
  private readonly soften = [0.3, 0.68].map((keep, k) => {
    const m = new Mesh(
      this.scanCover.geometry,
      new ShaderMaterial({
        ...testRingStencil(k),
        depthTest: false,
        depthWrite: false,
        blending: CustomBlending,
        blendSrc: ZeroFactor,
        blendDst: SrcAlphaFactor,
        blendSrcAlpha: ZeroFactor,
        blendDstAlpha: SrcAlphaFactor,
        side: BackSide,
        glslVersion: GLSL3,
        vertexShader: COVER_VERTEX,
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
        scanKey: '',
        seen: true,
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
    const s = entry.shown;
    if (!s) return;
    s.backing.material.color.copy(s.backing.userData.color as Color).multiplyScalar(brightness);
    for (const p of s.pictures) p.material.color.setScalar(brightness);
  }

  private built(key: string, color: number | string): MeshStandardMaterial {
    let m = this.builtin.get(key);
    if (!m) {
      m = new MeshStandardMaterial({
        ...testHiddenStencil,
        color,
        side: DoubleSide,
        roughness: 0.9,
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
      const look = floorLook(plan, r);
      if (look) {
        applyPhysicalUV(g, look.material);
        this.addSurface(g, this.cache.get(look.id, look.material, 'hidden-floor', testHiddenStencil));
      } else
        this.addSurface(
          g,
          this.built('floor:none', 0x88847c),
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
    sees?: (center: Vector3, radius: number) => boolean,
  ): number {
    let visible = 0,
      portals = 0,
      filled = 0,
      planKey = '',
      scanKeys = '';
    for (const e of this.entries.values()) {
      if (e.scanKey !== scanKey) {
        this.clearShown(e);
        e.scanKey = scanKey;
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
      // Out of sight, none of it is drawn.
      e.seen = !sees || this.inSight(e, sees);
      const show = enabled && !e.safe && r.mode !== 'ghost' && e.seen;
      const fromScan = show && scan && r.mode === 'auto' && !!e.shown;
      e.mask.visible = e.backdrop.visible = show && !fromScan;
      if (e.shown) for (const m of shownMeshes(e.shown)) m.visible = fromScan;
      if (fromScan) {
        filled++;
        scanKeys += r.id + e.shown!.bounds.min.toArray() + e.shown!.bounds.max.toArray();
      } else if (show) planKey += r.id + hiddenBoundsSignature(r);
      const working = show && !e.shown && statuses.get(r.id) === HIDDEN_STATUS.working;
      e.border.visible =
        enabled && (share < 1 || r.mode === 'ghost' || working || r.id === selectedId || r.id === hoveredId);
      e.border.material.opacity = working ? 0.45 + 0.15 * Math.sin(now * 0.008) : share < 1 ? 0.85 : 0.55;
      if (enabled) visible++;
      if (show) portals++;
    }
    this.inSightFromScan = filled > 0;
    if (planKey) this.planCover.set(planKey, () => this.listed((e) => e.mask.visible).map((e) => { e.mask.updateMatrix(); return e.mask.matrix.clone(); }));
    if (scanKeys) this.scanCover.set(scanKeys, () => this.listed((e) => !!e.shown && e.shown.backing.visible).map((e) => { e.shown!.backing.updateMatrix(); return e.shown!.backing.matrix.clone(); }));
    // What the scan fills in covers the planned walls and floor: they are drawn only for an area that shows them.
    this.reset.visible = this.surfaces.visible = portals > filled;
    this.scanReset.visible = filled > 0;
    for (const m of this.soften) m.visible = filled > 0;
    return visible;
  }
  /** Whether anything the scan fills in is in sight. */
  inSightFromScan = false;
  private listed(which: (e: Entry) => boolean): Entry[] {
    return [...this.entries.values()].filter(which);
  }
  private readonly sight = new Vector3();
  private inSight(e: Entry, sees: (center: Vector3, radius: number) => boolean): boolean {
    const r = e.region, half = Math.hypot(r.width, r.depth, r.height) * 0.5 * INCH_M;
    this.sight.set(r.x * INCH_M, (r.z + r.height / 2) * INCH_M, r.y * INCH_M);
    let radius = half;
    if (e.shown) {
      e.shown.bounds.getCenter(this.sight);
      radius = 0.5 * Math.hypot(e.shown.backing.scale.x, e.shown.backing.scale.y, e.shown.backing.scale.z);
    }
    // Generous, so turning never catches it missing, and a little more once out so it does not flicker at the edge.
    return sees(this.sight, radius + (e.seen ? 0.5 : 0.35));
  }
  private release(e: Entry): void {
    this.clearShown(e);
    if (e.entity.active) e.entity.dispose({ disposeResources: false });
    e.backdrop.removeFromParent();
    e.backdrop.material.dispose();
    e.border.removeFromParent();
    e.border.material.dispose();
    statuses.delete(e.region.id);
    nearbyRegions.delete(e.region.id);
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
    this.planCover.geometry.dispose();
    this.scanCover.geometry.dispose();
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
  }
}

export class DiminishedViewSystem extends createSystem({ app: { required: [AppState] } }) {
  private view!: DiminishedView;
  private readonly frustum = new Frustum();
  private readonly viewProj = new Matrix4();
  private readonly sphere = new Sphere();
  private readonly sees = (center: Vector3, radius: number): boolean => {
    this.sphere.center.copy(center);
    this.sphere.radius = radius;
    return this.frustum.intersectsSphere(this.sphere);
  };
  private head = new Vector3();
  private scanKey = '';
  private previousPlan?: Plan;
  private previousEnabled = false;
  private captureKey = '';
  private previousDrag = '';
  private readonly visibleScanRegions: HiddenRegion[] = [];
  private scanVisibleKey = 0;
  private readonly fillReady = (id: string) => this.view.ready(id);
  /** The scan request whose fills the view has. */
  private shownFills = 0;
  /** What each area's box was when it was last sent to the worker. */
  private readonly sentBounds = new Map<string, string>();
  private priorX = NaN;
  private priorZ = NaN;
  private priorTheta = NaN;
  init(): void {
    // Pictures an earlier version saved here from an image model.
    try {
      indexedDB.deleteDatabase('bp-hidden-fills');
    } catch {
      // Nothing to clear.
    }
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
    // What you can see, in plan space (both eyes).
    const renderer = this.world.renderer as typeof this.world.renderer | undefined;
    if (renderer) {
      const camera = renderer.xr.isPresenting ? renderer.xr.getCamera() : this.world.camera;
      this.viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(planSpace.matrixWorld);
      this.frustum.setFromProjectionMatrix(this.viewProj);
    }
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
        renderer ? this.sees : undefined,
      ),
    );
    hiddenPortalState.inView = this.view.inSightFromScan;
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
    }
    const splats = this.world.getSystem?.(SplatSystem),
      made = splats?.hiddenFills;
    if (made && made.id !== this.shownFills) {
      this.shownFills = made.id;
      this.view.show(made.fills, (id) => this.sentBounds.get(id));
    }
    for (const r of plan.hiddenRegions) {
      const next = hiddenStatusFor({
        on: !!app.getValue(AppState, 'showHiddenRegions'),
        mode: r.mode,
        near: nearbyRegions.has(r.id),
        scan,
        chosen: r.id === moving || hiddenPortalState.targets.some((t) => t.id === r.id),
        ready: this.view.ready(r.id),
        failed: !!made && this.answered(made),
      });
      const before = statuses.get(r.id);
      if (before === next) continue;
      statuses.set(r.id, next);
      // Said when hiding settles, not for every step on the way or for walking up to it. Its open panel already shows it.
      if (enabled && selected !== r.id && (next === HIDDEN_STATUS.scan ? before === HIDDEN_STATUS.working : next === HIDDEN_STATUS.failed || next === HIDDEN_STATUS.noScan))
        say(app, `${next.title}. ${next.detail}`);
    }
    // The fills arrive without a plan edit.
    if (syncReadyHiddenRegions(hiddenPortalState, this.fillReady)) this.priorTheta = NaN;
    const visible = this.visibleScanRegions;
    visible.length = 0;
    let bits = 0;
    for (let i = 0; i < hiddenPortalState.regions.length; i++) {
      const r = hiddenPortalState.regions[i];
      const entry = this.view.entries.get(r.id);
      if (entry && !entry.safe && entry.seen) {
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
  }
  /** Whether the scan worker's latest answer is for what is hidden now. */
  private answered(made: { id: number; key: string }): boolean {
    return !!made.id && made.key.startsWith(hiddenPortalState.candidateKey + '|');
  }
}
function hiddenClipClear() {
  writeHiddenClip([], PLAN_SPACE);
}
