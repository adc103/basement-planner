import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Matrix4, Vector3 } from '@iwsdk/core';
import { WallOrigin } from '../src/lab/wall-origin';
import { LineRoom } from '../src/lab/line-room';

beforeEach(() => { vi.stubGlobal('XRRigidTransform', class {}); });
afterEach(() => { vi.unstubAllGlobals(); });

const pose = (x: number, z: number, yaw: number) => new Matrix4().makeRotationY(yaw).setPosition(x, 0, z);

function setup(anchors = true, unbounded = false) {
  const origin = new WallOrigin(), anchor = { anchorSpace: {}, delete: vi.fn() };
  let reset: (e: { transform: { matrix: number[] } | null }) => void;
  const floor = {
    addEventListener: (_: string, cb: typeof reset) => { reset = cb; },
    removeEventListener: vi.fn(),
  };
  const getPose = vi.fn(), createAnchor = vi.fn(async () => anchor);
  const frame = { getPose, createAnchor: anchors ? createAnchor : undefined } as unknown as XRFrame;
  const space = floor as unknown as XRReferenceSpace;
  const base = unbounded ? {} as XRReferenceSpace : space;
  origin.start(frame, space);
  return {
    anchor, floor, createAnchor, getPose, origin, base,
    reset: (m: Matrix4 | null) => reset({ transform: m && { matrix: m.toArray() } }),
    update(m: Matrix4 | null, restoring = false, emulatedPosition = false) {
      getPose.mockReturnValue(m && { transform: { matrix: m.toArray() }, emulatedPosition });
      return origin.update(frame, base, restoring);
    },
    dispose: () => origin.dispose(),
  };
}

it.each(['unbounded', 'local-floor'])('tracks gradual %s drift with no reset and without accumulating error', async mode => {
  const s = setup(true, mode === 'unbounded');
  await Promise.resolve();
  const initial = pose(1, 0, 0.2);
  s.update(initial);
  expect(s.createAnchor).toHaveBeenCalledWith(expect.any(XRRigidTransform), s.floor);
  expect(s.getPose).toHaveBeenCalledWith(s.anchor.anchorSpace, s.base);
  const wall = new Vector3(2, 2.1, -1);
  for (let i = 1; i <= 120; i++) {
    const drift = pose(i * 0.0005, -i * 0.0002, i * 0.0004);
    s.update(drift.clone().multiply(initial));
    const measured = wall.clone().applyMatrix4(drift);
    expect(measured.applyMatrix4(s.origin.roomFromBase).distanceTo(wall)).toBeLessThan(1e-6);
  }
  expect(s.createAnchor).toHaveBeenCalledOnce();
  expect(s.getPose).toHaveBeenCalledTimes(121);
});

it('recovers after a Quest-sized jump, joins a new wall and preserves Undo', async () => {
  const s = setup(true, true), room = new LineRoom();
  room.add({ a: [2, -1], b: [-2, -1], n: [0, 1], fixed: [true, false] });
  const before = room.walls();
  await Promise.resolve();
  const jump = pose(0, 0.68, 82.4 * Math.PI / 180), initial = pose(1, 0, 0.2);
  s.update(initial);
  s.reset(null);
  expect(s.update(null, true)).toBe(false);
  expect(s.update(jump.clone().multiply(initial), true)).toBe(true);
  const p = new Vector3(2, 0, 1).applyMatrix4(jump).applyMatrix4(s.origin.roomFromBase);
  expect(p.x).toBeCloseTo(2);
  expect(p.z).toBeCloseTo(1);
  room.add({ a: [p.x, p.z], b: [p.x, -1], n: [-1, 0] });
  expect(room.walls()[0].corners[0]).toBe(true);
  room.undo();
  expect(room.walls()).toEqual(before);
  s.dispose();
  expect(s.anchor.delete).toHaveBeenCalledOnce();
  expect(s.floor.removeEventListener).toHaveBeenCalledOnce();
});

it('composes floor resets when anchors are unavailable', () => {
  const s = setup(false);
  const first = pose(1, 0, Math.PI / 2), second = pose(2, 0, -Math.PI / 2);
  s.reset(first);
  expect(s.update(null, true)).toBe(true);
  expect(s.origin.roomFromBase.elements).toEqual(first.elements);
  s.reset(second);
  s.update(null, true);
  expect(s.origin.roomFromBase.elements).toEqual(first.multiply(second).elements);
  s.reset(null);
  expect(s.update(null, true)).toBe(false);
});

it('holds the last tracked pose during loss and resumes from an absolute anchor pose', async () => {
  const s = setup();
  await Promise.resolve();
  s.update(pose(0, 0, 0));
  s.update(pose(1, 0, 0));
  s.update(pose(12, 0, 0), false, true);
  expect(s.origin.tracking).toBe('lost');
  expect(s.origin.roomFromBase.elements[12]).toBeCloseTo(-1);
  s.reset(pose(-2, 0, 0));
  s.update(pose(-3, 0, 0), true);
  expect(s.origin.roomFromBase.elements[12]).toBeCloseTo(3);
  expect(s.origin.tracking).toBe('tracked');
});

it('deletes an anchor that resolves after the session ends', async () => {
  const s = setup();
  s.dispose();
  await Promise.resolve();
  expect(s.anchor.delete).toHaveBeenCalledOnce();
});
