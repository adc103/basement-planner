import { SHADOW_LIMIT, shadowOpacity, shadowSpan } from '../core/shadow-profile.js';
import { hash, noise, ProceduralMaterialCache, applyPhysicalUV, streaks } from './procedural-materials.js';
import { RENDER_ORDER, resolveDisplayStyle } from './surface-style.js';
import {
  ContactShadow,
  DepthOccludable,
  OcclusionShadersMode,
  type Entity,
  type InterleavedBufferAttribute,
  type World,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  CatmullRomCurve3,
  Color,
  CylinderGeometry,
  Euler,
  ExtrudeGeometry,
  Group,
  Matrix3,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  MeshBasicMaterial,
  EdgesGeometry,
  LineSegments,
  LineBasicMaterial,
  Path,
  Quaternion,
  RepeatWrapping,
  Shape,
  SphereGeometry,
  TubeGeometry,
  Vector3,
} from '@iwsdk/core';
import { resolveFixtureModel } from '../core/builtinModels.js';
import { fixtureTop } from '../core/fixtures.js';
import { partMaterialId } from '../core/finishes.js';
import { fixtureMaterialIds, type Fixture, type Plan } from '../core/plan.js';
import {
  MODEL_FINISHES,
  isScriptModel,
  type DeclarativeModel,
  type ModelFinish,
  type ProceduralModel,
  type ScriptModel,
} from '../core/proceduralModel.js';
import { INCH_M } from '../core/units.js';

import { commandGeometry, prepareModelScript, preparedCommands, type ModelCommand } from './model-sandbox.js';

type Part = DeclarativeModel['parts'][number];
type ModelMaterial = ModelCommand['style'];

const DEFAULT_STYLE: Record<ModelFinish, readonly [number, number, number]> = {
  wood: [0.7, 0, 1],
  fabric: [0.95, 0, 1],
  metal: [0.42, 0.55, 1],
  matte: [0.85, 0, 1],
  glass: [0.23, 0.12, 0.55],
};

function rectangularSweep(curve: CatmullRomCurve3, steps: number, width: number, height: number): BufferGeometry {
  const { tangents, normals, binormals } = curve.computeFrenetFrames(steps, false);
  const rings: Vector3[][] = [];
  for (let i = 0; i <= steps; i++) {
    const center = curve.getPointAt(i / steps);
    const n = normals[i],
      b = binormals[i];
    rings.push(
      [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ].map(([x, y]) =>
        center
          .clone()
          .addScaledVector(n, (x * width) / 2)
          .addScaledVector(b, (y * height) / 2),
      ),
    );
  }
  const positions: number[] = [],
    uv: number[] = [];
  const triangle = (a: Vector3, b: Vector3, c: Vector3, along: number, next: number, cap = false) => {
    positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    uv.push(along, 0, next, cap ? 1 : 0, next, 1);
  };
  const cap = (ring: Vector3[], end: Vector3) => {
    const [a, b, c, d] = ring;
    const outward = new Vector3().subVectors(b, a).cross(new Vector3().subVectors(c, a)).dot(end) > 0;
    triangle(a, outward ? b : c, outward ? c : b, 0, 1, true);
    triangle(a, outward ? c : d, outward ? d : c, 0, 1, true);
  };
  cap(rings[0], tangents[0].clone().negate());
  cap(rings[steps], tangents[steps]);
  for (let i = 0; i < steps; i++)
    for (let j = 0; j < 4; j++) {
      const k = (j + 1) % 4;
      triangle(rings[i][j], rings[i][k], rings[i + 1][k], i / steps, (i + 1) / steps);
      triangle(rings[i][j], rings[i + 1][k], rings[i + 1][j], i / steps, (i + 1) / steps);
    }
  const geometry = new BufferGeometry()
    .setAttribute('position', new BufferAttribute(new Float32Array(positions), 3))
    .setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  geometry.computeVertexNormals();
  return geometry;
}

