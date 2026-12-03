import { describe, expect, it } from 'vitest';
import { decodeHyperscapeSpz, isHyperscapeSpz, readSpzHeader } from '../src/core/hyperscapeSpz';

/** Writes an unzipped Hyperscape SPZ (flags 0x0C) by the layout in hyperscape-spz-tools docs/rendering.md. */
function hyperscapeBytes(degree: number, splats: { p: number[]; a: number; dcByte: number[]; lnScaleByte: number[]; rotByte: number[]; yuv?: number[][] }[]): Uint8Array {
  const n = splats.length;
  const terms = (degree + 1) ** 2 - 1;
  const out = new Uint8Array(16 + n * (19 + 3 * terms));
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x5053474e, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, n, true);
  out[12] = degree;
  out[13] = 12;
  out[14] = 0x0c;
  const d = out.subarray(16);
  splats.forEach((s, i) => {
    for (let a = 0; a < 3; a++) {
      const v = Math.round(s.p[a]! * 4096) & 0xffffff;
      d[i * 9 + a * 3] = v & 255;
      d[i * 9 + a * 3 + 1] = (v >> 8) & 255;
      d[i * 9 + a * 3 + 2] = (v >> 16) & 255;
      d[10 * n + i * 3 + a] = s.dcByte[a]!;
      d[13 * n + i * 3 + a] = s.lnScaleByte[a]!;
      d[16 * n + i * 3 + a] = s.rotByte[a]!;
    }
    d[9 * n + i] = s.a;
    for (let t = 0; t < terms; t++) for (let c = 0; c < 3; c++) d[19 * n + c * n * terms + i * terms + t] = s.yuv?.[t]?.[c] ?? 128;
  });
  return out;
}

describe('Hyperscape SPZ', () => {
  const one = { p: [1.5, -2, 0.25], a: 204, dcByte: [255, 128, 0], lnScaleByte: [112, 128, 144], rotByte: [191, 128, 128] };

  it('reads the header and tells it from a standard SPZ', () => {
    const raw = hyperscapeBytes(0, [one]);
    expect(readSpzHeader(raw)).toEqual({ count: 1, degree: 0, fractionalBits: 12, flags: 12 });
    expect(isHyperscapeSpz(raw)).toBe(true);
    raw[14] = 0;
    expect(isHyperscapeSpz(raw)).toBe(false);
  });

  it('decodes position, opacity, colour, scale and the axis-angle rotation as the viewer does', () => {
    const s = decodeHyperscapeSpz(hyperscapeBytes(0, [one]));
    expect([...s.centers]).toEqual([1.5, -2, 0.25]);
    expect(s.opacity[0]).toBeCloseTo(0.8);
    // rgb = 0.5 + C0 * (byte/255 - 0.5) / 0.15
    expect(s.rgb[0]).toBeCloseTo(0.5 + 0.2820948064 * (0.5 / 0.15), 5);
    expect(s.rgb[2]).toBeCloseTo(0.5 - 0.2820948064 * (0.5 / 0.15), 5);
    expect(s.scales[0]).toBeCloseTo(Math.exp(112 / 16 - 10), 6);
    // Rotation vector (r, 0, 0) with r = byte * 2pi/255 - pi: a turn about x.
    const r = 191 * ((2 * Math.PI) / 255) - Math.PI;
    const rot0 = 128 * ((2 * Math.PI) / 255) - Math.PI;
    const th = Math.hypot(r, rot0, rot0);
    expect(s.quats[0]).toBeCloseTo((r * Math.sin(th / 2)) / th, 6);
    expect(s.quats[3]).toBeCloseTo(Math.cos(th / 2), 6);
    expect(Math.hypot(...s.quats)).toBeCloseTo(1, 6);
  });

  it('decodes planar YUV colour detail into RGB SH bands', () => {
    // Degree 1: three coefficients; give the first one Y=1 (byte 255), U=V=0.
    const raw = hyperscapeBytes(1, [{ ...one, yuv: [[255, 128, 128]] }, one]);
    const s = decodeHyperscapeSpz(raw);
    expect(s.sh).toHaveLength(1);
    const y = 127 / 128;
    expect(s.sh[0]![0]).toBeCloseTo((y - 0.5) / 0.2820948064, 5);
    expect(s.sh[0]![1]).toBeCloseTo((y - 0.5) / 0.2820948064, 5);
    // A neutral byte (128) is -0.5 / C0 for every channel.
    expect(s.sh[0]![3]).toBeCloseTo(-0.5 / 0.2820948064, 5);
    expect(s.shMax[0]).toBeGreaterThan(1.7);
    // Capped degree drops bands.
    expect(decodeHyperscapeSpz(raw, 0).sh).toHaveLength(0);
  });

  it('refuses a file whose sizes do not match', () => {
    expect(() => decodeHyperscapeSpz(hyperscapeBytes(1, [one]).subarray(0, 30))).toThrow();
  });
});
