/** 2D rigid moves in the plan's floor frame (x, y meters; yaw radians). */
export type Pose2 = { x: number; y: number; yaw: number };

/** a after b (2D rigid: p -> R(yaw) p + (x, y)). */
export function composePose(a: Pose2, b: Pose2): Pose2 {
  const c = Math.cos(a.yaw), s = Math.sin(a.yaw);
  return { x: a.x + c * b.x - s * b.y, y: a.y + s * b.x + c * b.y, yaw: a.yaw + b.yaw };
}
export function invertPose(p: Pose2): Pose2 {
  const c = Math.cos(-p.yaw), s = Math.sin(-p.yaw);
  return { x: -(c * p.x - s * p.y), y: -(s * p.x + c * p.y), yaw: -p.yaw };
}
/** How big a move is, for choosing the nearest fit (a radian counts as 2 m). */
export function poseSize(p: Pose2): number {
  return Math.hypot(p.x, p.y) + Math.abs(p.yaw) * 2;
}
