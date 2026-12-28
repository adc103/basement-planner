import { z } from 'zod';

export const MODEL_FINISHES = ['wood', 'fabric', 'metal', 'matte', 'glass'] as const;
export const ModelIdSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/)
  .refine((id) => !Object.hasOwn(Object.prototype, id), 'Choose a unique model or material ID.');
const coordinate = z.number().finite().min(-1200).max(1200);
const size = z.number().finite().min(0.01).max(1200);
const radius = z.number().finite().min(0).max(1200);
const unit = z.number().min(0).max(1);
const rotation = z.number().min(-2 * Math.PI).max(2 * Math.PI);
const vector = z.tuple([coordinate, coordinate, coordinate]);
const dimensions = z.tuple([size, size, size]);
type Point = readonly [number, number];

function cross(a: Point, b: Point, c: Point): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function intersects(a: Point, b: Point, c: Point, d: Point): boolean {
  const ac = cross(a, b, c), ad = cross(a, b, d), ca = cross(c, d, a), cb = cross(c, d, b);
  if (ac * ad < 0 && ca * cb < 0) return true;
  const contains = (p: Point, q: Point, r: Point) =>
    r[0] >= Math.min(p[0], q[0]) && r[0] <= Math.max(p[0], q[0]) &&
    r[1] >= Math.min(p[1], q[1]) && r[1] <= Math.max(p[1], q[1]);
  return (ac === 0 && contains(a, b, c)) || (ad === 0 && contains(a, b, d)) ||
    (ca === 0 && contains(c, d, a)) || (cb === 0 && contains(c, d, b));
}

export function isSimplePolygon(points: readonly Point[]): boolean {
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    const c = points[(i + 2) % points.length];
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.001 ||
        (cross(a, b, c) === 0 && (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]) < 0)) return false;
    area += a[0] * b[1] - a[1] * b[0];
    for (let j = i + 2; j < points.length; j++) {
      if (i === 0 && j === points.length - 1) continue;
      if (intersects(a, b, points[j], points[(j + 1) % points.length])) return false;
    }
  }
  return Math.abs(area) > 0.001;
}

function inside(point: Point, polygon: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [x, y] = polygon[i], [xx, yy] = polygon[j];
    if ((y > point[1]) !== (yy > point[1]) && point[0] < (xx - x) * (point[1] - y) / (yy - y) + x) inside = !inside;
  }
  return inside;
}

function polygonsCross(a: readonly Point[], b: readonly Point[]): boolean {
  return a.some((p, i) => b.some((q, j) => intersects(p, a[(i + 1) % a.length], q, b[(j + 1) % b.length])));
}

const polygon = z.array(z.tuple([coordinate, coordinate])).min(3).max(24).refine(isSimplePolygon, 'Use a simple polygon with positive area.');
const segments = z.number().int().min(2).max(18).transform((n) => Math.max(3, Math.min(16, n)));
const style = { material: ModelIdSchema, mirrorX: z.boolean().optional() };
const transform = { ...style, pos: vector, rot: z.tuple([rotation, rotation, rotation]).optional() };
const material = z.object({
  color: z.string().regex(/^#(?:[a-f0-9]{3}|[a-f0-9]{6})$/i).transform((c) => c.length === 4 ? "#" + [...c.slice(1)].map((v) => v + v).join("") : c),
  finish: z.enum(MODEL_FINISHES),
  roughness: unit.optional(),
  metalness: unit.optional(),
  opacity: unit.optional(),
});

export const DeclarativeModelSchema = z.object({
  bounds: dimensions,
  materials: z.record(ModelIdSchema, material).refine((entries) => Object.keys(entries).length <= 24, 'Use at most 24 materials.'),
  parts: z.array(z.discriminatedUnion('type', [
    z.object({ type: z.literal('box'), size: dimensions, ...transform }),
    z.object({ type: z.literal('cylinder'), radiusTop: radius, radiusBottom: radius, height: size, radialSegments: segments.optional(), ...transform }),
    z.object({ type: z.literal('sphere'), radius: size, scale: z.tuple([size.max(16), size.max(16), size.max(16)]).optional(), ...transform }),
    z.object({ type: z.literal('extrude'), shape: polygon, holes: z.array(polygon).max(4).optional(), depth: size, bevel: z.number().min(0).max(6).optional(), ...transform }),
    z.object({ type: z.literal('sweep'), path: z.array(vector).min(2).max(24), profile: z.union([z.tuple([size, size]), z.object({ radius: size })]), segments: segments.optional(), ...style }),
  ])).min(1).max(48),
}).superRefine((model, ctx) => {
  model.parts.forEach((part, i) => {
    const issue = (message: string) => ctx.addIssue({ code: 'custom', path: ['parts', i], message });
    if (!Object.hasOwn(model.materials, part.material)) issue('The part references an undefined material.');
    if (part.type === 'cylinder' && part.radiusTop === 0 && part.radiusBottom === 0) issue('A cylinder needs a nonzero radius.');
    if (part.type === 'sweep' && part.path.some((p, j, path) => j > 0 && Math.hypot(...p.map((coordinate, axis) => coordinate - path[j - 1][axis])) < 0.001)) {
      issue('Sweep path points must be distinct from their neighbors.');
    }
    if (part.type === 'extrude' && part.holes?.some((hole, j, holes) =>
      !inside(hole[0], part.shape) || polygonsCross(hole, part.shape) ||
      holes.slice(0, j).some((other) => inside(hole[0], other) || inside(other[0], hole) || polygonsCross(hole, other)))) {
      issue('Extrusion holes must be separate and fully inside the outer shape.');
    }
  });
});

export const ScriptModelSchema = z.object({
  kind: z.literal('script'), bounds: dimensions, code: z.string().min(1).max(12000),
  /** Named parts the code uses, and what each is made of, so they can be finished one at a time. */
  parts: z.record(ModelIdSchema, z.enum(MODEL_FINISHES)).refine((p) => Object.keys(p).length <= 24, 'Use at most 24 parts.').optional(),
});
export type ScriptModel = z.infer<typeof ScriptModelSchema>;
export type DeclarativeModel = z.infer<typeof DeclarativeModelSchema>;
export const ProceduralModelSchema = z.union([ScriptModelSchema, DeclarativeModelSchema]);
export const isScriptModel = (model: ProceduralModel): model is ScriptModel => 'code' in model;
export type ProceduralModel = z.infer<typeof ProceduralModelSchema>;
export type ModelFinish = typeof MODEL_FINISHES[number];
