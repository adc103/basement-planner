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
import { libraryLook } from '../core/finishes.js';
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
export function hash(x: number, y: number): number {
  let n = Math.imul(x + 714, 374761393) ^ Math.imul(y + 337, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}
export function noise(x: number, y: number, period: number): number {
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
/** Noise finer across than along, for wood grain. Tiles like `noise`. */
export function streaks(x: number, y: number, across: number, along: number): number {
  x *= across;
  y *= along;
  const i = Math.floor(x),
    j = Math.floor(y),
    a = frac(x);
  let b = frac(y);
  b = b * b * (3 - 2 * b);
  const u = i % across,
    un = (u + 1) % across,
    v = j % along,
    vn = (v + 1) % along;
  return (hash(u, v) * (1 - a) + hash(un, v) * a) * (1 - b) + (hash(u, vn) * (1 - a) + hash(un, vn) * a) * b;
}
/** A finish's colors as numbers, ready to sample many times. */
function palette(d: CustomMaterial) {
  const base = color(d.baseColor);
  return {
    base,
    secondary: d.secondaryColor ? color(d.secondaryColor) : base.map((v) => v * 0.72),
    grout: d.groutColor ? color(d.groutColor) : base.map((v) => v * 0.45),
  };
}
type Texel = { r: number; g: number; b: number; height: number; rough: number };
/** One point of the repeating texture, u and v from 0 to 1. seamU and seamV: the thinnest a joint may be, in units. */
function texel(d: CustomMaterial, colors: ReturnType<typeof palette>, u: number, v: number, x: number, y: number,
  seamU: number, seamV: number, out: Texel): Texel {
  const { base, secondary, grout } = colors;
  const n = noise(u, v, 16) - 0.5,
    m = noise(u, v, 4) - 0.5,
    fine = hash(x, y) - 0.5;
  let mix = 0.1 + n * 0.1,
    tone = fine * 3,
    height = 128 + fine * 14,
    seam = 0;
  if (d.pattern === 'plank' || d.pattern === 'tile' || d.pattern === 'brick' || d.pattern === 'stone') {
    let a = u * MATERIAL_REPEAT,
      b = v * MATERIAL_REPEAT;
    // Boards start at uneven places, like a real floor; bricks step by half.
    if (d.pattern === 'plank') b += [0, 0.38, 0.71, 0.17][Math.floor(a) % 4]!;
    if (d.pattern === 'brick') a += (Math.floor(b) % 2) * 0.5;
    const ca = Math.floor(a) % MATERIAL_REPEAT,
      cb = Math.floor(b) % MATERIAL_REPEAT;
    const joint = d.pattern === 'plank' ? 0.055 : d.pattern === 'brick' ? 0.3 : d.pattern === 'stone' ? 0.25 : 0.14;
    const thin = joint / d.tileHeightIn / 2;
    if (Math.min(frac(a), 1 - frac(a)) < Math.max(seamU, joint / d.tileWidthIn / 2)) seam = 1;
    // One dot of a long board is far wider than the crack at its end: draw that crack fainter, not fatter.
    else if (Math.min(frac(b), 1 - frac(b)) < Math.max(seamV, thin)) seam = d.pattern === 'plank' ? Math.min(1, Math.sqrt(thin / seamV)) : 1;
    const piece = hash(ca + 11, cb + 5);
    mix = 0.08 + piece * 0.3;
    if (d.pattern === 'plank') {
      // Long uneven streaks, different on every board, over broad light and dark bands.
      const shift = piece * 7;
      const long = streaks(frac(u + shift), frac(v + shift), 160, 6) - 0.5,
        band = streaks(frac(u + shift), frac(v + shift * 2), 36, 3) - 0.5;
      mix += (long * 0.45 + band * 0.55) * 0.8;
      mix = Math.max(0, Math.min(1, mix));
      tone += long * 10 + (piece - 0.5) * 16;
      height += long * 46;
    } else if (d.pattern === 'stone') {
      tone += n * 30 + m * 18 + fine * 9 + (piece - 0.5) * 20;
      mix += n * 0.24;
      height += n * 48 + fine * 15;
    } else if (d.pattern === 'brick') {
      tone += n * 19 + fine * 13 * Math.min(1, d.roughness * 1.2);
      height += n * 35 + fine * 24 * d.roughness;
    } else {
      tone += n * 5;
      height += n * 12;
    }
  } else if (d.pattern === 'fabric' || d.pattern === 'carpet') {
    const weave = Math.sin(tau * u * 96) * Math.sin(tau * v * 96);
    if (d.pattern === 'carpet') {
      const tuft = noise(u, v, 256) - 0.5;
      tone += tuft * 18 + fine * 20 + m * 8;
      height += tuft * 90 + fine * 35;
      mix += Math.max(0, -tuft) * 0.45;
    } else {
      tone += weave * 12 + fine * 8;
      height += weave * 35 + fine * 35;
      mix += Math.abs(weave) * 0.18;
    }
  } else if (d.pattern === 'concrete') {
    const cloud = noise(u, v, 8) - 0.5;
    mix = Math.max(0, 0.3 + m * 0.7 + cloud * 0.45 + n * 0.25);
    tone += n * 8 + fine * 6;
    height += n * 30;
  } else if (d.pattern === 'drywall') {
    tone += fine * 3 + n * 2;
    height += fine * 25 + n * 14;
  } else {
    tone += fine * 2;
    height += fine * 5;
  }
  const at = (c: number) => clamp((grout[c]! + fine * 4) * seam + (base[c]! * (1 - mix) + secondary[c]! * mix + tone) * (1 - seam));
  out.r = at(0);
  out.g = at(1);
  out.b = at(2);
  out.height = clamp(45 * seam + height * (1 - seam));
  out.rough = clamp(255 * seam + (220 + n * 30 + fine * 8) * (1 - seam));
  return out;
}
const scratch: Texel = { r: 0, g: 0, b: 0, height: 0, rough: 0 };

export function synthesizeMaterial(d: CustomMaterial, size = TEXTURE_SIZE) {
  const albedo = new Uint8ClampedArray(size * size * 4),
    bump = new Uint8ClampedArray(albedo.length),
    roughness = new Uint8ClampedArray(albedo.length),
    colors = palette(d);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const t = texel(d, colors, (x + 0.5) / size, (y + 0.5) / size, x, y, 0.004, 0.004, scratch);
      const i = (y * size + x) * 4;
      albedo[i] = t.r;
      albedo[i + 1] = t.g;
      albedo[i + 2] = t.b;
      bump[i] = bump[i + 1] = bump[i + 2] = t.height;
      roughness[i] = roughness[i + 1] = roughness[i + 2] = t.rough;
      albedo[i + 3] = bump[i + 3] = roughness[i + 3] = 255;
    }
  return { albedo, bump, roughness };
}

/** A small picture of a finish at true proportions, `spanIn` inches wide, for a button. */
export function synthesizeSwatch(d: CustomMaterial, width: number, height: number, spanIn = 30): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4),
    colors = palette(d),
    step = spanIn / width,
    turned = Math.round(d.rotationDeg / 90) % 2 !== 0,
    unitU = d.tileWidthIn * MATERIAL_REPEAT,
    unitV = d.tileHeightIn * MATERIAL_REPEAT;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const px = (x + 0.5) * step,
        py = (y + 0.5) * step;
      const t = texel(d, colors, frac((turned ? py : px) / unitU), frac((turned ? px : py) / unitV), x, y,
        (step * 0.55) / d.tileWidthIn, (step * 0.55) / d.tileHeightIn, scratch);
      const i = (y * width + x) * 4;
      out[i] = t.r;
      out[i + 1] = t.g;
      out[i + 2] = t.b;
      out[i + 3] = 255;
    }
  return out;
}
type CanvasFactory = () => HTMLCanvasElement;
function texture(bytes: Uint8ClampedArray, factory: CanvasFactory, srgb = false): CanvasTexture {
  const canvas = factory();
  const size = Math.sqrt(bytes.length / 4);
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Material canvas unavailable');
  const image = ctx.createImageData(size, size);
  image.data.set(bytes);
  ctx.putImageData(image, 0, 0);
  const map = new CanvasTexture(canvas);
  map.wrapS = map.wrapT = RepeatWrapping;
  // Floors are seen at a low angle: keep the pattern sharp further away.
  map.anisotropy = 8;
  if (srgb) map.colorSpace = SRGBColorSpace;
  return map;
}
/** A finish only being tried out: half the detail, so pointing at one does not stall a frame for long. */
export const TRY = 'try:';
/** Finishes no surface holds any more that stay ready, so trying several back and forth is quick. */
const SPARE = 8;
type Entry = { signature: string; used: number; maps: CanvasTexture[]; variants: Map<string, MeshStandardMaterial> };
export class ProceduralMaterialCache {
  private readonly entries = new Map<string, Entry>();
  private clock = 0;
  constructor(
    private readonly canvas: CanvasFactory | undefined = typeof document === 'undefined'
      ? undefined
      : () => document.createElement('canvas'),
  ) {}
  /** Call on immutable plan changes, before rebinding surface meshes. */
  sync(definitions: Record<string, CustomMaterial>): void {
    const spare: [string, Entry][] = [];
    for (const [id, entry] of this.entries) {
      if (!Object.hasOwn(definitions, id) && (id.startsWith(TRY) || libraryLook(id))) spare.push([id, entry]);
      else if (!Object.hasOwn(definitions, id) || entry.signature !== JSON.stringify(definitions[id])) this.drop(id, entry);
    }
    if (spare.length > SPARE)
      for (const [id, entry] of spare.sort((a, b) => a[1].used - b[1].used).slice(0, -SPARE)) this.drop(id, entry);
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
          const pixels = synthesizeMaterial(definition, id.startsWith(TRY) ? TEXTURE_SIZE / 2 : TEXTURE_SIZE);
          maps.push(texture(pixels.albedo, this.canvas, true));
          maps.push(texture(pixels.bump, this.canvas));
          maps.push(texture(pixels.roughness, this.canvas));
        }
      } catch (error) {
        for (const map of maps) map.dispose();
        throw error;
      }
      entry = { signature, used: 0, maps, variants: new Map() };
      this.entries.set(id, entry);
    }
    entry.used = ++this.clock;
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
  private drop(id: string, entry: Entry) {
    this.release(entry);
    this.entries.delete(id);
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