function makePart(part: Part): BufferGeometry {
  switch (part.type) {
    case 'box':
      return new BoxGeometry(...part.size);
    case 'cylinder':
      return new CylinderGeometry(part.radiusTop, part.radiusBottom, part.height, part.radialSegments ?? 12).rotateX(
        Math.PI / 2,
      );
    case 'sphere':
      return new SphereGeometry(part.radius, 12, 8).scale(...(part.scale ?? [1, 1, 1]));
    case 'extrude': {
      const trace = (path: Path, points: ReadonlyArray<readonly [number, number]>) => {
        path.moveTo(...points[0]);
        for (const p of points.slice(1)) path.lineTo(...p);
        path.closePath();
      };
      const shape = new Shape();
      trace(shape, part.shape);
      for (const points of part.holes ?? []) {
        const hole = new Path();
        trace(hole, points);
        shape.holes.push(hole);
      }
      return new ExtrudeGeometry(shape, {
        depth: part.depth,
        bevelEnabled: !!part.bevel,
        bevelSize: part.bevel,
        bevelThickness: part.bevel,
        bevelSegments: 1,
        curveSegments: 1,
      }).translate(0, 0, -part.depth / 2);
    }
    case 'sweep': {
      const curve = new CatmullRomCurve3(part.path.map((p) => new Vector3(...p)));
      const steps = part.segments ?? 12;
      if (Array.isArray(part.profile)) return rectangularSweep(curve, steps, ...part.profile);
      return new TubeGeometry(curve, steps, part.profile.radius, 8, false);
    }
  }
}

interface MeshBuffer {
  positions: number[];
  normals: number[];
  colors: number[];
  uv: number[];
  styles: number[];
  translucent: boolean;
}
interface CompiledFinish {
  finish: ModelFinish;
  geometry: BufferGeometry;
  translucent: boolean;
}

interface GeometryPart {
  /** The model's name for its material; a scripted model may not name one. */
  key?: string;
  source: BufferGeometry;
  transform: Matrix4;
  style: ModelMaterial;
  mirrorX?: boolean;
}
function* geometryParts(model: ProceduralModel, commands?: readonly ModelCommand[]): Generator<GeometryPart> {
  if (isScriptModel(model)) {
    const prepared = commands ?? preparedCommands(model);
    if (!prepared) throw new Error('Model script has not been compiled.');
    for (const command of prepared)
      yield {
        key: command.style.part,
        source: commandGeometry(command),
        transform: new Matrix4().fromArray(command.matrix),
        style: command.style,
        mirrorX: command.mirrorX,
      };
    return;
  }
  for (const part of model.parts) {
    const pos = new Vector3(...('pos' in part ? part.pos : [0, 0, 0]));
    const rot = new Euler(...('rot' in part && part.rot ? part.rot : [0, 0, 0]));
    yield {
      key: part.material,
      source: makePart(part),
      transform: new Matrix4().compose(pos, new Quaternion().setFromEuler(rot), new Vector3(1, 1, 1)),
      style: model.materials[part.material],
      mirrorX: part.mirrorX,
    };
  }
}
/** Inches a finish's texture covers. */
const TEXTURE_IN = 24;
/** Which way a piece's grain runs: along its longest side (0 across, 1 up, 2 toward the front). */
function grainAxis(points: BufferAttribute | InterleavedBufferAttribute, transform: Matrix4, p: Vector3): number {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < points.count; i++) {
    p.fromBufferAttribute(points, i).applyMatrix4(transform);
    // Models are z up; baked geometry is y up.
    [p.x, p.z, p.y].forEach((v, k) => { min[k] = Math.min(min[k]!, v); max[k] = Math.max(max[k]!, v); });
  }
  const size = max.map((v, k) => v - min[k]!);
  return size.indexOf(Math.max(...size));
}
/** Texture at real size on every face, whatever shape it came from, with the grain along the piece. */
function textureUV(out: number[], p: Vector3, n: Vector3, grain: number): void {
  const at = [p.x, p.y, p.z], a = [Math.abs(n.x), Math.abs(n.y), Math.abs(n.z)];
  const face = a.indexOf(Math.max(...a));
  const [first, second] = [0, 1, 2].filter((k) => k !== face) as [number, number];
  const along = grain === second ? second : first;
  out.push(at[along]! / TEXTURE_IN, at[along === first ? second : first]! / TEXTURE_IN);
}
/**
 * Bake transforms, winding, and both model variants into one mesh per finish. `split` names the mesh a
 * material goes in instead, for materials that wear a finish of their own.
 */
