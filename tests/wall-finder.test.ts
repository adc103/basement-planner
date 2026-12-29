import { describe, expect, it } from 'vitest';
import { decode, floorFit, type RawDepth } from '../src/lab/depth-decode';
import { WallFinder, type DepthView } from '../src/lab/wall-finder';

type Box = [x0: number, x1: number, y0: number, y1: number, z0: number, z1: number];
const N = 100, F = 1 / Math.tan((95 * Math.PI) / 360);
const projection = [F, 0, 0, 0, 0, F, 0, 0, 0, 0, -1, -1, 0, 0, -0.1, 0];

/** Depth inside a room (a box seen from within) with things standing in it, and a doorway in its far wall onto a space beyond. */
function view(room: Box, things: Box[], door: [number, number] | null, x: number, z: number, yaw: number, pitch: number, wave = 0): DepthView {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch), eye = [x, 1.6, z];
  const pose = [cy, 0, -sy, 0, sy * sp, cp, cy * sp, 0, sy * cp, -sp, cy * cp, 0, x, 1.6, z, 1];
  const depth = new Float32Array(N * N);
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
    const a = (((c + 0.5) / N) * 2 - 1) / F, b = (1 - ((r + 0.5) / N) * 2) / F;
    const d = [0, 1, 2].map((k) => pose[k]! * a + pose[4 + k]! * b - pose[8 + k]!);
    const inside = (bx: Box) => Math.min(...[0, 1, 2].map((k) => (d[k]! > 0 ? (bx[k * 2 + 1]! - eye[k]!) / d[k]! : d[k]! < 0 ? (bx[k * 2]! - eye[k]!) / d[k]! : Infinity)));
    let t = inside(room);
    const hx = eye[0]! + d[0]! * t, hy = 1.6 + d[1]! * t, hz = eye[2]! + d[2]! * t;
    if (door && Math.abs(hz - room[4]) < 1e-6 && hx > door[0] && hx < door[1] && hy < 2.05) t = inside([room[0], room[1], 0, room[3], room[4] - 2.5, room[5]]);
    for (const bx of things) {
      let near = 0, far = Infinity;
      for (let k = 0; k < 3; k++) { const p = (bx[k * 2]! - eye[k]!) / d[k]!, q = (bx[k * 2 + 1]! - eye[k]!) / d[k]!; near = Math.max(near, Math.min(p, q)); far = Math.min(far, Math.max(p, q)); }
      if (near < far && near > 0.1) t = Math.min(t, near);
    }
    depth[r * N + c] = t * (1 + wave * Math.sin(c / 11 + yaw * 7) * Math.cos(r / 13));
  }
  return { width: N, height: N, depth, projection, pose };
}
const room: Box = [-2.5, 2.5, 0, 2.6, -2, 2];
const long = (w: { a: number[]; b: number[] }) => Math.hypot(w.a[0]! - w.b[0]!, w.a[1]! - w.b[1]!);
function look(bx: Box, things: Box[], door: [number, number] | null, yaws: number[], wave = 0.008) {
  const f = new WallFinder();
  yaws.forEach((y, i) => { for (const e of [0, 0.04]) f.add(view(bx, things, door, 0.1 + e, 0.2, y + e, [0.2, -0.1][i % 2]!, wave)); });
  return f.find();
}
const round = Array.from({ length: 16 }, (_, i) => (i / 16) * 2 * Math.PI);

