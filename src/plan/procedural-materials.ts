import {
  BufferAttribute,
  type BufferGeometry,
  CanvasTexture,
  MeshStandardMaterial,
  RepeatWrapping,
  SRGBColorSpace,
  DoubleSide,
  type MeshStandardMaterialParameters,
} from '@iwsdk/core';
import type { CustomMaterial } from '../core/materials.js';
import { INCH_M } from '../core/units.js';

export const TEXTURE_SIZE = 512;
export const MATERIAL_REPEAT = 4; // four physical units in each tileable atlas
const tau = Math.PI * 2;
const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
const frac = (n: number) => n - Math.floor(n);
const color = (hex: string) => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
];
function hash(x: number, y: number): number {
  let n = Math.imul(x + 714, 374761393) ^ Math.imul(y + 337, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}
function noise(x: number, y: number, period: number): number {
  x *= period;
  y *= period;
  const i = Math.floor(x),
    j = Math.floor(y);
  let a = frac(x),
    b = frac(y);
  a = a * a * (3 - 2 * a);
  b = b * b * (3 - 2 * b);
  const u = i % period,
    v = j % period,
    un = (u + 1) % period,
    vn = (v + 1) % period;
  return (hash(u, v) * (1 - a) + hash(un, v) * a) * (1 - b) + (hash(u, vn) * (1 - a) + hash(un, vn) * a) * b;
}
export function synthesizeMaterial(d: CustomMaterial, size = TEXTURE_SIZE) {
  const albedo = new Uint8ClampedArray(size * size * 4),
    bump = new Uint8ClampedArray(albedo.length),
    roughness = new Uint8ClampedArray(albedo.length);
  const base = color(d.baseColor),
    secondary = d.secondaryColor ? color(d.secondaryColor) : base.map((v) => v * 0.72),
    grout = d.groutColor ? color(d.groutColor) : base.map((v) => v * 0.45);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size,
        v = (y + 0.5) / size,
        n = noise(u, v, 16) - 0.5,
        m = noise(u, v, 4) - 0.5,
        fine = hash(x, y) - 0.5;
      let mix = 0.1 + n * 0.1,
        tone = fine * 3,
        height = 128 + fine * 14,
        seam = false;
      if (d.pattern === 'plank' || d.pattern === 'tile' || d.pattern === 'brick' || d.pattern === 'stone') {
        let a = u * MATERIAL_REPEAT,
          b = v * MATERIAL_REPEAT;
        if (d.pattern === 'plank') b += (Math.floor(a) % 2) * 0.5;
        if (d.pattern === 'brick') a += (Math.floor(b) % 2) * 0.5;
        const ca = Math.floor(a) % MATERIAL_REPEAT,
          cb = Math.floor(b) % MATERIAL_REPEAT;
        const sw = (d.pattern === 'plank' ? 0.055 : 0.1) / d.tileWidthIn,
          sh = (d.pattern === 'plank' ? 0.055 : 0.1) / d.tileHeightIn;
        seam =
          Math.min(frac(a), 1 - frac(a)) < Math.max(0.004, sw / 2) ||
          Math.min(frac(b), 1 - frac(b)) < Math.max(0.004, sh / 2);
        mix = 0.12 + hash(ca, cb) * 0.27;
        if (d.pattern === 'plank') {
          const grain = Math.sin(tau * (u * 72 + 1.2 * Math.sin(tau * v * 2) + n * 0.8));
          tone += grain * 9 + n * 12;
          mix += Math.max(0, grain) * 0.13;
          height += grain * 23;
        } else if (d.pattern === 'stone') {
          tone += n * 30 + m * 18 + fine * 9;
          mix += n * 0.24;
          height += n * 48 + fine * 15;
        } else if (d.pattern === 'brick') {
          tone += n * 19 + fine * 13;
          height += n * 35 + fine * 24;
        } else {
          tone += n * 5;
          height += n * 12;
        }
      } else if (d.pattern === 'fabric' || d.pattern === 'carpet') {
        const weave = Math.sin(tau * u * 96) * Math.sin(tau * v * 96);
        tone += weave * 12 + fine * (d.pattern === 'carpet' ? 25 : 8);
        height += weave * 35 + fine * 35;
        mix += Math.abs(weave) * 0.18;
      } else if (d.pattern === 'concrete') {
        tone += m * 20 + n * 14 + fine * 6;
        height += n * 30;
      } else if (d.pattern === 'drywall') {
        tone += fine * 5 + n * 4;
        height += fine * 25 + n * 14;
      } else {
        tone += fine * 2;
        height += fine * 5;
      }
      const i = (y * size + x) * 4;
      for (let c = 0; c < 3; c++)
        albedo[i + c] = clamp(seam ? grout[c] + fine * 4 : base[c] * (1 - mix) + secondary[c] * mix + tone);
      const h = clamp(seam ? 45 : height),
        r = clamp(seam ? 255 : 220 + n * 30 + fine * 8);
      for (let c = 0; c < 3; c++) {
        bump[i + c] = h;
        roughness[i + c] = r;
      }
      albedo[i + 3] = bump[i + 3] = roughness[i + 3] = 255;
    }
  return { albedo, bump, roughness };
}
type CanvasFactory = () => HTMLCanvasElement;
function texture(bytes: Uint8ClampedArray, factory: CanvasFactory, srgb = false): CanvasTexture {
  const canvas = factory();
  canvas.width = canvas.height = TEXTURE_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Material canvas unavailable');
  const image = ctx.createImageData(TEXTURE_SIZE, TEXTURE_SIZE);
  image.data.set(bytes);
  ctx.putImageData(image, 0, 0);
  const map = new CanvasTexture(canvas);
  map.wrapS = map.wrapT = RepeatWrapping;
  if (srgb) map.colorSpace = SRGBColorSpace;
  return map;
}
type Entry = { signature: string; maps: CanvasTexture[]; variants: Map<string, MeshStandardMaterial> };
export class ProceduralMaterialCache {
  private readonly entries = new Map<string, Entry>();
  constructor(
    private readonly canvas: CanvasFactory | undefined = typeof document === 'undefined'
      ? undefined
      : () => document.createElement('canvas'),
  ) {}
  /** Call on immutable plan changes, before rebinding surface meshes. */
  sync(definitions: Record<string, CustomMaterial>): void {
    for (const [id, entry] of this.entries)
      if (!Object.hasOwn(definitions, id) || entry.signature !== JSON.stringify(definitions[id])) {
        this.release(entry);
        this.entries.delete(id);
      }
  }
  get(
    id: string,
    definition: CustomMaterial,
    variant = 'solid',
    style: MeshStandardMaterialParameters = {},
  ): MeshStandardMaterial {
    const signature = JSON.stringify(definition);
    let entry = this.entries.get(id);
    if (entry && entry.signature !== signature) {
      this.release(entry);
      this.entries.delete(id);
      entry = undefined;
    }
    if (!entry) {
      const maps: CanvasTexture[] = [];
      try {
        if (this.canvas) {
          const pixels = synthesizeMaterial(definition);
          maps.push(texture(pixels.albedo, this.canvas, true));
          maps.push(texture(pixels.bump, this.canvas));
          maps.push(texture(pixels.roughness, this.canvas));
        }
      } catch (error) {
        for (const map of maps) map.dispose();
        throw error;
      }
      entry = { signature, maps, variants: new Map() };
      this.entries.set(id, entry);
    }
    let material = entry.variants.get(variant);
    if (!material) {
      material = new MeshStandardMaterial({
        color: entry.maps.length ? 0xffffff : definition.baseColor,
        map: entry.maps[0] ?? null,
        bumpMap: entry.maps[1] ?? null,
        roughnessMap: entry.maps[2] ?? null,
        bumpScale: definition.bumpStrength * 0.002,
        roughness: definition.roughness,
        metalness: definition.metalness,
        side: DoubleSide,
        ...style,
      });
      material.name = 'CustomMaterial:' + id + ':' + variant;
      entry.variants.set(variant, material);
    }
    return material;
  }
  private release(entry: Entry) {
    for (const mat of entry.variants.values()) mat.dispose();
    for (const map of entry.maps) map.dispose();
  }
  dispose(): void {
    for (const e of this.entries.values()) this.release(e);
    this.entries.clear();
  }
}
/** UVs use physical metres, rotating before scaling so unequal tile dimensions stay correct. */
export function physicalUV(u: number, v: number, d: CustomMaterial): [number, number] {
  const angle = ((d.rotationDeg % 360) * Math.PI) / 180,
    c = Math.cos(angle),
    s = Math.sin(angle);
  return [
    (u * c + v * s) / (d.tileWidthIn * INCH_M * MATERIAL_REPEAT),
    (-u * s + v * c) / (d.tileHeightIn * INCH_M * MATERIAL_REPEAT),
  ];
}
/** Geometry is owned by the caller. Walls supply an along-wall axis; other surfaces use planar dominant-face mapping. */
export function applyPhysicalUV(
  geometry: BufferGeometry,
  d: CustomMaterial,
  mode: 'floor' | 'wall' | 'box' = 'floor',
  axisX = 1,
  axisZ = 0,
  sx = 1,
  sy = 1,
  sz = 1,
): void {
  const p = geometry.getAttribute('position'),
    normal = geometry.getAttribute('normal'),
    uv = new Float32Array(p.count * 2);
  const angle = ((d.rotationDeg % 360) * Math.PI) / 180,
    c = Math.cos(angle),
    s = Math.sin(angle),
    iw = 1 / (d.tileWidthIn * INCH_M * MATERIAL_REPEAT),
    ih = 1 / (d.tileHeightIn * INCH_M * MATERIAL_REPEAT);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i) * sx,
      y = p.getY(i) * sy,
      z = p.getZ(i) * sz;
    let u = x,
      v = z;
    if (mode === 'wall') {
      if (!normal || Math.abs(normal.getY(i)) < 0.5) {
        const along = normal ? Math.abs(normal.getX(i) * axisX + normal.getZ(i) * axisZ) : 0;
        u = along > 0.75 ? -x * axisZ + z * axisX : x * axisX + z * axisZ;
        v = y;
      }
    } else if (mode === 'box' && normal) {
      const nx = Math.abs(normal.getX(i) / sx),
        ny = Math.abs(normal.getY(i) / sy),
        nz = Math.abs(normal.getZ(i) / sz);
      if (ny < nx || ny < nz) {
        u = nx > nz ? z : x;
        v = y;
      }
    }
    uv[i * 2] = (u * c + v * s) * iw;
    uv[i * 2 + 1] = (-u * s + v * c) * ih;
  }
  geometry.setAttribute('uv', new BufferAttribute(uv, 2));
}
