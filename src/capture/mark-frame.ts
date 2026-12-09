import { Vector3, type Camera } from '@iwsdk/core';
import { planToWorld, type PlanTransform } from '../core/alignment.js';
import { smoothMarkPath, type SpatialMark } from '../core/marks.js';
import { INCH_M } from '../core/units.js';

/** Frame annotation uses the viewer camera at capture time. Browser video does not expose calibrated intrinsics. */
export function drawFrameMarks(ctx: CanvasRenderingContext2D, camera: Camera, transform: PlanTransform, marks: readonly SpatialMark[]): void {
  const point = new Vector3();
  const behind = new Vector3();
  const { width, height } = ctx.canvas;
  camera.updateMatrixWorld(true);
  const project = (x: number, y: number, z: number) => {
    const room = planToWorld(transform, { x, y });
    point.set(room.x, z * INCH_M, room.z);
    if (behind.copy(point).applyMatrix4(camera.matrixWorldInverse).z >= 0) return null;
    point.project(camera);
    return [(point.x + 1) * width / 2, (1 - point.y) * height / 2] as const;
  };
  ctx.save();
  ctx.strokeStyle = '#46e2bc';
  ctx.lineWidth = Math.max(3, width / 180);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const mark of marks) {
    ctx.beginPath();
    if (mark.kind === 'point') {
      const at = project(mark.x, mark.y, mark.z);
      if (at) ctx.arc(...at, Math.max(6, width / 100), 0, Math.PI * 2);
    } else {
      const polygon = smoothMarkPath(mark.points, true).map(([x, y, z]) => project(x, y, z));
      if (polygon.every((p) => p !== null)) {
        polygon.forEach((p, index) => index ? ctx.lineTo(...p) : ctx.moveTo(...p));
        ctx.closePath();
      }
    }
    ctx.stroke();
  }
  ctx.restore();
}