export function compileFixtureModel(
  model: ProceduralModel,
  commands?: readonly ModelCommand[],
  split?: (key: string | undefined) => string | undefined,
): Map<string, CompiledFinish> {
  const buffers = new Map<string, MeshBuffer & { finish: ModelFinish }>();
  const position = new Vector3(),
    normal = new Vector3();
  const normalMatrix = new Matrix3(),
    color = new Color();
  const root = new Matrix4().makeRotationX(-Math.PI / 2);
  for (const { key, source, transform, style, mirrorX } of geometryParts(model, commands)) {
    const defaults = DEFAULT_STYLE[style.finish];
    const opacity = style.finish === 'glass' ? (style.opacity ?? defaults[2]) : 1;
    const group = split?.(key) || style.finish;
    let out = buffers.get(group);
    if (!out) {
      out = { finish: style.finish, positions: [], normals: [], colors: [], uv: [], styles: [], translucent: false };
      buffers.set(group, out);
    }
    out.translucent ||= opacity < 1;
    const points = source.getAttribute('position'),
      normals = source.getAttribute('normal');
    const indices = source.index;
    color.set(style.color);
    const grain = grainAxis(points, transform, position);
    const copies = mirrorX ? 2 : 1;
    for (let copy = 0; copy < copies; copy++) {
      const mirrored = copy === 1;
      const matrix = mirrored
        ? new Matrix4().makeScale(-1, 1, 1).multiply(transform).premultiply(root)
        : transform.clone().premultiply(root);
      const reflected = matrix.determinant() < 0;
      normalMatrix.getNormalMatrix(matrix);
      for (let i = 0, count = indices?.count ?? points.count; i < count; i++) {
        // Reflections reverse triangle winding. Keep the reflected normals outward.
        const corner = reflected && i % 3 !== 0 ? i + (i % 3 === 1 ? 1 : -1) : i;
        const vertex = indices ? indices.getX(corner) : corner;
        position.fromBufferAttribute(points, vertex).applyMatrix4(matrix);
        normal.fromBufferAttribute(normals, vertex).applyNormalMatrix(normalMatrix);
        out.positions.push(position.x, position.y, position.z);
        out.normals.push(normal.x, normal.y, normal.z);
        textureUV(out.uv, position, normal, grain);
        out.colors.push(color.r, color.g, color.b);
        out.styles.push(style.roughness ?? defaults[0], style.metalness ?? defaults[1], opacity);
      }
    }
    source.dispose();
  }

  const compiled = new Map<string, CompiledFinish>();
  for (const [group, mesh] of buffers) {
    const attribute = (values: number[], size: number) => new BufferAttribute(new Float32Array(values), size);
    const geometry = new BufferGeometry()
      .setAttribute('position', attribute(mesh.positions, 3))
      .setAttribute('normal', attribute(mesh.normals, 3))
      .setAttribute('uv', attribute(mesh.uv, 2))
      .setAttribute('color', attribute(mesh.colors, 3))
      .setAttribute('partStyle', attribute(mesh.styles, 3));
    geometry.computeBoundingSphere();
    compiled.set(group, { finish: mesh.finish, geometry, translucent: mesh.translucent });
  }
  return compiled;
}

export function disposeFixtureModel(compiled: ReadonlyMap<string, CompiledFinish>): void {
  for (const { geometry } of compiled.values()) geometry.dispose();
}

