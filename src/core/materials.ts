import { z } from 'zod';

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/).transform(value => value.toLowerCase());
const inches = z.number().positive().transform(value => Math.max(1, Math.min(120, value)));
export const MaterialIdSchema = z.string().min(1).max(80).regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/).refine(id=>id!=='constructor'&&id!=='prototype');
export const CustomMaterialSchema = z.object({
  name: z.string().trim().min(1).max(80),
  pattern: z.enum(['solid','plank','tile','brick','stone','carpet','drywall','fabric','concrete']),
  baseColor: hex,
  secondaryColor: hex.optional(),
  groutColor: hex.optional(),
  tileWidthIn: inches.default(12),
  tileHeightIn: inches.default(12),
  rotationDeg: z.number().finite().default(0),
  roughness: z.number().min(.05).max(1).default(.75),
  metalness: z.number().min(0).max(1).default(0),
  bumpStrength: z.number().min(0).max(1).default(.35),
});
export type CustomMaterial = z.infer<typeof CustomMaterialSchema>;
export type SurfaceMaterialTarget = 'wall'|'room-floor'|'room-ceiling'|'default-floor'|'fixture';
