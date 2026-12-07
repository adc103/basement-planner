import { describe, expect, it } from 'vitest';
import { pruneCutData, pruneEyes } from '../src/core/cutPrune';
import { FLOATS_PER_SPLAT } from '../src/core/cutSplatData';
import type { VisRegion, VisWindow } from '../src/core/splatVisibility';

// A wall along x at z = 0 with a 1 x 1 m hole (x -0.5..0.5, y 1..2); eyes at z > 0, splats beyond it.
const win: VisWindow = { ox: 0, oz: 0, dx: 1, dz: 0, b0: -0.05, b1: 0.05, outline: [{ u: -0.5, v: 1 }, { u: 0.5, v: 1 }, { u: 0.5, v: 2 }, { u: -0.5, v: 2 }], eyeSide: 1 };
const region: VisRegion = { minX: -3, maxX: 3, minY: 0, maxY: 2.4, minZ: 0, maxZ: 5 };
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

type Splat = { x: number; y: number; z: number; s: [number, number, number]; tag: string };
function pack(splats: Splat[]): { data: Float32Array; tags: string[] } {
  // Back to front by distance from the hole, as cutSplatData stores them.
  const d = (p: Splat) => Math.hypot(p.x, p.y - 1.5, p.z);
  const sorted = splats.slice().sort((a, b) => d(b) - d(a));
  const data = new Float32Array(sorted.length * FLOATS_PER_SPLAT);
  sorted.forEach((p, i) => {
    data.set([p.x, p.y, p.z, 1, 0, 0, 0, 1, ...p.s, 0, 0.5, 0.5, 0.5, 0], i * FLOATS_PER_SPLAT);
  });
  return { data, tags: sorted.map((p) => p.tag) };
}

describe('pruning never-visible splats from a cut-out set', () => {
  const splats: Splat[] = [];
  // An opaque curtain 1 m beyond the wall, wide and tall enough to fill every view through the hole.
  // Two layers, offset by half a step: one layer of soft splats still lets a little through between them.
  for (const [o, z] of [[0, -1], [0.04, -1.03]] as const) for (let x = -3 + o; x <= 3.001; x += 0.08) for (let y = -1.5 + o; y <= 5.5; y += 0.08) splats.push({ x, y, z, s: [0.06, 0.06, 0.004], tag: 'curtain' });
  // Behind it: hidden from everywhere.
  for (let x = -1; x <= 1; x += 0.2) for (let y = 1; y <= 2; y += 0.2) splats.push({ x, y, z: -3, s: [0.05, 0.05, 0.05], tag: 'behind' });
  // In front of it, in plain view through the hole.
  splats.push({ x: 0, y: 1.5, z: -0.5, s: [0.05, 0.05, 0.05], tag: 'front' });
  const { data, tags } = pack(splats);
  const { data: out, eyes } = pruneCutData(data, identity, [win], region);
  const kept = new Set<string>();
  const keptTags: string[] = [];
  const key = (a: Float32Array, i: number) => `${a[i * FLOATS_PER_SPLAT]},${a[i * FLOATS_PER_SPLAT + 1]},${a[i * FLOATS_PER_SPLAT + 2]}`;
  const tagOf = new Map(tags.map((t, i) => [key(data, i), t]));
  for (let i = 0; i < out.length / FLOATS_PER_SPLAT; i++) {
    const t = tagOf.get(key(out, i))!;
    kept.add(t);
    keptTags.push(t);
  }
  it('samples eyes around the hole on the eye side, inside the room', () => {
    const e = pruneEyes(win, region);
    expect(e.length).toBeGreaterThan(20);
    expect(e.every(([x, y, z]) => z > 0.05 && x >= -3 && x <= 3 && y >= 0.7 && y <= 2.1)).toBe(true);
    // Every eye but the odd one too close and steep to see the whole hole draws.
    expect(eyes).toBeLessThanOrEqual(e.length);
    expect(eyes).toBeGreaterThan(e.length * 0.85);
  });
  it('drops what the curtain hides and keeps what shows', () => {
    expect(keptTags.filter((t) => t === 'behind')).toHaveLength(0);
    expect(kept.has('front')).toBe(true);
    expect(keptTags.filter((t) => t === 'curtain').length).toBeGreaterThan(100);
  });
  it('keeps the set order (back to front)', () => {
    const pos = new Map(tags.map((t, i) => [key(data, i), i]));
    const idx = Array.from({ length: out.length / FLOATS_PER_SPLAT }, (_, i) => pos.get(key(out, i))!);
    expect(idx.every((v, i) => i === 0 || v > idx[i - 1]!)).toBe(true);
  });
});

describe('pruning with nowhere to look from', () => {
  it('keeps the whole set when no eye can look through the hole', () => {
    // The eye side's room lies wholly behind the wall's plane: no eye position in front of it.
    const behindRoom: VisRegion = { minX: -3, maxX: 3, minY: 0, maxY: 2.4, minZ: -5, maxZ: -0.1 };
    const data = new Float32Array(3 * FLOATS_PER_SPLAT);
    for (let i = 0; i < 3; i++) data.set([i * 0.1, 1.5, -1 - i, 1, 0, 0, 0, 1, 0.05, 0.05, 0.05, 0, 0.5, 0.5, 0.5, 0], i * FLOATS_PER_SPLAT);
    const r = pruneCutData(data, identity, [{ ...win, eyeRegion: behindRoom }], region);
    expect(r.eyes).toBe(0);
    expect(r.data.length).toBe(data.length);
  });
});

