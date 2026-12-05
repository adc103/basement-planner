import { describe, expect, it } from 'vitest';
import { applyPose, featureAgreement, globalAlign, goodRoomFit, dominantAxis, roomCorners, type Pose2 } from '../src/core/scanFit';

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

describe('a scan bigger than the Space Setup room', () => {
  // The scan: a whole 12 x 8 m basement with three rooms of different sizes.
  const basement: [number, number, number, number][] = [
    [0, 0, 12, 0], [12, 0, 12, 8], [12, 8, 0, 8], [0, 8, 0, 0],
    [5, 0, 5, 8], // splits off a 5 x 8 room on the left
    [5, 3.5, 12, 3.5], // and a 7 x 3.5 room bottom right, 7 x 4.5 top right
  ];
  // Space Setup knows only the bottom-right room (plan frame).
  const roomOnly: [number, number, number, number][] = [
    [0, 0, 7, 0], [7, 0, 7, 3.5], [7, 3.5, 0, 3.5], [0, 3.5, 0, 0],
  ];
  // Where the scan frame sits in the plan: that room's corner (5, 0) lands on (0, 0), turned a bit.
  const truth: Pose2 = { yaw: 0.2, x: 0, y: 0 };
  const scanInPlan = moved(wallPoints(basement), { yaw: 0, x: -5, y: 0 });
  const inv = { yaw: -truth.yaw, x: 0, y: 0 };
  const source = moved(scanInPlan, inv);
  const targets = wallPoints(roomOnly);

  it('finds the room inside the scan and calls it strong', () => {
    const r = globalAlign(source, targets, { sourceYaw: dominantAxis(source) })!;
    expect(r).not.toBeNull();
    // Only a small share of the scan's walls are in this room ...
    expect(r.matched).toBeLessThan(0.5);
    // ... but the room's walls are all covered.
    expect(r.covered).toBeGreaterThan(0.9);
    // A plain rectangle fits turned half way round too: both are offered.
    const all = [r, ...(r.alternatives ?? [])];
    const hit = all.find((f) => Math.abs(Math.atan2(Math.sin(f.pose.yaw - truth.yaw), Math.cos(f.pose.yaw - truth.yaw))) < 0.01 && Math.hypot(f.pose.x - truth.x, f.pose.y - truth.y) < 0.03);
    expect(hit).toBeDefined();
    expect(all.length).toBeGreaterThanOrEqual(2);
    expect(goodRoomFit(r)).toBe(true);
  });
});

describe('look-alike rooms', () => {
  // Two identical 4 x 4 rooms side by side; Space Setup knows one of them.
  const scan = wallPoints([[0, 0, 8, 0], [8, 0, 8, 4], [8, 4, 0, 4], [0, 4, 0, 0], [4, 0, 4, 4]]);
  const targets = wallPoints([[0, 0, 4, 0], [4, 0, 4, 4], [4, 4, 0, 4], [0, 4, 0, 0]]);
  it('says the other places fit as well', () => {
    const r = globalAlign(scan, targets, { sourceYaw: dominantAxis(scan) })!;
    expect(r.covered).toBeGreaterThan(0.9);
    expect(r.alternatives?.length ?? 0).toBeGreaterThanOrEqual(1);
    // Each alternative also covers the room.
    for (const a of r.alternatives ?? []) expect(a.covered).toBeGreaterThan(0.9);
  });
  it('takes the one nearest where you put the scan', () => {
    const near: Pose2 = { yaw: 0, x: -4, y: 0 };
    const r = globalAlign(scan, targets, { sourceYaw: dominantAxis(scan), near })!;
    expect(Math.hypot(r.pose.x - near.x, r.pose.y - near.y)).toBeLessThan(0.1);
  });
});

describe('proposing a fit from anywhere', () => {
  const inverse = (t: Pose2): Pose2 => {
    const c = Math.cos(-t.yaw);
    const s = Math.sin(-t.yaw);
    return { yaw: -t.yaw, x: -(c * t.x - s * t.y), y: -(s * t.x + c * t.y) };
  };
  const near = (a: Pose2, b: Pose2) => Math.abs(Math.atan2(Math.sin(a.yaw - b.yaw), Math.cos(a.yaw - b.yaw))) < 0.03 && Math.hypot(a.x - b.x, a.y - b.y) < 0.05;
  const targets = wallPoints(room);

  for (const [what, start] of [
    ['far away, a quarter turn off', { yaw: Math.PI / 2, x: 30, y: -25 }],
    ['far away, half a turn off', { yaw: Math.PI, x: -40, y: 12 }],
  ] as const) {
    it(`finds the right fit with the scan starting ${what}`, () => {
      const truth: Pose2 = { yaw: 0.2, x: 1.1, y: -0.6 };
      const source = moved(wallPoints(room), inverse(truth));
      const r = globalAlign(source, targets, { sourceYaw: dominantAxis(source), near: start as Pose2 })!;
      expect(near(r.pose, truth)).toBe(true);
      expect(goodRoomFit(r)).toBe(true);
    });
  }

  it('a partial scan (two thirds of the walls) still fits', () => {
    const truth: Pose2 = { yaw: -0.4, x: 2, y: 3 };
    const source = moved(wallPoints(room.slice(0, 4)), inverse(truth));
    const r = globalAlign(source, targets, { sourceYaw: dominantAxis(source), near: { yaw: 2, x: -10, y: 10 } })!;
    expect(near(r.pose, truth)).toBe(true);
  });
});

describe('a room that fits two ways round', () => {
  // A plain 6 x 4 m rectangle fits turned half round just as well. Its one
  // doorway (1 m wide, in the south wall near the west end) is a gap in the
  // scan; that tells the two apart.
  const outline: [number, number, number, number][] = [[0, 0, 6, 0], [6, 0, 6, 4], [6, 4, 0, 4], [0, 4, 0, 0]];
  const withDoor: [number, number, number, number][] = [[0, 0, 1, 0], [2, 0, 6, 0], [6, 0, 6, 4], [6, 4, 0, 4], [0, 4, 0, 0]];
  const targets = wallPoints(outline);
  const features = { corners: roomCorners(outline.map(([ax, ay, bx, by]) => ({ a: { x: ax, y: ay }, b: { x: bx, y: by } }))), doors: [{ a: { x: 1, y: 0 }, b: { x: 2, y: 0 } }] };
  const source = wallPoints(withDoor); // scan frame = plan frame: truth is no move at all
  const wrongWay: Pose2 = { yaw: Math.PI, x: 6, y: 4 };

  it('without doorways, the turn nearest where the scan sits wins (both fit)', () => {
    const r = globalAlign(source, targets, { sourceYaw: dominantAxis(source), near: wrongWay })!;
    expect(Math.abs(Math.cos(r.pose.yaw) + 1)).toBeLessThan(0.01);
    expect(r.alternatives!.length).toBeGreaterThanOrEqual(1);
  });
  it('with the doorway, the right way round wins even from near the wrong one', () => {
    const r = globalAlign(source, targets, { sourceYaw: dominantAxis(source), near: wrongWay, features })!;
    expect(Math.abs(r.pose.yaw % (2 * Math.PI))).toBeLessThan(0.02);
    expect(Math.hypot(r.pose.x, r.pose.y)).toBeLessThan(0.05);
    expect(r.features!.doors).toBe(1);
    expect(r.alternatives!.length).toBeGreaterThanOrEqual(1); // the other way is still offered
  });
  it('corners: all four seen', () => {
    expect(features.corners).toHaveLength(4);
    expect(featureAgreement(source, { yaw: 0, x: 0, y: 0 }, features).corners).toBe(1);
  });
});
