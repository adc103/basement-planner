import { describe, expect, it } from 'vitest';
import { eyeSideOf, visibleSplats, type VisRegion, type VisWindow } from '../src/core/splatVisibility';

// A wall along x through the origin (n = +z), 20 cm thick, a 1 m square hole from u 0..1, v 1..2.
const hole: VisWindow = { ox: 0, oz: 0, dx: 1, dz: 0, b0: -0.1, b1: 0.1, outline: [{ u: 0, v: 1 }, { u: 1, v: 1 }, { u: 1, v: 2 }, { u: 0, v: 2 }] };
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const roomInFront: VisRegion = { minX: -3, maxX: 3, minY: 0.7, maxY: 2.1, minZ: 0.2, maxZ: 5 };
const bothSides: VisRegion = { ...roomInFront, minZ: -5 };

const pts = (...p: [number, number, number][]) => new Float32Array(p.flat());

describe('splats seen through a cut', () => {
  it('keeps what is straight through and down through the hole, drops what is off to the side, above, or in the wall', () => {
    const c = pts(
      [0.5, 1.5, -2], // 0 straight through
      [10, 1.5, -1], // 1 far off to the side
      [0.5, 0, -6], // 2 on the floor, far back: seen looking down through the hole
      [0.5, 1.5, 0], // 3 inside the wall
      [0.5, 5, -0.5], // 4 well above, close behind the wall
      [0.5, 1.5, 2], // 5 in your own room
    );
    expect([...visibleSplats(c, identity, [hole], roomInFront)]).toEqual([0, 2]);
  });

  it('from the far side too, when you can stand there: your own room shows through', () => {
    const c = pts([0.5, 1.5, 2], [0.5, 1.5, -2]);
    expect([...visibleSplats(c, identity, [hole], bothSides)]).toEqual([0, 1]);
  });

  it('applies the splat frame to plan transform', () => {
    // Splat frame shifted 4 m along +z: a local point at z -6 is at plan z -2, straight behind the hole.
    const shifted = [...identity];
    shifted[14] = 4;
    expect([...visibleSplats(pts([0.5, 1.5, -6]), shifted, [hole], roomInFront)]).toEqual([0]);
  });

  it('never drops a splat some eye position actually sees through the hole (random rays)', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const inHole = (u: number, v: number) => u >= 0 && u <= 1 && v >= 1 && v <= 2;
    const splats: [number, number, number][] = [];
    // A scan of both rooms: half behind the cut wall, half in the room you stand in.
    for (let i = 0; i < 4000; i++) splats.push([rnd() * 40 - 20, rnd() * 3, i % 2 ? -0.15 - rnd() * 8 : 0.15 + rnd() * 8]);
    const kept = new Set(visibleSplats(pts(...splats), identity, [hole], roomInFront));
    let seen = 0;
    for (let i = 0; i < splats.length; i++) {
      const [px, py, pz] = splats[i]!;
      if (pz > -0.1) continue; // in your own room: nothing to see through the hole from here
      for (let k = 0; k < 60; k++) {
        const ex = -3 + rnd() * 6, ey = 0.7 + rnd() * 1.4, ez = 0.2 + rnd() * 4.8;
        // Crossing both faces inside the hole = visible.
        const at = (zf: number) => {
          const t = (zf - pz) / (ez - pz);
          return [px + t * (ex - px), py + t * (ey - py)] as const;
        };
        const [u0, v0] = at(-0.1);
        const [u1, v1] = at(0.1);
        if (inHole(u0, v0) && inHole(u1, v1)) {
          seen++;
          expect(kept.has(i)).toBe(true);
          break;
        }
      }
    }
    expect(seen).toBeGreaterThan(50);
    // And it is a real cut: your own room is dropped (from right beside a wall the hole sees a wide arc, so most of the far room stays).
    expect(kept.size).toBeLessThan(splats.length * 0.5);
  });

  it('a doorway you can walk into keeps what you see standing in it, wide to both sides', () => {
    const door: VisWindow = { ...hole, outline: [{ u: 0, v: 0 }, { u: 1, v: 0 }, { u: 1, v: 2.1 }, { u: 0, v: 2.1 }] };
    // Far off to the side, behind the wall: only visible standing in the doorway.
    const c = pts([8, 1.5, -1]);
    expect([...visibleSplats(c, identity, [hole], roomInFront)]).toEqual([]);
    expect([...visibleSplats(c, identity, [door], roomInFront)]).toEqual([0]);
  });

  it('one side at a time: eyes in front keep only what is behind, and the reverse', () => {
    const c = pts([0.5, 1.5, 2], [0.5, 1.5, -2]);
    expect([...visibleSplats(c, identity, [{ ...hole, eyeSide: 1 }], bothSides)]).toEqual([1]);
    expect([...visibleSplats(c, identity, [{ ...hole, eyeSide: -1 }], bothSides)]).toEqual([0]);
    expect(eyeSideOf(hole, 0.5, 3)).toBe(1);
    expect(eyeSideOf(hole, 0.5, -3)).toBe(-1);
  });

  it('leaves out splats too faint to ever be drawn', () => {
    const c = pts([0.5, 1.5, -2], [0.5, 1.4, -2]);
    expect([...visibleSplats(c, identity, [hole], roomInFront, new Float32Array([0.03, 0.5]))]).toEqual([1]);
  });

  it('a cut can have its own eye region (the room on its side)', () => {
    // Off to the side: seen from the wide room, not from a narrow room straight in front of the hole.
    const c = pts([5, 1.5, -2]);
    expect([...visibleSplats(c, identity, [hole], { ...roomInFront, maxX: 8 })]).toEqual([0]);
    const narrow: VisRegion = { minX: 0, maxX: 1, minY: 0.7, maxY: 2.1, minZ: 2, maxZ: 5 };
    expect([...visibleSplats(c, identity, [{ ...hole, eyeRegion: narrow }], { ...roomInFront, maxX: 8 })]).toEqual([]);
  });
});
