import { describe, expect, it } from 'vitest';
import { drawOrder, HideBuilder, type HideTarget } from '../src/core/hide-fill';
import { FLOATS_PER_SPLAT } from '../src/core/cutSplatData';
import type { DecodedSplats } from '../src/core/hyperscapeSpz';

const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
type Flat = { at: number[]; n: 'x' | 'y' | 'z'; rgb: number[] };
/** Flat points 3 cm across, facing along n, as a photo scan covers things. */
const sheet = (n: Flat['n'], fixed: number, a: [number, number], b: [number, number], rgb: number[], step = 0.03): Flat[] => {
  const out: Flat[] = [];
  for (let u = a[0]; u <= a[1]; u += step) for (let v = b[0]; v <= b[1]; v += step) out.push({ n, rgb, at: n === 'y' ? [u, fixed, v] : n === 'z' ? [u, v, fixed] : [fixed, v, u] });
  return out;
};
const block = (x: [number, number], z: [number, number], y: [number, number], rgb: number[]) => [
  ...sheet('y', y[1], x, z, rgb), ...sheet('z', z[0], x, y, rgb), ...sheet('z', z[1], x, y, rgb), ...sheet('x', x[0], z, y, rgb), ...sheet('x', x[1], z, y, rgb),
];
function scan(parts: Flat[]): DecodedSplats {
  const n = parts.length, s: DecodedSplats = { count: n, degree: 0, centers: new Float32Array(n * 3), scales: new Float32Array(n * 3), quats: new Float32Array(n * 4), opacity: new Float32Array(n).fill(0.98), rgb: new Float32Array(n * 3), sh: [], shMax: [] };
  parts.forEach((p, i) => {
    s.centers.set(p.at, i * 3); s.rgb.set(p.rgb, i * 3); s.quats[i * 4 + 3] = 1;
    s.scales.set(['x', 'y', 'z'].map((a) => (a === p.n ? 0.001 : 0.02)), i * 3);
  });
  return s;
}
const FLOOR = [0.5, 0.35, 0.2], WALL = [0.7, 0.7, 0.65], TABLE = [0.9, 0.1, 0.1], COUCH = [0.1, 0.1, 0.9];
const table = block([-0.3, 0.3], [-0.48, -0.1], [0.04, 0.5], TABLE), couch = block([0.8, 1.5], [-0.4, 0.4], [0.04, 0.7], COUCH);
/** Nothing was scanned under the table or behind it. */
const room = scan([
  ...sheet('y', 0, [-1.5, 1.6], [-0.5, 1.6], FLOOR).filter(({ at }) => !(Math.abs(at[0]!) < 0.3 && at[2]! < -0.1)),
  ...sheet('z', -0.5, [-1.5, 1.6], [0, 2.3], WALL).filter(({ at }) => !(Math.abs(at[0]!) < 0.3 && at[1]! < 0.5)),
  ...table, ...couch,
]);
const target = (over: Partial<HideTarget> = {}): HideTarget => ({ id: 'a', x: 0, y: -0.29, z: 0, width: 0.6, depth: 0.4, height: 0.5, yaw: 0, walls: [], ...over });
const colours = (data: Float32Array, rgb: number[]) => {
  let n = 0;
  for (let i = 0; i < data.length; i += FLOATS_PER_SPLAT) if (rgb.every((v, c) => Math.abs(data[i + 12 + c]! - v) < 0.01)) n++;
  return n;
};
/** The picture's colour (0..1) and opacity at a plan-space point on it. */
const at = (p: { origin: number[]; u: number[]; v: number[]; span: number; size: number; rgba: Uint8Array }, q: number[]) => {
  const along = (axis: number[]) => Math.floor((axis.reduce((a, v, k) => a + v * (q[k]! - p.origin[k]!), 0) / p.span + 0.5) * p.size);
  const i = (along(p.v) * p.size + along(p.u)) * 4;
  return [...p.rgba.subarray(i, i + 4)].map((v) => v / 255);
};

describe('what stands in for a hidden object', () => {
  it('takes the table out, keeps the couch, and rebuilds floor and wall from around it', async () => {
    const made = (await new HideBuilder(room).build(identity, [target({ width: 1.9, height: 0.8 })]))!;
    expect(colours(made.under, TABLE) + colours(made.over, TABLE)).toBe(0);
    expect(colours(made.over, COUCH)).toBe(couch.length);
    const [fill] = made.fills, floor = fill!.pictures.find((p) => p.v[2] === 1)!, wall = fill!.pictures.find((p) => p.v[1] === -1)!;
    const under = at(floor, [0, 0, -0.3]), behind = at(wall, [0, 0.25, -0.5]);
    FLOOR.forEach((v, c) => expect(under[c]).toBeCloseTo(v, 1));
    WALL.forEach((v, c) => expect(behind[c]).toBeCloseTo(v, 1));
    expect([under[3], behind[3]]).toEqual([1, 1]);
    expect(fill!.masks).toHaveLength(3);
    // Only its own shape and the surfaces right around it change, never the couch.
    for (let i = 0; i < fill!.masks[0]!.length; i += 3) if (fill!.masks[0]![i + 1]! > 0.1 && fill!.masks[0]![i + 2]! > -0.4) expect(fill!.masks[0]![i]).toBeLessThan(0.6);
  }, 20000);
  it('does not redo one when another is hidden, and stops for a newer request', async () => {
    const b = new HideBuilder(room), one = (await b.build(identity, [target()]))!, again = (await b.build(identity, [target({ id: 'renamed' })]))!;
    expect(again.fills[0]).toMatchObject({ id: 'renamed' });
    expect(again.fills[0]!.pictures).toBe(one.fills[0]!.pictures);
    const both = (await b.build(identity, [target(), target({ id: 'b', x: 1.15, y: 0, width: 0.7, depth: 0.8, height: 0.7 })]))!;
    expect(both.fills.map((f) => f.id)).toEqual(['a', 'b']);
    expect(colours(both.over, COUCH) + colours(both.under, COUCH)).toBe(0);
    expect(await b.build(identity, [target({ x: 0.05 })], () => true)).toBeNull();
  }, 30000);
  it('puts the rebuilt floor where the scan has it, not at plan height 0', async () => {
    const down = [...identity];
    down[13] = -0.034;
    const [fill] = (await new HideBuilder(room).build(down, [target()]))!.fills, floor = fill!.pictures.find((p) => p.v[2] === 1)!;
    expect(floor.origin[1]).toBeCloseTo(-0.03, 2);
    FLOOR.forEach((v, c) => expect(at(floor, [0, 0, -0.3])[c]).toBeCloseTo(v, 1));
  }, 20000);
  it('falls back to the box itself where nothing stands alone', async () => {
    const made = (await new HideBuilder(room).build(identity, [target({ x: -1, y: 0.8 })]))!;
    expect(made.fills[0]!.masks[0]!.length).toBeGreaterThan(0);
    expect(at(made.fills[0]!.pictures[0]!, [-1, 0, 0.8])[3]).toBe(1);
  }, 20000);
  it('orders splats back to front for the eye', () => {
    expect([...drawOrder(new Float32Array([0, 0, 1, 0, 0, 5, 0, 0, 3]), 0, 0, 0)]).toEqual([1, 2, 0]);
    expect([...drawOrder(new Float32Array([0, 0, 1, 0, 0, 5, 0, 0, 3]), 0, 0, 6)]).toEqual([0, 2, 1]);
  });
});
