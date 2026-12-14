import { INCH_M } from './units.js';
import type { Vec2 } from './geom2d.js';

/**
 * Rigid 2D transform from plan space (inches) to the XR session's floor
 * space (meters, as an (X, Z) pair). World = R(theta) * (plan * INCH_M) + t.
 */
export interface PlanTransform {
  theta: number;
  tx: number;
  tz: number;
}

export const IDENTITY: PlanTransform = { theta: 0, tx: 0, tz: 0 };

export function planToWorld(t: PlanTransform, p: Vec2): { x: number; z: number } {
  const c = Math.cos(t.theta);
  const s = Math.sin(t.theta);
  const x = p.x * INCH_M;
  const y = p.y * INCH_M;
  return { x: c * x - s * y + t.tx, z: s * x + c * y + t.tz };
}

export function worldToPlan(t: PlanTransform, w: { x: number; z: number }, out: Vec2 = { x: 0, y: 0 }): Vec2 {
  const c = Math.cos(t.theta);
  const s = Math.sin(t.theta);
  const dx = w.x - t.tx;
  const dz = w.z - t.tz;
  out.x = (c * dx + s * dz) / INCH_M;
  out.y = (-s * dx + c * dz) / INCH_M;
  return out;
}

export interface AlignmentSolution {
  transform: PlanTransform;
  /** Difference between the measured and the recorded corner spacing, inches (+ = measured longer). */
  spanError: number;
  /** Largest residual at either corner after the fit, inches. */
  residual: number;
}

/** Refuse a reversed pair relative to the currently displayed plan orientation. */
export function reversedReferenceCorners(t: PlanTransform, first: Vec2, second: Vec2, w1: { x: number; z: number }, w2: { x: number; z: number }): boolean {
  const a = planToWorld(t, first);
  const b = planToWorld(t, second);
  return (b.x - a.x) * (w2.x - w1.x) + (b.z - a.z) * (w2.z - w1.z) < 0;
}

/**
 * Solve the plan->world transform from two reference corners.
 * r1/r2 are recorded plan points, w1/w2 the same corners clicked this session.
 * The translation is centered on the midpoint so any span error is split
 * evenly between both corners.
 */
export function solveTwoPoint(
  r1: Vec2,
  r2: Vec2,
  w1: { x: number; z: number },
  w2: { x: number; z: number },
): AlignmentSolution | null {
  const rdx = (r2.x - r1.x) * INCH_M;
  const rdy = (r2.y - r1.y) * INCH_M;
  const wdx = w2.x - w1.x;
  const wdz = w2.z - w1.z;
  const rl = Math.hypot(rdx, rdy);
  const wl = Math.hypot(wdx, wdz);
  if (rl < 0.1 || wl < 0.1) return null; // corners too close together to be useful
  const theta = Math.atan2(wdz, wdx) - Math.atan2(rdy, rdx);
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  const rmx = ((r1.x + r2.x) / 2) * INCH_M;
  const rmy = ((r1.y + r2.y) / 2) * INCH_M;
  const wmx = (w1.x + w2.x) / 2;
  const wmz = (w1.z + w2.z) / 2;
  const transform: PlanTransform = {
    theta,
    tx: wmx - (c * rmx - s * rmy),
    tz: wmz - (s * rmx + c * rmy),
  };
  const p1 = planToWorld(transform, r1);
  const p2 = planToWorld(transform, r2);
  const residual =
    Math.max(Math.hypot(p1.x - w1.x, p1.z - w1.z), Math.hypot(p2.x - w2.x, p2.z - w2.z)) / INCH_M;
  return { transform, spanError: (wl - rl) / INCH_M, residual };
}

export interface FloorPose {
  position: { x: number; y: number; z: number };
  /** Rotation about +Y as a quaternion (x, y, z, w). */
  orientation: { x: number; y: number; z: number; w: number };
}

/**
 * The room pose of the plan's origin, as an anchor would store it: plan +x
 * along the pose's local +x and plan +y along its local +z.
 */
export function poseFromTransform(t: PlanTransform, floorY = 0): FloorPose {
  // planToWorld rotates (x, y) by theta into (x, z); a yaw of phi about +Y
  // maps local (x, z) by -phi in that same plane, so phi = -theta.
  const phi = -t.theta;
  return {
    position: { x: t.tx, y: floorY, z: t.tz },
    orientation: { x: 0, y: Math.sin(phi / 2), z: 0, w: Math.cos(phi / 2) },
  };
}

/** Inverse of poseFromTransform; pitch and roll in the pose are ignored. */
export function transformFromPose(pose: FloorPose): PlanTransform {
  const { x, y, z, w } = pose.orientation;
  // Where the pose's local +x axis points in the room.
  const ax = 1 - 2 * (y * y + z * z);
  const az = 2 * (x * z - w * y);
  const phi = Math.atan2(-az, ax);
  return { theta: -phi, tx: pose.position.x, tz: pose.position.z };
}

/** A corner pick lands on a real room corner (Space Setup's) within this distance, meters. */
export const CORNER_SNAP_M = 0.25;

/**
 * The nearest real corner within `radius` of where you pointed on the floor
 * (room meters, x/z), or the point itself. Real corners only: snapping to
 * the plan's own corners would just repeat the error Align is fixing.
 */
export function snapToCorner(
  p: { x: number; z: number },
  corners: readonly { x: number; z: number }[],
  radius = CORNER_SNAP_M,
): { x: number; z: number; snapped: boolean } {
  let best: { x: number; z: number } | null = null;
  let bestD = radius;
  for (const c of corners) {
    const d = Math.hypot(c.x - p.x, c.z - p.z);
    if (d <= bestD) {
      bestD = d;
      best = c;
    }
  }
  return best ? { x: best.x, z: best.z, snapped: true } : { x: p.x, z: p.z, snapped: false };
}

/**
 * The two corners you pinched disagree with the recorded pair by more than
 * this (inches): almost certainly not the same two corners, so the realign
 * is refused rather than splitting a large error between them.
 */
export const MAX_SPAN_ERROR_IN = 4;
