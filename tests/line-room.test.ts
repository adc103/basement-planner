import { describe, expect, it } from 'vitest';
import { endAt, refineEnds, setEnd, LineRoom, type LockedLine, type RoomWall } from '../src/lab/line-room';

const len = (w: RoomWall) => Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]);
/** A 4 by 3 room, each line stopping short of its corners by `s`. */
const box = (s: number): Record<'back' | 'right' | 'front' | 'left', LockedLine> => ({
  back: { a: [2 - s, -1.5], b: [-2 + s, -1.5], n: [0, 1] },
  right: { a: [2, 1.5 - s], b: [2, -1.5 + s], n: [-1, 0] },
  front: { a: [-2 + s, 1.5], b: [2 - s, 1.5], n: [0, -1] },
  left: { a: [-2, -1.5 + s], b: [-2, 1.5 - s], n: [1, 0] },
});

describe('a room from locked lines', () => {
  it('closes the corners, whatever order the walls came in', () => {
    const l = box(0.4), r = new LineRoom();
    for (const k of [l.back, l.front, l.left, l.right]) r.add(k);
    const w = r.walls();
    expect(w.map((x) => +len(x).toFixed(6))).toEqual([4, 4, 3, 3]);
    expect(w.every((x) => x.corners[0] && x.corners[1])).toBe(true);
  });

  it('trims a line that ran a little past its corner', () => {
    const l = box(-0.1), r = new LineRoom();
    for (const k of Object.values(l)) r.add(k);
    expect(r.walls().map((x) => +len(x).toFixed(6))).toEqual([4, 3, 4, 3]);
  });

  it('leaves an end alone when no other wall is near it', () => {
    const l = box(0.2), r = new LineRoom();
    r.add(l.back); r.add(l.right);
    const [back] = r.walls();
    expect(back!.corners).toEqual([true, false]);
    expect(len(back!)).toBeCloseTo(3.8, 6);
  });

  it('makes nearly square walls square, and keeps a slanted one', () => {
    const l = box(0.2), r = new LineRoom(), turn = (k: LockedLine, deg: number): LockedLine => {
      const t = (deg * Math.PI) / 180, mx = (k.a[0] + k.b[0]) / 2, mz = (k.a[1] + k.b[1]) / 2;
      const spin = (x: number, z: number): [number, number] => [x * Math.cos(t) - z * Math.sin(t), x * Math.sin(t) + z * Math.cos(t)];
      const at = (p: [number, number]): [number, number] => { const [x, z] = spin(p[0] - mx, p[1] - mz); return [mx + x, mz + z]; };
      return { a: at(k.a), b: at(k.b), n: spin(...k.n) };
    };
    r.add(l.back); r.add(turn(l.right, 2)); r.add(turn(l.left, 30));
    const [a, b, c] = r.walls();
    expect(Math.abs(a!.n[0] * b!.n[0] + a!.n[1] * b!.n[1])).toBeLessThan(1e-9);
    expect(Math.atan2(c!.n[1], c!.n[0])).toBeCloseTo(Math.PI / 6, 6);
  });

  it('replaces a wall locked again, and undo takes it away', () => {
    const l = box(0.2), r = new LineRoom();
    r.add(l.back);
    r.add({ a: [1.5, -1.42], b: [-1.9, -1.42], n: [0, 1] });
    expect(r.count).toBe(1);
    expect(r.walls()[0]!.a[1]).toBeCloseTo(-1.42, 6);
    r.undo();
    expect(r.count).toBe(0);
    r.undo();
    expect(r.count).toBe(0);
  });
});

it('previews exactly the joined result, including a rescan, without changing undo history', () => {
  const r = new LineRoom(), l = box(0.25);
  r.add(l.back); r.add(l.right);
  const before = r.walls(), candidate = box(0.1).back, preview = r.preview(candidate);
  expect(preview.a[0]).toBeCloseTo(2, 6);
  expect(preview.a[1]).toBeCloseTo(-1.5, 6);
  expect(r.walls()).toEqual(before);
  r.add(candidate);
  expect(r.count).toBe(2);
  expect(r.walls()[1]).toEqual(preview);
  r.undo();
  expect(r.count).toBe(1);
});

it('does not collapse a short return onto its single shared corner', () => {
  const r = new LineRoom();
  r.add(box(0).back);
  const w = r.preview({ a: [2, -0.7], b: [2, -1.4], n: [-1, 0] });
  expect(w.corners).toEqual([false, true]);
  expect(len(w)).toBeCloseTo(0.8);
});