describe('finding walls by looking around', () => {
  it('finds the four walls, their corners and the ceiling', () => {
    const r = look(room, [], null, round);
    expect(r.walls).toHaveLength(4);
    expect(r.walls.every((w) => w.ends.every((e) => e === 'corner'))).toBe(true);
    expect(r.walls.map(long).sort().map((l) => Math.round(l * 10) / 10)).toEqual([4, 4, 5, 5]);
    expect(Math.abs(r.ceiling! - 2.6)).toBeLessThan(0.06);
  });
  it('is not taken in by a sofa or a waist-high cabinet, and works out a corner behind a tall one', () => {
    const r = look(room, [[-1, 1, 0, 0.9, -1.9, -1.1], [-2.5, -1.9, 0, 1.2, -1, 1], [1.7, 2.5, 0, 2, -2, -1.4]], null, round);
    const back = r.walls.filter((w) => w.n[1] > 0.9), right = r.walls.filter((w) => w.n[0] < -0.9);
    expect([back.length, right.length]).toEqual([1, 1]);
    expect(long(back[0]!)).toBeCloseTo(5, 0);
    expect(back[0]!.ends).toEqual(['corner', 'corner']);
  });
  it('finds the doorway it can see through', () => {
    // Off the 10 cm grid, and tall cupboards in both corners, so the wall's ends move to the corners after it is read.
    const r = look(room, [[-2.5, -2.1, 0, 2.2, -2, -1.6], [2.1, 2.5, 0, 2.2, -2, -1.6]], [0.43, 1.37], round);
    const back = r.walls.find((w) => w.n[1] > 0.9 && Math.abs(w.a[1] + 2) < 0.15)!;
    expect(back.openings).toHaveLength(1);
    expect(back.openings[0]!.to - back.openings[0]!.from).toBeCloseTo(1, 0);
    // A doorway reaches the floor: the lowest rows are rarely looked through, so they are not taken for a sill.
    expect(back.openings[0]!.bottom).toBeLessThan(0.1);
    // In its place, to a few centimetres, after the wall's ends have moved to the corners.
    const L = long(back), o = back.openings[0]!;
    const xAt = (t: number) => back.a[0]! + ((back.b[0]! - back.a[0]!) * t) / L;
    expect(Math.abs(Math.min(xAt(o.from), xAt(o.to)) - 0.43)).toBeLessThan(0.05);
    expect(Math.abs(Math.max(xAt(o.from), xAt(o.to)) - 1.37)).toBeLessThan(0.05);
    expect(Math.abs(o.top - 2.05)).toBeLessThan(0.08);
  });
  it('puts a wall where someone pointed, behind the curtains in front of it', () => {
    // Curtains 10 cm out from the right wall, up to just under the ceiling: read alone, the wall lands on them.
    const f = new WallFinder();
    round.forEach((y, i) => { for (const e of [0, 0.04]) f.add(view(room, [[2.3, 2.4, 0, 2.4, -1.7, 1.7]], null, 0.1 + e, 0.2, y + e, [0.2, -0.1][i % 2]!, 0.008)); });
    const rightOf = () => f.find().walls.find((w) => w.n[0] < -0.9)!;
    expect(Math.abs((rightOf().a[0]! + rightOf().b[0]!) / 2 - 2.5)).toBeGreaterThan(0.05);
    f.pin({ x: 2.5, z: 0.3, nx: -1, nz: 0 });
    const right = rightOf();
    expect(right.pinned).toBe(true);
    expect(Math.abs((right.a[0]! + right.b[0]!) / 2 - 2.5)).toBeLessThan(0.01);
    expect(long(right)).toBeCloseTo(4, 0);
    expect(f.find().walls).toHaveLength(4);
  });
  it('does not take a door standing open in the room for a wall', () => {
    const leaf: Box = [0.6, 1.4, 0, 2.0, -0.82, -0.78];
    const r = look(room, [leaf], null, round);
    expect(r.walls).toHaveLength(4);
    // Every wall found runs along the room's edge, none across the middle.
    const onEdge = (p: number[]) => Math.max(Math.abs(p[0]! / 2.5), Math.abs(p[1]! / 2)) > 0.9;
    expect(r.walls.every((w) => onEdge(w.a) && onEdge(w.b))).toBe(true);
  });
  it('shows only what was seen of a long wall, and grows as you look along it', () => {
    const hall: Box = [-6, 6, 0, 2.6, -2, 2];
    const some = look(hall, [], null, [0]).walls;
    expect(some).toHaveLength(1);
    expect(some[0]!.ends).toEqual(['unseen', 'unseen']);
    expect(long(some[0]!)).toBeLessThan(6);
    const more = look(hall, [], null, [0, 0.4, 0.8]).walls.find((w) => w.n[1] > 0.9)!;
    expect(long(more)).toBeGreaterThan(long(some[0]!) + 1);
  });
});

describe('reading a headset depth picture', () => {
  it('undoes a depth buffer, and tells which way up it is from the floor', () => {
    const v = view(room, [], null, 0, 0, 0.3, -0.3), rgba = new Uint8Array(N * N * 4), near = 0.1, far = 2000;
    v.depth.forEach((d, i) => {
      const raw = Math.round(((1 / near - 1 / d) / (1 / near - 1 / far)) * 65535), k = ((N - 1 - Math.floor(i / N)) * N + (i % N)) * 4;
      rgba[k + 2] = raw & 255; rgba[k + 3] = raw >> 8;
    });
    const f: RawDepth = { width: N, height: N, rgba, projection, pose: Array.from(v.pose), buffer: true, near, far };
    expect(floorFit(decode(f, true))).toBeGreaterThan(floorFit(decode(f, false)) + 0.1);
    expect(Math.abs(decode(f, true).depth[5050]! - v.depth[5050]!)).toBeLessThan(0.02);
  });
});
