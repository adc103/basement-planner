import { describe, expect, it } from 'vitest';
import { applyPose, globalAlign, goodRoomFit, dominantAxis, type Pose2 } from '../src/core/scanFit';

/** Wall points with normals (x, y, nx, ny) along an outline, every 5 cm, both faces. */
function wallPoints(segs: [number, number, number, number][], step = 0.05): Float32Array {
  const out: number[] = [];
  for (const [x0, y0, x1, y1] of segs) {
    const len = Math.hypot(x1 - x0, y1 - y0);
    const ux = (x1 - x0) / len;
    const uy = (y1 - y0) / len;
    for (let t = 0; t <= len; t += step) for (const s of [1, -1]) out.push(x0 + ux * t, y0 + uy * t, -uy * s, ux * s);
  }
  return new Float32Array(out);
}

/** Move points (x, y, nx, ny) by a pose. */
function moved(p: Float32Array, pose: Pose2): Float32Array {
  const out = new Float32Array(p.length);
  const c = Math.cos(pose.yaw);
  const s = Math.sin(pose.yaw);
  for (let i = 0; i < p.length; i += 4) {
    const [x, y] = applyPose(pose, p[i]!, p[i + 1]!);
    out[i] = x;
    out[i + 1] = y;
    out[i + 2] = c * p[i + 2]! - s * p[i + 3]!;
    out[i + 3] = s * p[i + 2]! + c * p[i + 3]!;
  }
  return out;
}

// An L-shaped basement, 8 x 6 m, as Space Setup sees it (plan meters).
const room: [number, number, number, number][] = [
  [0, 0, 8, 0], [8, 0, 8, 4], [8, 4, 5, 4], [5, 4, 5, 6], [5, 6, 0, 6], [0, 6, 0, 0],
];

describe('globalAlign', () => {
  const truth: Pose2 = { yaw: 0.31, x: -2.4, y: 1.7 };
  // The scan in its own frame: the room moved by the inverse of the truth, with
  // one wall never seen and an interior wall Space Setup doesn't know about.
  const inv = (() => {
    const c = Math.cos(-truth.yaw);
    const s = Math.sin(-truth.yaw);
    return { yaw: -truth.yaw, x: -(c * truth.x - s * truth.y), y: -(s * truth.x + c * truth.y) };
  })();
  const seen = wallPoints([...room.slice(0, 5), [2.5, 0, 2.5, 3]]);
  const source = moved(seen, inv);
  const targets = wallPoints(room);

  it('finds the room direction modulo a quarter turn', () => {
    expect(Math.abs(Math.sin(4 * (dominantAxis(moved(targets, { yaw: 0.2, x: 0, y: 0 })) - 0.2)))).toBeLessThan(1e-3);
  });

  it('lines the scan up from nowhere near (any position, any turn)', () => {
    const r = globalAlign(source, targets, { sourceYaw: dominantAxis(source) })!;
    expect(r).not.toBeNull();
    expect(Math.abs(Math.atan2(Math.sin(r.pose.yaw - truth.yaw), Math.cos(r.pose.yaw - truth.yaw)))).toBeLessThan(0.01);
    expect(Math.hypot(r.pose.x - truth.x, r.pose.y - truth.y)).toBeLessThan(0.03);
    expect(goodRoomFit(r)).toBe(true);
  });

  it('in a symmetric room, keeps the turn nearest where the scan already sits', () => {
    const rect = wallPoints([[0, 0, 5, 0], [5, 0, 5, 5.8], [5, 5.8, 0, 5.8], [0, 5.8, 0, 0]]);
    const truthR: Pose2 = { yaw: 0.4, x: 1.2, y: -0.5 };
    const c = Math.cos(-truthR.yaw);
    const s = Math.sin(-truthR.yaw);
    const scan = moved(rect, { yaw: -truthR.yaw, x: -(c * truthR.x - s * truthR.y), y: -(s * truthR.x + c * truthR.y) });
    for (const flip of [0, Math.PI]) {
      // Roughly placed (40 cm and 20 degrees off) the right way round, or turned around.
      const near = { yaw: truthR.yaw + flip + 0.35, x: truthR.x + 0.3, y: truthR.y - 0.25 };
      const r = globalAlign(scan, rect, { sourceYaw: dominantAxis(scan), near })!;
      expect(goodRoomFit(r)).toBe(true);
      expect(Math.abs(Math.atan2(Math.sin(r.pose.yaw - truthR.yaw - flip), Math.cos(r.pose.yaw - truthR.yaw - flip)))).toBeLessThan(0.01);
    }
  });

  it('takes weaker evidence only near where the scan was put', () => {
    const r = { pose: { yaw: 0.1, x: 2, y: 1 }, rms: 0.01, matched: 0.45, explained: 0.5, pairs: 200, targets: 400 };
    expect(goodRoomFit(r)).toBe(false);
    expect(goodRoomFit(r, { yaw: 0.2, x: 2.5, y: 0.8 })).toBe(true);
    expect(goodRoomFit(r, { yaw: 0.1, x: 5, y: 1 })).toBe(false);
    expect(goodRoomFit({ ...r, matched: 0.7 })).toBe(true);
  });

  it('refuses a scan of some other room', () => {
    const other = moved(wallPoints([[0, 0, 3, 0], [3, 0, 3, 11], [3, 11, 0, 11], [0, 11, 0, 0]]), { yaw: 0.7, x: 1, y: 1 });
    const r = globalAlign(other, targets, { sourceYaw: dominantAxis(other) });
    expect(r === null || !goodRoomFit(r)).toBe(true);
  });
});
