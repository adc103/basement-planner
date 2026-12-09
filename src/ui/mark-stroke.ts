import { RibbonStroke } from './ribbon-stroke.js';
import { Vector3 } from '@iwsdk/core';
import { smoothMarkPath, type MarkPoint, type SpatialMark } from '../core/marks.js';
import { INCH_M } from '../core/units.js';

const RADIUS_M = 0.012;
const SURFACE_OFFSET_M = 0.014;
const RING_RADIUS_IN = 3;
/** Plan-space, surface-aligned triangles. Round joins and caps stay thick in XR. */
export function markStrokePositions(marks: readonly SpatialMark[], active: readonly MarkPoint[] = [], activeNormal?: MarkPoint): Float32Array {
  const positions: number[] = [];
  const stroke = (path: readonly MarkPoint[], normal: MarkPoint, closed: boolean, ring = false) => {
    const n = new Vector3(normal[0], normal[2], normal[1]).normalize();
    const u = new Vector3(Math.abs(n.y) < 0.9 ? 0 : 1, Math.abs(n.y) < 0.9 ? 1 : 0, 0).cross(n).normalize();
    const v = new Vector3().crossVectors(n, u);
    const center = ([x, y, z]: MarkPoint) => new Vector3(x, z, y).multiplyScalar(INCH_M).addScaledVector(n, SURFACE_OFFSET_M);
    const points = ring
      ? Array.from({ length: 32 }, (_, i) => {
        const angle = i * Math.PI / 16;
        return center(path[0]!).addScaledVector(u, RING_RADIUS_IN * INCH_M * Math.cos(angle))
          .addScaledVector(v, RING_RADIUS_IN * INCH_M * Math.sin(angle));
      })
      : smoothMarkPath(path, closed).map(center);
    const ribbon = new RibbonStroke(points.length);
    ribbon.append(points, RADIUS_M, closed, n);
    for (const value of ribbon.copyPositions()) positions.push(value);
    ribbon.dispose();
  };
  for (const mark of marks) {
    if (mark.kind === 'area') stroke(mark.points, mark.normal, true);
    else stroke([[mark.x, mark.y, mark.z]], mark.normal ?? [0, 0, 1], true, true);
  }
  if (active.length && activeNormal) stroke(active, activeNormal, false);
  return new Float32Array(positions);
}
