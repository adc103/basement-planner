import { describe, expect, it } from 'vitest';
import { planToWorld } from '../src/core/alignment';
import { analyzeMesh } from '../src/core/capture';
import { applyPose, captureObjectPose, fitPose, goodFit, wallFaceTargets } from '../src/core/scanFit';
import { INCH_M } from '../src/core/units';
// @ts-expect-error plain JS fixture
import { roomMesh } from '../scripts/fixtures/room-mesh.mjs';

const deg = Math.PI / 180;

describe('captureObjectPose', () => {
  it('puts capture points where the plan transform says', () => {
    const t = { theta: 0.4, tx: 1.2, tz: -0.7 };
    const pose = { yaw: -0.3, x: 2, y: -1 };
    const o = captureObjectPose(t, pose, -1.45);
    for (const [cx, cz] of [[0, 0], [3, 1], [-2, 4]]) {
      // three.js: rotation about +Y by r maps (x, z) to (x cos r + z sin r, -x sin r + z cos r).
      const wx = cx * Math.cos(o.rotY) + cz * Math.sin(o.rotY) + o.x;
      const wz = -cx * Math.sin(o.rotY) + cz * Math.cos(o.rotY) + o.z;
      const [px, py] = applyPose(pose, cx, cz);
      const w = planToWorld(t, { x: px / INCH_M, y: py / INCH_M });
      expect(wx).toBeCloseTo(w.x, 6);
      expect(wz).toBeCloseTo(w.z, 6);
    }
    expect(o.y).toBeCloseTo(1.45);
  });
});

describe('fitPose', () => {
  // The scan: the L-shaped room turned 17 degrees and moved, as a capture would be.
  const scan = analyzeMesh(roomMesh({ yaw: 17 * deg, floorY: -1.45, offset: [3, -2] })).wallSlice;
  // Where it really belongs in the plan: square, at the origin. Undo the turn and move.
  const truth = (() => {
    const c = Math.cos(-17 * deg);
    const s = Math.sin(-17 * deg);
    return { yaw: -17 * deg, x: -(c * 3 - s * -2), y: -(s * 3 + c * -2) };
  })();
  const rough = { yaw: truth.yaw + 7 * deg, x: truth.x + 0.3, y: truth.y - 0.25 };

  it('snaps onto traced walls (wall faces, part of the room only)', () => {
    // Real walls traced along three sides, 8 in thick, inner faces on the room outline.
    const t = 8;
    const half = t / 2;
    const m = 1 / INCH_M;
    const walls = [
      { a: { x: 0, y: -half }, b: { x: 8 * m, y: -half }, thickness: t },
      { a: { x: 8 * m + half, y: 0 }, b: { x: 8 * m + half, y: 4 * m }, thickness: t },
      { a: { x: -half, y: 0 }, b: { x: -half, y: 6 * m }, thickness: t },
    ];
    const r = fitPose(scan, wallFaceTargets(walls), rough);
    expect(r.pose.yaw / deg).toBeCloseTo(truth.yaw / deg, 1);
    expect(r.pose.x).toBeCloseTo(truth.x, 2);
    expect(r.pose.y).toBeCloseTo(truth.y, 2);
    expect(r.rms).toBeLessThan(0.01);
  });

  it('snaps onto noisy points pointed at on the real walls', () => {
    const real = analyzeMesh(roomMesh()).wallSlice;
    // Only some of the walls, with 1 cm noise, as from looking around.
    const pts: number[] = [];
    let seed = 3;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.02;
    for (let i = 0; i < real.length / 4; i += 3) {
      const x = real[i * 4];
      const y = real[i * 4 + 1];
      if (x > 6 && y > 1) continue; // never looked at the far corner
      pts.push(x + rnd(), y + rnd(), real[i * 4 + 2], real[i * 4 + 3]);
    }
    const r = fitPose(scan, new Float32Array(pts), rough);
    expect(r.pose.yaw / deg).toBeCloseTo(truth.yaw / deg, 0);
    expect(Math.hypot(r.pose.x - truth.x, r.pose.y - truth.y)).toBeLessThan(0.02);
    expect(r.matched).toBeGreaterThan(0.5);
  });

  it('reports a poor fit when there is nothing to fit to', () => {
    const r = fitPose(scan, new Float32Array([0, 0, 1, 0]), rough);
    expect(goodFit(r)).toBe(false);
  });

  it('accepts a good fit from few points and refuses a wrong turn', () => {
    const real = analyzeMesh(roomMesh()).wallSlice;
    const few: number[] = [];
    for (let i = 0; i < real.length / 4; i += 9) few.push(...real.subarray(i * 4, i * 4 + 4));
    expect(goodFit(fitPose(scan, new Float32Array(few), rough))).toBe(true);
    const wrong = fitPose(scan, new Float32Array(few), { ...rough, yaw: rough.yaw + Math.PI / 2 });
    expect(goodFit(wrong)).toBe(false);
  });
});
