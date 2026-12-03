/**
 * Hyperscape's SPZ (gzip, "NGSP" v2, flags 0x0C) is not the standard SPZ:
 * rotations are axis-angle vectors and the higher-order colour (SH) is stored
 * as three planes of Y, U, V bytes. Decoded here exactly as the
 * hyperscape-spz-tools viewer does (viewer/format.js, docs/rendering.md), into
 * plain arrays. Hyperscape renders them with the RayQuadratic kernel, not Gaussians.
 */

export const HYPERSCAPE_FLAGS = 0x0c;
const C0 = 0.2820948064;

export interface SpzHeader {
  count: number;
  degree: number;
  fractionalBits: number;
  flags: number;
}

/** Splats in the capture's own frame (Hyperscape: Z up). */
export interface DecodedSplats {
  count: number;
  degree: number;
  /** xyz per splat. */
  centers: Float32Array;
  /** Linear scales, xyz per splat. */
  scales: Float32Array;
  /** Unit quaternions, xyzw per splat. */
  quats: Float32Array;
  /** Peak opacity 0..1. */
  opacity: Float32Array;
  /** Base colour (0.5 + C0 * DC), rgb per splat; may go outside 0..1. */
  rgb: Float32Array;
  /** SH coefficients per band (1, 2, 3), each coefficient's rgb in a row per splat: 9, 15, 21 floats. */
  sh: Float32Array[];
  /** Largest |coefficient| per band, for quantizing. */
  shMax: number[];
}

/** Coefficients per SH band (degree 1, 2, 3). */
export const SH_BAND_TERMS = [3, 5, 7];

export function readSpzHeader(raw: Uint8Array): SpzHeader {
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  if (raw.length < 16 || dv.getUint32(0, true) !== 0x5053474e || dv.getUint32(4, true) !== 2) throw new Error('Not an SPZ version 2 file.');
  return { count: dv.getUint32(8, true), degree: raw[12]!, fractionalBits: raw[13]!, flags: raw[14]! };
}

export function isHyperscapeSpz(raw: Uint8Array): boolean {
  try {
    return readSpzHeader(raw).flags === HYPERSCAPE_FLAGS;
  } catch {
    return false;
  }
}

/** Unzip an SPZ file (gzip) in the browser. */
export async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as unknown as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Decode an already-unzipped Hyperscape SPZ. */
export function decodeHyperscapeSpz(raw: Uint8Array, maxDegree = 3): DecodedSplats {
  const { count: n, degree: fileDegree, fractionalBits, flags } = readSpzHeader(raw);
  if (flags !== HYPERSCAPE_FLAGS) throw new Error(`Not a Hyperscape SPZ (flags ${flags}).`);
  const terms = (fileDegree + 1) ** 2 - 1;
  if (raw.length !== 16 + n * (19 + 3 * terms)) throw new Error('SPZ sizes do not match its header.');
  const degree = Math.min(fileDegree, maxDegree);
  const d = raw.subarray(16);
  const posScale = 2 ** -fractionalBits;
  const centers = new Float32Array(n * 3);
  const scales = new Float32Array(n * 3);
  const quats = new Float32Array(n * 4);
  const opacity = new Float32Array(n);
  const rgb = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    let rx = 0, ry = 0, rz = 0;
    for (let a = 0; a < 3; a++) {
      const j = i * 9 + a * 3;
      const k = i * 3 + a;
      centers[k] = (((d[j]! | (d[j + 1]! << 8) | (d[j + 2]! << 16)) << 8) >> 8) * posScale;
      rgb[k] = 0.5 + C0 * ((d[10 * n + k]! / 255 - 0.5) / 0.15);
      scales[k] = Math.exp(d[13 * n + k]! / 16 - 10);
      const r = d[16 * n + k]! * ((2 * Math.PI) / 255) - Math.PI;
      if (a === 0) rx = r;
      else if (a === 1) ry = r;
      else rz = r;
    }
    opacity[i] = d[9 * n + i]! / 255;
    // Axis-angle vector to quaternion (small-angle guard as the viewer).
    const theta = Math.hypot(rx, ry, rz);
    const w = theta > 1e-7 ? Math.sin(theta / 2) / theta : 0.5;
    quats[i * 4] = rx * w;
    quats[i * 4 + 1] = ry * w;
    quats[i * 4 + 2] = rz * w;
    quats[i * 4 + 3] = Math.cos(theta / 2);
  }
  // Higher-order colour: Y, U, V planes of N x T bytes each.
  const sh: Float32Array[] = [];
  const shMax: number[] = [];
  const stride = n * terms;
  let first = 0;
  for (let band = 0; band < degree; band++) {
    const bt = SH_BAND_TERMS[band]!;
    const out = new Float32Array(n * bt * 3);
    let max = 0;
    for (let i = 0; i < n; i++)
      for (let t = 0; t < bt; t++) {
        const off = 19 * n + i * terms + first + t;
        const y = (d[off]! - 128) / 128;
        const u = (d[off + stride]! - 128) / 128;
        const v = (d[off + 2 * stride]! - 128) / 128;
        const o = (i * bt + t) * 3;
        out[o] = (y + 1.5748 * v - 0.5) / C0;
        out[o + 1] = (y - 0.1873 * u - 0.4681 * v - 0.5) / C0;
        out[o + 2] = (y + 1.8556 * u - 0.5) / C0;
        max = Math.max(max, Math.abs(out[o]!), Math.abs(out[o + 1]!), Math.abs(out[o + 2]!));
      }
    sh.push(out);
    shMax.push(max || 1);
    first += bt;
  }
  return { count: n, degree, centers, scales, quats, opacity, rgb, sh, shMax };
}