it('sets either end on the selected face and preserves it when a nearby wall is added', () => {
  const r = new LineRoom(), l = box(0);
  expect(endAt(l.back, 0, -1.2)).toBeNull();
  expect(endAt(l.back, 1.7, -1.2)).toBe(0);
  expect(endAt(l.back, -2.4, -1.2)).toBe(1);
  const manual = setEnd(setEnd(l.back, 0, 1.7, -1.2), 1, -2.4, -1.2);
  r.add(manual); r.add(l.right);
  expect(r.walls()[0].a).toEqual([1.7, -1.5]);
  expect(r.walls()[0].b).toEqual([-2.4, -1.5]);
  expect(r.walls()[1].corners).toEqual([false, false]);
});

it('keeps all four shared corners when one end is set at the intersection', () => {
  const l = box(0.25), r = new LineRoom();
  r.add(setEnd(l.back, 0, 2, -1.5));
  r.add(l.left); r.add(l.front); r.add(l.right);
  const walls = r.walls();
  for (const [i, w] of walls.entries()) {
    expect(w.corners).toEqual([true, true]);
    expect(w.b).toEqual(walls[(i + 1) % 4].a);
  }
});

it('leaves only the intentional gap open on both sides of a join', () => {
  const l = box(0.2), r = new LineRoom();
  r.add(l.left); r.add(l.right); r.add(l.front);
  const wall = setEnd(l.back, 0, 1.75, -1.5);
  const preview = r.preview(wall);
  r.add(wall);
  const [left, right, front, back] = r.walls();
  expect(preview).toEqual(back);
  expect(back.corners).toEqual([false, true]);
  expect(right.corners).toEqual([true, false]);
  expect(left.corners).toEqual([true, true]);
  expect(front.corners).toEqual([true, true]);
});

it('keeps the pin while the free end extends, then retains both explicit edits', () => {
  for (const i of [0, 1] as const) {
    const pinned = setEnd(box(0.8).back, i, i ? -1.4 : 1.4, -1.5);
    const extended = refineEnds(box(0).back, pinned);
    expect(extended.a[0]).toBe(i ? 2 : 1.4);
    expect(extended.b[0]).toBe(i ? -1.4 : -2);
    const both = setEnd(extended, i ? 0 : 1, i ? 1.8 : -1.8, -1.5);
    expect(refineEnds(box(0.5).back, both)).toEqual(both);
  }
});

const selected = {a:[1,-1.5],b:[-1,-1.5],n:[0,1],surveyed:true} satisfies LockedLine;
const knownRight = {...box(0).right,surveyed:true,next:[null,[0,-1.5]]} satisfies LockedLine;
const knownLeft = {...box(0).left,surveyed:true,next:[[0,-1.5],null]} satisfies LockedLine;

it('uses measured returns to intersect a partially visible new wall at either or both ends', () => {
  const r = new LineRoom();
  r.add(knownRight);
  const first = r.preview(r.complete(selected));
  expect(first.a).toEqual([2,-1.5]);
  expect(first.b).toEqual(selected.b);
  expect(first.corners).toEqual([true,false]);
  r.add(knownLeft);
  const before = r.walls(), next = r.preview(r.complete(selected));
  expect(next.corners).toEqual([true,true]);
  expect(len(next)).toBe(4);
  expect(r.walls()).toEqual(before);
  r.add(r.complete(selected));
  expect(r.walls().at(-1)).toEqual(next);
  r.undo();
  expect(r.walls()).toEqual(before);
});

it('does not bridge a gap or a return offset from the selected face', () => {
  for (const far of [[1.3,-1.5],[0,-1.4],null] as ([number,number] | null)[]) {
    const r = new LineRoom();
    r.add({...knownRight,next:[null,far]});
    const next = r.preview(r.complete(selected));
    expect(next.a).toEqual(selected.a);
    expect(next.corners).toEqual([false,false]);
  }
});

it('does not extend a deliberately set or independently measured end', () => {
  const r = new LineRoom();
  r.add(knownRight);
  for (const candidate of [setEnd(selected,0,1,-1.5), {...selected,next:[[1,-1],null] as LockedLine['next']}]) {
    expect(r.preview(r.complete(candidate)).a).toEqual(selected.a);
    expect(r.preview(r.complete(candidate)).corners[0]).toBe(false);
  }
});
