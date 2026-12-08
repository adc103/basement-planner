import { z } from 'zod';
import { worldToPlan, type PlanTransform } from './alignment.js';
import { INCH_M } from './units.js';

const xyz = z.tuple([z.number(), z.number(), z.number()]);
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
