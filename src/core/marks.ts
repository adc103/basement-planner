import { z } from 'zod';
import { worldToPlan, type PlanTransform } from './alignment.js';
import { INCH_M } from './units.js';

const xyz = z.tuple([z.number(), z.number(), z.number()]);
export type MarkPoint = z.infer<typeof xyz>;
const surface = z.enum(['floor', 'wall', 'ceiling']);
export const SpatialMarkSchema = z.discriminatedUnion('kind', [
  z.object({ id: z.string(), kind: z.literal('point'), surface, x: z.number(), y: z.number(), z: z.number(), normal: xyz.optional() }),
  z.object({ id: z.string(), kind: z.literal('area'), surface, points: z.array(xyz).min(3), normal: xyz }),
]);
export type SpatialMark = z.infer<typeof SpatialMarkSchema>;

/** Plan positions are in inches. Normals use the same axes and retain unit length. */
export function pointMarkFromHit(
  id: string,
  transform: PlanTransform,
  hit: { x: number; y: number; z: number },
  normal: { x: number; y: number; z: number },
): Extract<SpatialMark, { kind: 'point' }> {
  const p = worldToPlan(transform, hit);
  const c = Math.cos(transform.theta), s = Math.sin(transform.theta);
  return {
    id,
    kind: 'point',
    surface: normal.y > 0.5 ? 'floor' : normal.y < -0.5 ? 'ceiling' : 'wall',
    x: p.x,
    y: p.y,
    z: hit.y / INCH_M,
    normal: [normal.x * c + normal.z * s, normal.z * c - normal.x * s, normal.y],
  };
}

/** Subdivide corners for display only. Keep the points sent to the AI intact. */
export function smoothMarkPath(points: readonly MarkPoint[], closed: boolean): readonly MarkPoint[] {
  if (points.length < 3) return points;
  const rounded: MarkPoint[] = closed ? [] : [points[0]!];
  const inset = (a: MarkPoint, b: MarkPoint): MarkPoint => {
    const distance = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const t = distance > 8 ? 2 / distance : 0.25;
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  };
  const count = closed ? points.length : points.length - 1;
  for (let i = 0; i < count; i++) {
    const a = points[i]!, b = points[(i + 1) % points.length]!;
    rounded.push(inset(a, b), inset(b, a));
  }
  if (!closed) rounded.push(points.at(-1)!);
  return rounded;
}
