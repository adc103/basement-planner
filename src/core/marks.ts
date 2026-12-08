import { z } from 'zod';

const xyz = z.tuple([z.number(), z.number(), z.number()]);
const surface = z.enum(['floor', 'wall', 'ceiling']);
export const SpatialMarkSchema = z.discriminatedUnion('kind', [
  z.object({ id: z.string(), kind: z.literal('point'), surface, x: z.number(), y: z.number(), z: z.number(), normal: xyz.optional() }),
  z.object({ id: z.string(), kind: z.literal('area'), surface, points: z.array(xyz).min(3), normal: xyz }),
]);
export type SpatialMark = z.infer<typeof SpatialMarkSchema>;
