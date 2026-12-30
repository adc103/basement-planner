import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WallOrigin } from '../src/lab/wall-origin';
import { LineRoom } from '../src/lab/line-room';

class Transform {
  matrix = new Float32Array(16);
  constructor(readonly position = { x: 0, z: 0 }, readonly orientation = { y: 0, w: 1 }) {
    const { y, w } = orientation;
    this.matrix[8] = 2 * y * w;
    this.matrix[10] = 1 - 2 * y * y;
  }
}
beforeEach(() => { vi.stubGlobal('XRRigidTransform', Transform); });
afterEach(() => { vi.unstubAllGlobals(); });

const pose = (x: number, z: number, yaw: number) =>
  new Transform({ x, z }, { y: Math.sin(yaw / 2), w: Math.cos(yaw / 2) });

function setup(anchors = true) {
  const origin = new WallOrigin(), anchor = { anchorSpace: {}, delete: vi.fn() };
  let reset: (e: { transform: Transform | null }) => void;
  const offset = vi.fn((t: Transform) => ({ t }));
  const floor = {
    addEventListener: (_: string, cb: typeof reset) => { reset = cb; },
    removeEventListener: vi.fn(),
    getOffsetReferenceSpace: offset,
  };
  const getPose = vi.fn(), createAnchor = vi.fn(async () => anchor);
  const frame = { getPose, createAnchor: anchors ? createAnchor : undefined } as unknown as XRFrame;
  const space = floor as unknown as XRReferenceSpace;
  origin.start(frame, space);
  return {
    anchor, floor, createAnchor, getPose,
    reset: (transform: Transform | null) => reset({ transform }),
    calibrate: () => origin.calibrate(frame),
    restore: () => origin.restore(frame, space),
    result: () => offset.mock.calls.at(-1)![0],
    dispose: () => origin.dispose(),
  };
}

it('recovers a translated and rotated floor after the Quest-sized jump, without changing the room', async () => {
  const s = setup(), room = new LineRoom();
  room.add({ a: [2, -1], b: [-2, -1], n: [0, 1], fixed: [true, false] });
  const before = room.walls();
  await Promise.resolve();
  expect(s.createAnchor).toHaveBeenCalledWith(expect.any(Transform), s.floor);
  const yaw = 82.4 * Math.PI / 180, c = Math.cos(yaw), sin = Math.sin(yaw);
  // Even an anchor whose first reported pose is not identity must work.
  s.getPose.mockReturnValue({ transform: pose(1, 0, 0.2) });
  s.calibrate();
  s.reset(null);
  s.getPose.mockReturnValue(null);
  expect(s.restore()).toBeNull();
  s.getPose.mockReturnValue({ transform: pose(c, 0.68 - sin, yaw + 0.2) });
  expect(s.restore()).toBeTruthy();
  const t = s.result();
  expect(t.position.x).toBeCloseTo(0);
  expect(t.position.z).toBeCloseTo(0.68);
  expect(t.matrix[8]).toBeCloseTo(sin);
  expect(t.matrix[10]).toBeCloseTo(c);
  // A physical point on the next wall expressed in the new floor space.
  const x = 2 * c + sin - t.position.x, z = 0.68 - 2 * sin + c - t.position.z;
  const u = x * t.matrix[10] - z * t.matrix[8], v = x * t.matrix[8] + z * t.matrix[10];
  expect(u).toBeCloseTo(2);
  expect(v).toBeCloseTo(1);
  room.add({ a: [u, v], b: [u, -1], n: [-1, 0] });
  expect(room.walls()[0].corners[0]).toBe(true);
  room.undo();
  expect(room.walls()).toEqual(before);
  s.dispose();
  expect(s.anchor.delete).toHaveBeenCalledOnce();
  expect(s.floor.removeEventListener).toHaveBeenCalledOnce();
});

it('inverts and composes consecutive floor resets without anchors', () => {
  const s = setup(false);
  s.reset(pose(1, 0, Math.PI / 2));
  s.restore();
  expect(s.result().position.z).toBeCloseTo(-1);
  expect(s.result().matrix[8]).toBeCloseTo(-1);
  s.reset(pose(2, 0, -Math.PI / 2));
  s.restore();
  expect(s.result().position.x).toBeCloseTo(-1);
  expect(s.result().position.z).toBeCloseTo(2);
  expect(s.result().matrix[10]).toBeCloseTo(1);
  s.reset(null);
  expect(s.restore()).toBeNull();
});

it('does not apply an emulated anchor position or accumulate prior corrections twice', async () => {
  const s = setup();
  await Promise.resolve();
  s.getPose.mockReturnValue({ transform: pose(0, 0, 0) });
  s.calibrate();
  s.reset(pose(-1, 0, 0));
  s.getPose.mockReturnValue({ transform: pose(12, 0, 0), emulatedPosition: true });
  s.restore();
  expect(s.result().position.x).toBeCloseTo(1);
  s.reset(null);
  s.getPose.mockReturnValue({ transform: pose(-3, 0, 0) });
  s.restore();
  expect(s.result().position.x).toBeCloseTo(-3);
});

it('deletes an anchor that resolves after the session ends', async () => {
  const s = setup();
  s.dispose();
  await Promise.resolve();
  expect(s.anchor.delete).toHaveBeenCalledOnce();
});
