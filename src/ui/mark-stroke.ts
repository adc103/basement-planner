import { Vector3 } from '@iwsdk/core';
import { smoothMarkPath, type MarkPoint, type SpatialMark } from '../core/marks.js';
import { INCH_M } from '../core/units.js';

const RADIUS_M = 0.012;
const SURFACE_OFFSET_M = 0.014;
const RING_RADIUS_IN = 3;
const CIRCLE = Array.from({ length: 12 }, (_, i) => {
  const angle = i * Math.PI / 6;
  return [Math.cos(angle), Math.sin(angle)] as const;
});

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
    const point = (p: Vector3) => positions.push(p.x, p.y, p.z);
    const aLeft = new Vector3(), aRight = new Vector3(), bLeft = new Vector3(), bRight = new Vector3();
    const across = new Vector3();
    const disc = CIRCLE.map(([x, y]) => new Vector3().addScaledVector(u, x * RADIUS_M).addScaledVector(v, y * RADIUS_M));
    for (let i = 0; i < points.length; i++) {
      const a = points[i]!;
      const b = i + 1 < points.length ? points[i + 1]! : closed ? points[0] : undefined;
      if (b) {
        across.subVectors(b, a).cross(n).normalize().multiplyScalar(RADIUS_M);
        aLeft.copy(a).add(across); aRight.copy(a).sub(across);
        bLeft.copy(b).add(across); bRight.copy(b).sub(across);
        point(aLeft); point(aRight); point(bLeft);
        point(aRight); point(bRight); point(bLeft);
      }
      for (let j = 0; j < disc.length; j++) {
        point(a);
        point(aLeft.copy(a).add(disc[j]!));
        point(aRight.copy(a).add(disc[(j + 1) % disc.length]!));
      }
    }
  };
  for (const mark of marks) {
    if (mark.kind === 'area') stroke(mark.points, mark.normal, true);
    else stroke([[mark.x, mark.y, mark.z]], mark.normal ?? [0, 0, 1], true, true);
  }
  if (active.length && activeNormal) stroke(active, activeNormal, false);
  return new Float32Array(positions);
}
