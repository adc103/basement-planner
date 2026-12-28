import { describe, expect, it } from 'vitest';
import { Matrix4, PerspectiveCamera, Vector4 } from '@iwsdk/core';
import { FLOATS_PER_SPLAT } from '../src/core/cutSplatData';
import { joined, type HideFill, type HideTarget } from '../src/core/hide-fill';
import { hideEyes, HidePruner } from '../src/core/hidePrune';
import { openingRect } from '../src/capture/low-res-splats';

const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const target: HideTarget = { id: 'a', x: 0, y: 0, z: 0, width: 1, depth: 1, height: 1, yaw: 0, walls: [] };
/** A box's sides as mask triangles. */
function box(r: number, h: number): Float32Array {
  const out: number[] = [], q = (...c: number[][]) => { for (const j of [0, 1, 2, 0, 2, 3]) out.push(...c[j]!); };
  for (const [a, b] of [[[-r, -r], [r, -r]], [[r, -r], [r, r]], [[r, r], [-r, r]], [[-r, r], [-r, -r]]]) q([a![0]!, 0, a![1]!], [b![0]!, 0, b![1]!], [b![0]!, h, b![1]!], [a![0]!, h, a![1]!]);
  return new Float32Array(out);
}
const fill: HideFill = { id: 'a', pictures: [], masks: [box(0.5, 1)], block: new Float32Array(), mean: [0, 0, 0] };
/** A round, solid splat. */
const splat = (x: number, y: number, z: number, s = 0.3, opacity = 1) => [x, y, z, opacity, 0, 0, 0, 1, s, s, s, 0, 1, 1, 1, 0];
const kept = (under: number[][], over: number[][]) => {
  const flat = (l: number[][]) => new Float32Array(l.flat());
  expect(splat(0, 0, 0)).toHaveLength(FLOATS_PER_SPLAT);
  const p = new HidePruner(flat(under), flat(over), I, [target], [fill]);
  while (!p.step());
  const k = p.result()!, bit = (i: number) => !!(k[i >> 3]! & (1 << (i & 7)));
  return { under: under.map((_, i) => bit(i)), over: over.map((_, i) => bit(under.length + i)) };
};

describe('what stands in for a hidden object', () => {
  it('keeps what can be seen where it stood, and drops what never can', () => {
    const r = kept([splat(0, 0.3, 0)], [
      splat(1.5, 0.6, 0), // beyond it from the other side
      splat(0, 7, 0, 0.05), // far overhead
    ]);
    expect(r.under).toEqual([true]);
    expect(r.over).toEqual([true, false]);
  });
  it('drops what is buried behind solid layers from everywhere', () => {
    const shell = [];
    for (let i = 0; i < 400; i++) {
      const y = 1 - (2 * i + 1) / 400, a = i * 2.399963, s = Math.sqrt(1 - y * y);
      shell.push(splat(0.45 * s * Math.cos(a), 0.5 + 0.45 * y, 0.45 * s * Math.sin(a), 0.12));
    }
    const r = kept([], [splat(0, 0.5, 0, 0.02), ...shell]);
    expect(r.over[0]).toBe(false);
    expect(r.over.slice(1).filter(Boolean).length).toBeGreaterThan(300);
  });
  it('looks only from where you can stand: not from behind the wall beside it', () => {
    const against = { ...target, walls: [{ nx: 0, nz: 1, d: -0.6 }] };
    expect(hideEyes(target).length).toBeGreaterThan(hideEyes(against).length);
    for (const [, , z] of hideEyes(against)) expect(z).toBeGreaterThan(-0.6);
  });
});

it('joins marked cells into few rectangles that cover exactly them', () => {
  const w = 9, h = 7, on = Uint8Array.from({ length: w * h }, (_, i) => (i % w < 6 && i / w > 1 && i !== 31 ? 1 : 0)), want = on.slice(), got = new Uint8Array(w * h);
  let n = 0;
  joined(on, w, h, (x0, y0, x1, y1) => {
    n++;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) got[y * w + x]!++;
  });
  expect([...got]).toEqual([...want]);
  expect(n).toBeLessThan(8);
});

it('draws only the part of the picture an opening fills, and all of it up close', () => {
  const c = new PerspectiveCamera(90, 1, 0.1, 10);
  c.updateMatrixWorld();
  const eye = [new Matrix4().multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse)], out = new Vector4();
  // Two meters ahead, a meter wide: a quarter of the way across from the middle either side.
  openingRect([-0.5, -0.5, -2, 0.5, 0.5, -2], eye, 400, 400, out);
  expect(out.toArray()).toEqual([147, 147, 106, 106]);
  openingRect([-0.5, -0.5, -2, 0.5, 0.5, 1], eye, 400, 400, out);
  expect(out.toArray()).toEqual([0, 0, 400, 400]);
});