describe('saved pruning', () => {
  it('the cache key changes with the capture, placement or cut, not with sub-millimetre noise', async () => {
    const { pruneKey } = await import('../src/capture/prune-cache');
    const k = pruneKey('cap|3', identity, [win], region);
    expect(pruneKey('cap|3', identity, [{ ...win, ox: win.ox + 0.0001 }], region)).toBe(k);
    expect(pruneKey('cap|3', identity, [{ ...win, ox: win.ox + 0.002 }], region)).not.toBe(k);
    expect(pruneKey('cap|3', identity, [{ ...win, eyeSide: -1 }], region)).not.toBe(k);
    expect(pruneKey('other|3', identity, [win], region)).not.toBe(k);
    const moved = identity.slice();
    moved[12] = 0.5;
    expect(pruneKey('cap|3', moved, [win], region)).not.toBe(k);
  });
  it('a saved mask applied to the same set gives the same pruned set', async () => {
    const { pruneMask, applyPruneMask } = await import('../src/core/cutPrune');
    const splats: Splat[] = [];
    for (let x = -1; x <= 1; x += 0.1) for (let y = 0.5; y <= 2.5; y += 0.1) splats.push({ x, y, z: -1, s: [0.08, 0.08, 0.004], tag: 'a' });
    for (let x = -0.5; x <= 0.5; x += 0.25) splats.push({ x, y: 1.5, z: -2.5, s: [0.04, 0.04, 0.04], tag: 'b' });
    const { data } = pack(splats);
    const { keep } = pruneMask(data, identity, [win], region);
    expect(keep).not.toBeNull();
    const again = applyPruneMask(data, keep!);
    expect(Array.from(again)).toEqual(Array.from(pruneCutData(data, identity, [win], region).data));
  });
});

describe("pruning's hole test is the live clip's", () => {
  it('both faces of a thick wall, as reveal-clip tests them', async () => {
    const { holeShows } = await import('../src/core/cutPrune');
    // A 0.6 m thick wall (across = z from -0.3 to 0.3), hole x -0.5..0.5, y 1..2; eyes at z > 0.3.
    const h = { o: [0, 0, 0] as [number, number, number], d: [1, 0, 0] as [number, number, number], up: [0, 1, 0] as [number, number, number], n: [0, 0, 1] as [number, number, number], b0: -0.3, b1: 0.3, a0: -0.3, a1: 0.3, outline: win.outline, center: [0, 1.5, 0] as [number, number, number] };
    const eye: [number, number, number] = [0, 1.5, 1.5];
    expect(holeShows(h, eye, [0, 1.5, -2])).toBe(true); // straight through
    // Steep: through the near face's outline (x 0.4 at z 0.3) but past the far face's (x 0.6 at z -0.3).
    expect(holeShows(h, [0, 1.5, 1.5], [1.6 / 1.5, 1.5, -1.6])).toBe(false);
    // The same line through a thin wall at the near face alone shows: why both faces matter.
    expect(holeShows({ ...h, b0: 0.29, b1: 0.31, a0: 0.29, a1: 0.31 }, [0, 1.5, 1.5], [1.6 / 1.5, 1.5, -1.6])).toBe(true);
    expect(holeShows(h, eye, [0, 1.5, 0])).toBe(false); // inside the slab
    expect(holeShows(h, eye, [0, 1.5, 0.8])).toBe(false); // on the eye's side
    // Standing inside the slab (walking through): only the far face counts.
    expect(holeShows(h, [0.45, 1.5, 0], [2, 1.5, -1])).toBe(false);
    expect(holeShows(h, [0.45, 1.5, 0], [0.45, 1.5, -1])).toBe(true);
  });
  it('the line goes through the wall faces; the wider slab (a frame on the far face) only drops what is in it', async () => {
    const { holeShows } = await import('../src/core/cutPrune');
    const h = { o: [0, 0, 0] as [number, number, number], d: [1, 0, 0] as [number, number, number], up: [0, 1, 0] as [number, number, number], n: [0, 0, 1] as [number, number, number], b0: -0.2, b1: 0.06, a0: -0.06, a1: 0.06, outline: win.outline, center: [0, 1.5, 0] as [number, number, number] };
    // Steep through a thin wall: through both faces' outlines, though it would miss the slab's far side.
    expect(holeShows(h, [-0.03, 1.5, 1.5], [1.003, 1.5, -1.6])).toBe(true);
    expect(holeShows({ ...h, a0: -0.2 }, [-0.03, 1.5, 1.5], [1.003, 1.5, -1.6])).toBe(false);
    // The frame itself (inside the slab, in front of the far face) is dropped.
    expect(holeShows(h, [0, 1.5, 1.5], [0, 1.5, -0.12])).toBe(false);
  });
});