function finishTexture(finish: Exclude<ModelFinish, 'glass'>): CanvasTexture | null {
  const size = 256, canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const image = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const u = x / size, v = y / size, fine = hash(x, y) - 0.5;
      const shade =
        finish === 'wood'
          ? 214 + 52 * (streaks(v, u, 110, 5) - 0.5) + 46 * (streaks(v, u, 26, 2) - 0.5) + 6 * fine
          : finish === 'fabric'
            ? 220 + 12 * Math.sin(Math.PI * x / 2) * Math.sin(Math.PI * y / 2) + 20 * (noise(u, v, 12) - 0.5) + 26 * fine
            : finish === 'metal'
              ? 236 + 12 * (streaks(v, u, 128, 3) - 0.5)
              : 246 + 5 * fine;
      const i = (y * size + x) * 4;
      image.data[i] = image.data[i + 1] = image.data[i + 2] = shade;
      image.data[i + 3] = 255;
    }
  ctx.putImageData(image, 0, 0);
  const texture = new CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.anisotropy = 8;
  return texture;
}

function sharedMaterial(texture: CanvasTexture | null, transparent: boolean, opacity = 1): MeshStandardMaterial {
  const style = resolveDisplayStyle('solid', true);
  const material = new MeshStandardMaterial({
    vertexColors: true,
    map: texture,
    transparent,
    opacity: transparent ? opacity : style.fixtureOpacity,
    depthWrite: !transparent && style.fixtureDepthWrite,
  });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader =
      'attribute vec3 partStyle; varying vec3 vPartStyle;\n' +
      shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvPartStyle = partStyle;');
    shader.fragmentShader =
      'varying vec3 vPartStyle;\n' +
      shader.fragmentShader
        .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.a *= vPartStyle.z;')
        .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vPartStyle.x;')
        .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vPartStyle.y;');
  };
  // Depth occlusion wraps every material's hook in the same function, and three.js tells programs apart by that
  // function's text: without a key of its own this could be drawn by another material's program, with no
  // see-through glass and no shine.
  material.customProgramCacheKey = function (this: MeshStandardMaterial) {
    return 'fixture-parts|' + this.onBeforeCompile.toString();
  };
  return material;
}

interface CachedModel {
  source: ProceduralModel;
  signature: string;
  finishes: Map<string, CompiledFinish>;
  used: boolean;
}
/** Mesh names for parts with a finish: a material ID that cannot be mistaken for a model finish. */
const WORN = 'worn:';
/** Everything that decides how an item's finishes are drawn; empty when it is as it came. */
function finishKey(plan: Plan, f: Fixture): string {
  const ids = fixtureMaterialIds(f).filter((id) => plan.materials[id]);
  return ids.length ? JSON.stringify([f.materialId, f.partMaterials, ids.map((id) => plan.materials[id]), f.width, f.depth, fixtureTop(plan, f) - f.z]) : '';
}
type Materials = { map: CanvasTexture | null; solid: MeshStandardMaterial; translucent: MeshStandardMaterial };

export class FixtureModels {
  readonly boxes = new Group();
  readonly rects = new Group();
  private readonly softLift = typeof location === 'undefined' || new URLSearchParams(location.search).get('roomfx') !== 'off';
  private readonly materials = new Map<ModelFinish, Materials>();
  private readonly cache = new Map<string, CachedModel[]>();
  private readonly customMaterials = new ProceduralMaterialCache();
  private readonly instances = new Map<
    string,
    {
      group: Group;
      entity?: Entity;
      cache: CachedModel | null;
      loading: boolean;
      plain: boolean;
      customKey: string;
      pop: number;
      shape: string;
      used: boolean;
    }
  >();
  private boxParent?: Entity;
  private rectParent?: Entity;
  // Unit-size resources shared across all pending fixture instances. The
  // origin is at floor contact, just like compiled model geometry.
  private readonly loadingGeometry = new BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  private readonly loadingEdges = new EdgesGeometry(this.loadingGeometry);
  private readonly loadingFill = new MeshBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.17,
    depthWrite: false,
  });
  private readonly previewFill = new MeshStandardMaterial({
    color: 0xc28c43,
    transparent: true,
    opacity: 0.18,
    roughness: 0.9,
    depthWrite: false,
  });
  private readonly previewWire = new LineBasicMaterial({ color: 0xc28c43, depthWrite: false });
  private readonly loadingWire = new LineBasicMaterial({
    color: 0xfbbf24,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
  });
  private readonly pending = new Map<ScriptModel, AbortController>();
  private readonly failed = new WeakSet<ScriptModel>();
  revision = 0;

  constructor(
    private readonly world?: World,
    parent?: Entity,
  ) {
    this.boxes.name = 'ProceduralFixtureBoxes';
    this.rects.name = 'ProceduralWallFixtures';
    if (world && parent) {
      this.boxParent = world.createTransformEntity(this.boxes, { parent });
      this.rectParent = world.createTransformEntity(this.rects, { parent });
    }
    for (const finish of MODEL_FINISHES) {
      const map = finish === 'glass' || typeof document === 'undefined' ? null : finishTexture(finish);
      this.materials.set(finish, { map, solid: sharedMaterial(map, false), translucent: sharedMaterial(map, true) });
    }
  }

  private castsShadow(fixture: Fixture): boolean {
    return fixture.shape === 'box' && fixture.attachment.kind === 'floor' &&
      fixture.z < (this.softLift && fixture.kind === 'new' ? SHADOW_LIMIT : 2);
  }

  rebuild(plan: Plan, retain: Plan | null, preview = false, hiddenOn = false): void {
    for (const [id, instance] of this.instances) {
      const fixture = plan.fixtures.find((f) => f.id === id);
      const key = fixture ? finishKey(plan, fixture) : '';
      if (instance.customKey !== key) {
        this.releaseInstance(instance);
        this.instances.delete(id);
      } else instance.used = false;
    }
    this.customMaterials.sync(plan.materials);
    for (const [model, request] of this.pending) {
      if (![plan, retain].some((p) => p?.fixtures.some((f) => f.assetId && p.models[f.assetId] === model))) {
        request.abort();
        this.pending.delete(model);
      }
    }
    for (const versions of this.cache.values()) for (const entry of versions) entry.used = false;
    for (const fixture of plan.fixtures) {
      const id = fixture.assetId;
      const fresh = preview && !!retain && !retain.fixtures.some((f) => f.id === fixture.id);
      if (
        fixture.shape === 'point' ||
        fixture.category === 'soffit' ||
        (hiddenOn && fixture.kind === 'real' && plan.hiddenRegions.some((r) => r.fixtureId === fixture.id))
      )
        continue;
      const model = id ? resolveFixtureModel(plan.models, id) : null;
      const shadow = this.castsShadow(fixture);
      if (!model || !id) {
        if ((fixture.materialId && plan.materials[fixture.materialId]) || (fresh && fixture.shape === 'box'))
          this.updateInstance(plan, fixture, null, null, false, true, fresh);
        else if (shadow && this.world) this.updateInstance(plan, fixture, null, null);
        continue;
      }
      if (
        isScriptModel(model) &&
        !preparedCommands(model) &&
        !this.cache.get(id)?.some((entry) => entry.source === model)
      ) {
        if (!this.pending.has(model) && !this.failed.has(model)) {
          const controller = new AbortController();
          this.pending.set(model, controller);
          void prepareModelScript(model, controller.signal)
            .catch(() => {
              if (!controller.signal.aborted) this.failed.add(model);
            })
            .finally(() => {
              if (this.pending.get(model) === controller) this.pending.delete(model);
              if (!controller.signal.aborted) this.revision++;
            });
        }
        if (this.pending.has(model)) this.updateInstance(plan, fixture, model, null, true, false, false);
        else if (fixture.materialId && plan.materials[fixture.materialId])
          this.updateInstance(plan, fixture, null, null, false, true, fresh);
        else if (shadow && this.world) this.updateInstance(plan, fixture, null, null);
        continue;
      }
      this.updateInstance(plan, fixture, model, this.get(id, model), false, false, fresh);
    }
    for (const [id, instance] of this.instances) {
      if (instance.used) continue;
      this.releaseInstance(instance);
      this.instances.delete(id);
    }
    // Keep already-compiled assets from both sides of a proposal comparison.
    for (const [id, versions] of this.cache) {
      const model =
        retain && retain.fixtures.some((fixture) => fixture.assetId === id)
          ? resolveFixtureModel(retain.models, id)
          : null;
      const remaining = versions.filter((entry) => {
        if (entry.used || model === entry.source) return true;
        disposeFixtureModel(entry.finishes);
        return false;
      });
      if (remaining.length) this.cache.set(id, remaining);
      else this.cache.delete(id);
    }
  }

  animate(delta: number): void {
    for (const item of this.instances.values()) {
      if (item.pop >= 0.2) continue;
      item.pop = delta > 0 ? Math.min(0.2, item.pop + delta) : 0.2;
      const t = 1 - item.pop / 0.2,
        factor = 1 - 0.15 * t * t * t;
      for (const child of item.group.children)
        if (child.userData.popScale) child.scale.copy(child.userData.popScale).multiplyScalar(factor);
    }
  }

  hasVisual(id: string): boolean {
    const item = this.instances.get(id);
    return !!item && (!!item.cache || item.loading || item.plain);
  }

  dispose(): void {
    for (const request of this.pending.values()) request.abort();
    this.pending.clear();
    for (const item of this.instances.values()) this.releaseInstance(item);
    this.instances.clear();
    this.customMaterials.dispose();
    this.boxParent?.dispose({ disposeResources: false });
    this.rectParent?.dispose({ disposeResources: false });
    this.boxes.removeFromParent();
    this.rects.removeFromParent();
    for (const versions of this.cache.values()) for (const entry of versions) disposeFixtureModel(entry.finishes);
    this.cache.clear();
    for (const { map, solid, translucent } of this.materials.values()) {
      solid.dispose();
      translucent.dispose();
      map?.dispose();
    }
    this.materials.clear();
    this.loadingGeometry.dispose();
    this.loadingEdges.dispose();
    this.previewFill.dispose();
    this.previewWire.dispose();
    this.loadingFill.dispose();
    this.loadingWire.dispose();
  }

  private look(finish: ModelFinish, translucent: boolean): MeshStandardMaterial {
    const look = this.materials.get(finish)!;
    return translucent ? look.translucent : look.solid;
  }

  private get(id: string, model: ProceduralModel): CachedModel {
    const versions = this.cache.get(id) ?? [];
    let cached = versions.find((entry) => entry.source === model);
    if (!cached) {
      const signature = JSON.stringify(model);
      cached = versions.find((entry) => entry.signature === signature);
      if (!cached) {
        cached = { source: model, signature, finishes: compileFixtureModel(model), used: true };
        versions.push(cached);
        this.cache.set(id, versions);
      }
    }
    cached.used = true;
    return cached;
  }

  private releaseInstance(item: { group: Group; entity?: Entity }): void {
    // Geometry/materials are cache-owned. Removing the depth component lets
    // IWSDK restore/dispose its material clones before we release the cache.
    if (item.entity?.active) {
      if (item.entity.hasComponent(DepthOccludable)) item.entity.removeComponent(DepthOccludable);
      if (item.entity.hasComponent(ContactShadow)) item.entity.removeComponent(ContactShadow);
      item.entity.dispose({ disposeResources: false });
    }
    for (const child of item.group.children)
      if ((child instanceof Mesh || child instanceof LineSegments) && child.userData.ownedMaterialGeometry)
        child.geometry.dispose();
    item.group.removeFromParent();
    item.group.clear();
  }

  private updateInstance(
    plan: Plan,
    fixture: Exclude<Fixture, { shape: 'point' }>,
    model: ProceduralModel | null,
    cached: CachedModel | null,
    loading = false,
    plain = false,
    fresh = false,
  ): void {
    let { x, y } = fixture;
    let yaw = 0;
    if (fixture.shape === 'rect') {
      const { wallId, offset, side } = fixture.attachment;
      const wall = plan.walls.find((w) => w.id === wallId);
      const a = plan.nodes.find((n) => n.id === wall?.a),
        b = plan.nodes.find((n) => n.id === wall?.b);
      if (!wall || wall.demolish || !a || !b) return;
      const angle = Math.atan2(b.y - a.y, b.x - a.x),
        c = Math.cos(angle),
        s = Math.sin(angle);
      const face = ((wall.thickness + fixture.depth) * side) / 2;
      x = a.x + c * offset - s * face;
      y = a.y + s * offset + c * face;
      yaw = angle + (side === -1 ? Math.PI : 0);
    } else {
      yaw = fixture.yaw;
    }
    const definition = fixture.materialId ? plan.materials[fixture.materialId] : undefined;
    const customKey = finishKey(plan, fixture);
    const custom = definition && fixture.materialId && !loading;
    let item = this.instances.get(fixture.id);
    const priorLoading = !!item?.loading;
    if (
      item &&
      (item.cache !== cached ||
        item.loading !== loading ||
        item.plain !== plain ||
        item.customKey !== customKey ||
        item.shape !== fixture.shape)
    ) {
      this.releaseInstance(item);
      this.instances.delete(fixture.id);
      item = undefined;
    }
    if (!item) {
      const group = new Group();
      group.name = (loading ? 'FixtureLoading:' : model ? 'FixtureModel:' : 'FixtureShadow:') + fixture.id;
      if (loading || plain) {
        const geo = custom && plain ? this.loadingGeometry.clone() : this.loadingGeometry;
        if (custom && plain)
          applyPhysicalUV(
            geo,
            definition!,
            'box',
            1,
            0,
            fixture.width * INCH_M,
            (fixtureTop(plan, fixture) - fixture.z) * INCH_M,
            fixture.depth * INCH_M,
          );
        const fill = new Mesh(
          geo,
          custom && plain
            ? this.customMaterials.get(fixture.materialId!, definition!, 'fixture')
            : plain
              ? this.previewFill
              : this.loadingFill,
        );
        fill.userData.ownedMaterialGeometry = !!(custom && plain);
        fill.name = 'Loading fixture fill';
        fill.renderOrder = RENDER_ORDER.fixtureFill;
        const wire = new LineSegments(this.loadingEdges, plain ? this.previewWire : this.loadingWire);
        wire.userData.ownedMaterialGeometry = false;
        wire.name = 'Loading fixture outline';
        wire.renderOrder = RENDER_ORDER.fixture;
        group.add(fill, wire);
      }
      if (cached) {
        // One mesh for each finish it wears, and the rest of it as designed.
        const worn = customKey && !loading;
        const finishes = worn
          ? compileFixtureModel(model!, undefined, (key) => { const id = partMaterialId(plan, fixture, key); return id && WORN + id; })
          : cached.finishes;
        for (const [name, { finish, geometry, translucent }] of finishes) {
          const id = name.startsWith(WORN) ? name.slice(WORN.length) : undefined;
          const look = id ? plan.materials[id] : undefined;
          if (look)
            applyPhysicalUV(
              geometry,
              look,
              'box',
              1,
              0,
              (fixture.width * INCH_M) / model!.bounds[0],
              ((fixtureTop(plan, fixture) - fixture.z) * INCH_M) / model!.bounds[2],
              (fixture.depth * INCH_M) / model!.bounds[1],
            );
          const mesh = new Mesh(geometry, look ? this.customMaterials.get(id!, look, 'fixture') : this.look(finish, translucent));
          mesh.userData.ownedMaterialGeometry = finishes !== cached.finishes;
          mesh.renderOrder = RENDER_ORDER.fixture;
          mesh.userData.finish = finish;
          mesh.userData.translucent = translucent;
          group.add(mesh);
        }
      }
      const parent = fixture.shape === 'box' ? this.boxParent : this.rectParent;
      let entity: Entity | undefined;
      if (this.world && parent) {
        entity = this.world.createTransformEntity(group, { parent });
        if (cached || plain) entity.addComponent(DepthOccludable, { mode: OcclusionShadersMode.MinMaxSoftOcclusion });
      } else (fixture.shape === 'box' ? this.boxes : this.rects).add(group);
      item = {
        group,
        entity,
        cache: cached,
        loading,
        plain,
        customKey,
        pop: fresh && !priorLoading ? 0 : 0.2,
        shape: fixture.shape,
        used: true,
      };
      this.instances.set(fixture.id, item);
    }
    item.used = true;
    const { group, entity } = item;
    // Only an entity with a native floor shadow needs a floor-level parent.
    // Standalone previews keep their elevation on the group itself.
    const shadow = !!entity && this.castsShadow(fixture);
    group.position.set(x * INCH_M, shadow ? 0 : fixture.z * INCH_M, y * INCH_M);
    group.rotation.y = -yaw;
    // Keep the transform unscaled so ContactShadow's size is in real meters.
    if (loading || plain) {
      for (const child of group.children)
        if (child.name === 'Loading fixture fill' || child.name === 'Loading fixture outline') {
          child.position.y = shadow ? fixture.z * INCH_M : 0;
          child.scale.set(
            fixture.width * INCH_M,
            (fixtureTop(plan, fixture) - fixture.z) * INCH_M,
            fixture.depth * INCH_M,
          );
        }
    } else if (model)
      for (const child of group.children) {
        if (child.userData.finish !== undefined) {
          child.position.y = shadow ? fixture.z * INCH_M : 0;
          child.scale.set(
            (fixture.width * INCH_M) / model.bounds[0],
            ((fixtureTop(plan, fixture) - fixture.z) * INCH_M) / model.bounds[2],
            (fixture.depth * INCH_M) / model.bounds[1],
          );
        }
      }
    for (const child of group.children)
      if (
        child.name === 'Loading fixture fill' ||
        child.name === 'Loading fixture outline' ||
        child.userData.finish !== undefined
      ) {
        const scale = (child.userData.popScale ??= new Vector3());
        scale.copy(child.scale);
        if (item.pop < 0.2) {
          const t = 1 - item.pop / 0.2;
          child.scale.multiplyScalar(1 - 0.15 * t * t * t);
        }
      }
    if (entity) {
      if (shadow) {
        const adjust = this.softLift && fixture.kind === 'new';
        const width = fixture.width * INCH_M, depth = fixture.depth * INCH_M;
        const sx = adjust ? shadowSpan(width, fixture.z) : width * 1.15;
        const sy = adjust ? shadowSpan(depth, fixture.z) : depth * 1.15;
        const opacity = adjust ? shadowOpacity(fixture.z) : 0.55;
        if (!entity.hasComponent(ContactShadow)) {
          entity.addComponent(ContactShadow, { size: [sx, sy], opacity, height: 0.002 });
        } else {
          const size = entity.getVectorView(ContactShadow, 'size');
          if (size[0] !== Math.fround(sx)) size[0] = sx;
          if (size[1] !== Math.fround(sy)) size[1] = sy;
          if (entity.getValue(ContactShadow, 'opacity') !== Math.fround(opacity))
            entity.setValue(ContactShadow, 'opacity', opacity);
        }
      } else if (entity.hasComponent(ContactShadow)) entity.removeComponent(ContactShadow);
    }
  }
}
