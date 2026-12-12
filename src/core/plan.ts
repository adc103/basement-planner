import { CustomMaterialSchema, MaterialIdSchema } from './materials.js';
import { z } from 'zod';
import { ModelIdSchema, ProceduralModelSchema } from './proceduralModel.js';

/**
 * The plan document. Everything is in inches, in "plan space" (a 2D floor
 * coordinate system). The XR layer maps plan space to the real room via the
 * alignment transform.
 */

export const FramingSchema = z.object({
  studSize: z.enum(['2x4', '2x6']).default('2x4'),
  /** On-center spacing, inches. */
  spacing: z.number().positive().default(16),
  /** Which end the stud layout starts from. */
  layoutFrom: z.enum(['a', 'b']).default('a'),
  topPlates: z.number().int().min(1).max(2).default(2),
  /** Bottom plate on concrete should be pressure treated. */
  pressureTreatedBottom: z.boolean().default(true),
  /** For walls framed against a foundation wall: style + gap to the concrete. */
  foundationStyle: z.enum(['stud-gap', 'furring']).default('stud-gap'),
  foundationGap: z.number().min(0).default(1),
});
export type Framing = z.infer<typeof FramingSchema>;

/** How sure we are about an element's geometry (scan-to-model provenance). */
export const EVIDENCE = ['measured', 'partial', 'inferred', 'manual'] as const;
export type Evidence = (typeof EVIDENCE)[number];

/** Fields every editable element shares. */
const elementFields = {
  /** Locked elements refuse edits from every source (you, the scanner, an assistant). */
  locked: z.boolean().default(false),
};
const provenanceFields = {
  /** measured = seen directly; partial = partly seen; inferred = filled in by rules; manual = drawn. */
  evidence: z.enum(EVIDENCE).default('manual'),
  /** Scanner confidence 0-1 when the element came from a scan. */
  confidence: z.number().min(0).max(1).nullable().default(null),
};

export const LevelSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** Floor elevation, inches, relative to the main floor. */
  elevation: z.number().default(0),
});
export type Level = z.infer<typeof LevelSchema>;
export const DEFAULT_LEVEL = 'L1';

export const NodeSchema = z.object({
  id: z.string(),
  x: z.number(),
  y: z.number(),
});
export type PlanNode = z.infer<typeof NodeSchema>;

export const WallSchema = z.object({
  materialId: MaterialIdSchema.optional(),
  id: z.string(),
  a: z.string(),
  b: z.string(),
  /** Height in inches. */
  height: z.number().positive(),
  /** Finished thickness in inches (stud + drywall). */
  thickness: z.number().positive(),
  /** 'existing' = real foundation / pre-existing wall (from the room scan). Locked. */
  kind: z.enum(['new', 'existing']).default('new'),
  /** Where an existing wall came from: the Quest room scan or point-and-capture. */
  source: z.enum(['draw', 'scan', 'capture']).optional(),
  /** True when this new wall is framed against a foundation wall. */
  againstFoundation: z.boolean().default(false),
  /**
   * Where the thickness came from: faces = both faces were seen (Space Setup
   * traced the wall from both rooms), default = only one face was seen and the
   * rest is assumed, manual = you set it.
   */
  thicknessFrom: z.enum(['faces', 'default', 'manual']).optional(),
  /** The face that was actually seen (+1 the wall's left from a to b, -1 its right), kept still when thickness changes. */
  knownFace: z.union([z.literal(1), z.literal(-1)]).nullable().default(null),
  framing: FramingSchema.default(FramingSchema.parse({})),
  paint: z.enum(['black', 'white', 'gray']).nullable().default(null),
  /** An existing wall marked to be torn out (phase: demolish). Ignored for 'new' walls. */
  demolish: z.boolean().default(false),
  level: z.string().default(DEFAULT_LEVEL),
  ...elementFields,
  ...provenanceFields,
});
export type Wall = z.infer<typeof WallSchema>;

export const OpeningSchema = z.object({
  id: z.string(),
  wallId: z.string(),
  type: z.enum(['door', 'opening', 'window']),
  /** Distance from wall node `a` to the opening's center, inches. */
  offset: z.number(),
  width: z.number().positive(),
  height: z.number().positive(),
  /** Bottom of the opening above the floor (0 for doors). */
  sill: z.number().min(0).default(0),
  /** Door swing side, for later drawing. */
  hinge: z.enum(['a', 'b']).default('a'),
  swing: z.enum(['left', 'right']).default('left'),
  /** 'existing' = already there; 'new' = to be cut or framed. */
  kind: z.enum(['new', 'existing']).default('new'),
  /** Added by a Space Setup import (not by you): a re-import may drop it with its wall. */
  fromScan: z.boolean().default(false),
  ...elementFields,
  ...provenanceFields,
});
export type Opening = z.infer<typeof OpeningSchema>;

const PointSchema = z.object({ x: z.number(), y: z.number() });

/**
 * A hole to cut in a real wall, any shape: its outline on the wall's face,
 * u inches along the wall from node a, v inches up from the floor.
 */
export const CUTOUT_DEFAULT_COLOR = '#f59e0b';
export const CUTOUT_COLORS = [CUTOUT_DEFAULT_COLOR,'#38bdf8','#45f5bb','#ee8bd2','#ffffff'] as const;
export const CutoutSchema = z.object({
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default(CUTOUT_DEFAULT_COLOR).optional(),
  id: z.string(),
  wallId: z.string(),
  points: z.array(z.object({ u: z.number(), v: z.number() })).min(3),
  ...elementFields,
  ...provenanceFields,
});
export type Cutout = z.infer<typeof CutoutSchema>;
const Point3Schema = z.object({ x: z.number(), y: z.number(), z: z.number() });

/** A real-world object from the room scan (furnace, storage, stairs...). Footprint in plan inches. */
export const ObstacleSchema = z.object({
  id: z.string(),
  label: z.string(),
  poly: z.array(PointSchema),
  height: z.number().positive(),
  source: z.enum(['scan', 'manual']).default('scan'),
  ...elementFields,
});
export type Obstacle = z.infer<typeof ObstacleSchema>;

/**
 * Something hanging on a real wall that the room scan recognised (a picture
 * frame, as Space Setup's "wall art"): its rectangle on one face of the wall,
 * u inches along the wall from node a, v inches up from the floor. side +1 is
 * the face on the wall's left (a to b), -1 the right.
 */
export const WallItemSchema = z.object({
  id: z.string(),
  wallId: z.string(),
  label: z.string().default('wall art'),
  u0: z.number(),
  u1: z.number(),
  v0: z.number(),
  v1: z.number(),
  side: z.union([z.literal(1), z.literal(-1)]),
  source: z.enum(['scan', 'manual']).default('scan'),
});
export type WallItem = z.infer<typeof WallItemSchema>;

export const MARKER_TYPES = [
  'outlet',
  'switch',
  'light',
  'panel',
  'water-heater',
  'furnace',
  'drain',
  'pipe',
  'post',
] as const;
export type MarkerType = (typeof MARKER_TYPES)[number];

/** A utility pin. (x, y) in plan inches, z = height above the floor. */
export const MarkerSchema = z.object({
  id: z.string(),
  type: z.enum(MARKER_TYPES),
  x: z.number(),
  y: z.number(),
  z: z.number(),
  /** Wall it is mounted on, if any. */
  wallId: z.string().nullable().default(null),
  note: z.string().default(''),
  ...elementFields,
});
export type Marker = z.infer<typeof MarkerSchema>;

export const FINISHES = ['none', 'carpet', 'lvp', 'tile', 'concrete', 'epoxy'] as const;
export type Finish = (typeof FINISHES)[number];

export const CEILING_TYPES = ['drywall', 'drop', 'open'] as const;
export const PAINTS = ['black', 'white', 'gray'] as const;
export type Paint = (typeof PAINTS)[number];
export type CeilingType = (typeof CEILING_TYPES)[number];

/** A named room. Its outline is the closed wall loop containing `seed`. */
export const RoomSchema = z.object({
  floorMaterialId: MaterialIdSchema.optional(),
  ceilingMaterialId: MaterialIdSchema.optional(),
  id: z.string(),
  name: z.string(),
  seed: PointSchema,
  finish: z.enum(FINISHES).default('none'),
  /** Overrides of the plan-wide ceiling (null = use the default). */
  ceilingType: z.enum(CEILING_TYPES).nullable().default(null),
  ceilingHeight: z.number().positive().nullable().default(null),
  /** Preview of painting the real open joists (null = as they are). */
  ceilingPaint: z.enum(PAINTS).nullable().default(null),
  ...elementFields,
});

/** A lowered box in the ceiling (around ducts, beams, pipes). Footprint in plan inches. */
export const SoffitSchema = z.object({
  id: z.string(),
  poly: z.array(PointSchema),
  /** When made by pointing along a duct: its center line and width (poly follows them). */
  a: PointSchema.nullable().default(null),
  b: PointSchema.nullable().default(null),
  width: z.number().positive().nullable().default(null),
  /** Height of the soffit's underside above the floor, inches. */
  bottom: z.number().positive(),
  ...elementFields,
});
export type Soffit = z.infer<typeof SoffitSchema>;

/** A planned solid on the floor: bench, counter, cabinet run, closet, built-in. */
export const BoxSchema = z.object({
  id: z.string(),
  label: z.string().default('Box'),
  /** Footprint, plan inches (a rectangle from the box tool; push/pull keeps it one). */
  poly: z.array(PointSchema),
  /** Bottom and top above the floor, inches. */
  z0: z.number().min(0).default(0),
  z1: z.number().positive(),
  ...elementFields,
});
export type Box = z.infer<typeof BoxSchema>;
const wallAttachment = z.object({
  kind: z.literal('wall'), wallId: z.string(), offset: z.number(), side: z.union([z.literal(1), z.literal(-1)]),
});
const floorAttachment = z.object({ kind: z.literal('floor') });
const fixtureFields = {
  id: z.string(),
  kind: z.enum(['real', 'new']),
  category: z.string().trim().min(1),
  label: z.string().default(''),
  x: z.number(),
  y: z.number(),
  /** Bottom above floor or mounting elevation, inches. */
  z: z.number(),
  width: z.number().positive(),
  depth: z.number().positive(),
  height: z.number().positive(),
  source: z.enum(['scan', 'manual']).default('manual'),
  /** Signature of the detected object, retained when a person edits it. */
  scanKey: z.string().optional(),
  assetId: z.string().optional(),
  materialId: z.string().optional(),
  ...elementFields,
};
const attachment = z.discriminatedUnion('kind', [floorAttachment, wallAttachment]);
export const FixtureSchema = z.discriminatedUnion('shape', [
  z.object({ ...fixtureFields, shape: z.literal('point'), attachment }),
  z.object({ ...fixtureFields, shape: z.literal('rect'), attachment: wallAttachment }),
  z.object({
    ...fixtureFields, shape: z.literal('box'), attachment: floorAttachment,
    yaw: z.number().default(0),
    /** Optional measured footprint in normalized local coordinates. */
    outline: z.array(PointSchema).min(3).optional(),
    /** Soffits drawn under measured joists can follow them until explicitly resized. */
    toJoists: z.boolean().default(false),
  }),
]);
export type Fixture = z.infer<typeof FixtureSchema>;

export function markerFixture(marker: Marker): Fixture {
  return FixtureSchema.parse({
    id: marker.id, kind: 'new', shape: 'point', category: marker.type, label: marker.note,
    x: marker.x, y: marker.y, z: marker.z, width: 4, depth: 4, height: 4,
    attachment: marker.wallId ? { kind: 'wall', wallId: marker.wallId, offset: 0, side: 1 } : { kind: 'floor' },
    locked: marker.locked,
  });
}

export function rectFixture(item: WallItem): Fixture {
  return FixtureSchema.parse({
    id: item.id, kind: 'real', shape: 'rect', category: item.label, label: item.label,
    x: 0, y: 0, z: Math.min(item.v0, item.v1), width: Math.max(0.1, Math.abs(item.u1 - item.u0)),
    depth: 1, height: Math.max(0.1, Math.abs(item.v1 - item.v0)), source: item.source,
    attachment: { kind: 'wall', wallId: item.wallId, offset: (item.u0 + item.u1) / 2, side: item.side },
  });
}

export function boxFixture(
  meta: Pick<Fixture, 'id' | 'kind' | 'label' | 'category' | 'source' | 'locked'>,
  poly: Array<{ x: number; y: number }>, z: number, height: number, yaw = 0, toJoists = false,
): Fixture {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const local = poly.map((p) => ({ x: p.x * c + p.y * s, y: -p.x * s + p.y * c }));
  const bounds = (axis: 'x' | 'y') => {
    const values = local.map((p) => p[axis]);
    const min = values.length ? Math.min(...values) : 0;
    const max = values.length ? Math.max(...values) : 0;
    return { center: (min + max) / 2, span: Math.max(0.1, max - min) };
  };
  const u = bounds('x'), v = bounds('y');
  return FixtureSchema.parse({
    ...meta, shape: 'box', attachment: { kind: 'floor' }, yaw, toJoists,
    x: u.center * c - v.center * s, y: u.center * s + v.center * c, z,
    width: u.span, depth: v.span, height: Math.max(0.1, height),
    outline: poly.length >= 3 ? local.map((p) => ({ x: (p.x - u.center) / u.span, y: (p.y - v.center) / v.span })) : undefined,
  });
}

export function soffitFixture(soffit: Soffit): Fixture {
  const { a, b } = soffit;
  return boxFixture({ id: soffit.id, label: 'Soffit', category: 'soffit', kind: 'new', source: 'manual', locked: soffit.locked },
    soffit.poly, soffit.bottom, 12, a && b ? Math.atan2(b.y - a.y, b.x - a.x) : 0, true);
}

export type Room = z.infer<typeof RoomSchema>;

/**
 * A lock between walls that every edit keeps true (CAD-style constraints).
 * length: wall stays `value` long. distance: walls b and a stay parallel,
 * `value` apart (clear = face to face, center = centerline to centerline).
 * parallel / perpendicular / collinear: between walls a and b.
 */
export const CONSTRAINT_TYPES = ['length', 'distance', 'parallel', 'perpendicular', 'collinear'] as const;
export type ConstraintType = (typeof CONSTRAINT_TYPES)[number];
export const ConstraintSchema = z.object({
  id: z.string(),
  type: z.enum(CONSTRAINT_TYPES),
  a: z.string(),
  b: z.string().nullable().default(null),
  value: z.number().nullable().default(null),
  mode: z.enum(['clear', 'center']).default('clear'),
});
export type Constraint = z.infer<typeof ConstraintSchema>;

/** A saved tape-measure line, plan inches (z = height). */
export const MeasureSchema = z.object({
  id: z.string(),
  a: Point3Schema,
  b: Point3Schema,
  /** What a real tape measure says for this distance (for checking accuracy), inches. */
  truth: z.number().positive().nullable().default(null),
});
export type Measure = z.infer<typeof MeasureSchema>;

/** Plan-wide settings and defaults. */
export const SettingsSchema = z.object({
  /** Default height for new walls (floor to ceiling), inches. */
  wallHeight: z.number().positive().default(96),
  /** Default finished thickness for new interior walls, inches. */
  wallThickness: z.number().positive().default(4.5),
  /** Assumed thickness of an existing foundation wall, inches. */
  foundationThickness: z.number().positive().default(8),
  /** Default framing for new walls. */
  framing: FramingSchema.default(FramingSchema.parse({})),
  /** Thickness given to walls captured by pointing at them (existing partitions). */
  captureThickness: z.number().positive().default(4.5),
  /** Fingerprint of the last room scan imported, so unchanged scans aren't re-imported. */
  scanSignature: z.string().nullable().default(null),
  ignoredScanFixtures: z.array(z.string()).default([]),
  autoImportScan: z.boolean().default(false),
  /** Leaving the real joists open is the default: nothing is drawn until a finish is chosen. */
  ceilingType: z.enum(CEILING_TYPES).default('open'),
  /** Measured underside of the real floor joists above the basement, inches (null = not measured). */
  joistHeight: z.number().positive().nullable().default(null),
  showCeiling: z.boolean().default(false),
  /** How real (existing) walls are drawn: like planned walls, as outlines, or not at all. */
  realWalls: z.enum(['shown', 'outline', 'hidden']).default('shown'),
  /** Floor finish for the area outside named rooms. */
  floorFinish: z.enum(FINISHES).default('none'),
  defaultFloorFinish: z.enum(FINISHES).default('none'),
  defaultFloorMaterialId: MaterialIdSchema.optional(),
  /** Default underside height for new soffits, inches. */
  soffitBottom: z.number().positive().default(84),
});
export type Settings = z.infer<typeof SettingsSchema>;

export const PLAN_VERSION = 3;

const regionDimension=z.number().positive().transform(n=>Math.max(6,Math.min(240,n)));
export function clampRegionBrightness(value: number): number {
  return Math.max(0.2, Math.min(1.8, value));
}
export const HiddenRegionSchema=z.object({
  id:z.string().trim().min(1).max(120),label:z.string().trim().min(1).max(120),
  x:z.number().min(-24000).max(24000),y:z.number().min(-24000).max(24000),z:z.number().min(0).max(24000),
  width:regionDimension,depth:regionDimension,height:regionDimension,yaw:z.number().finite().default(0),
  fixtureId:z.string().optional(),mode:z.enum(['auto','planned','ghost']).default('auto'),locked:z.boolean().default(false),
  brightness: z.number().transform(clampRegionBrightness).default(1),
});
export type HiddenRegion=z.infer<typeof HiddenRegionSchema>;

export const PlanSchema = z.object({
  format: z.literal('basement-planner'),
  /** 1 = first release; 2 = building model; 3 = unified fixtures. */
  version: z.literal(PLAN_VERSION),
  name: z.string().default('Basement'),
  designBrief:z.string().max(600).default(''),
  createdAt: z.string(),
  updatedAt: z.string(),
  settings: SettingsSchema,
  levels: z.array(LevelSchema).default([{ id: DEFAULT_LEVEL, name: 'Basement', elevation: 0 }]),
  nodes: z.array(NodeSchema).default([]),
  walls: z.array(WallSchema).default([]),
  openings: z.array(OpeningSchema).default([]),
  cutouts: z.array(CutoutSchema).default([]),
  fixtures: z.array(FixtureSchema).default([]),
  models: z.record(ModelIdSchema, ProceduralModelSchema).default({}),
  materials: z.record(MaterialIdSchema, CustomMaterialSchema).default({}),
  hiddenRegions:z.array(HiddenRegionSchema).default([]),
  rooms: z.array(RoomSchema).default([]),
  measures: z.array(MeasureSchema).default([]),
  constraints: z.array(ConstraintSchema).default([]),
  /** Scanned floor area, cells in the room's axis frame (see core/footprint.ts). */
  footprint: z
    .object({ axis: z.number(), cell: z.number().positive(), rows: z.array(z.tuple([z.number(), z.number(), z.number()])) })
    .nullable()
    .default(null),
  /**
   * Two reference points (plan space) recorded on real-world corners.
   * Re-clicking the same two physical corners realigns the plan.
   */
  reference: z
    .object({ r1: PointSchema, r2: PointSchema })
    .nullable()
    .default(null),
});
export type Plan = z.infer<typeof PlanSchema>;


export function createEmptyPlan(now = new Date()): Plan {
  const iso = now.toISOString();
  return PlanSchema.parse({
    format: 'basement-planner',
    version: PLAN_VERSION,
    createdAt: iso,
    updatedAt: iso,
    settings: {},
  });
}

export function migratePlan(json: unknown): unknown {
  if (!json || typeof json !== 'object') return json;
  const raw = { ...(json as Record<string, unknown>) };
  if (raw.version === 1 && raw.format === 'basement-planner') {
    // Openings in real walls were real openings.
    const walls = Array.isArray(raw.walls) && raw.walls.every(isRecord) ? (raw.walls as Array<{ id?: string; kind?: string; source?: string }>) : [];
    const kindOf = new Map(walls.map((w) => [w.id, w.kind ?? 'new']));
    if (Array.isArray(raw.openings) && raw.openings.every(isRecord))
      raw.openings = (raw.openings as Array<Record<string, unknown>>).map((o) => ({ kind: kindOf.get(o.wallId as string) ?? 'new', ...o }));
    // Scanned walls were measured, captured ones partly so.
    if (Array.isArray(raw.walls) && raw.walls.every(isRecord)) raw.walls = walls.map((w) => ({
      evidence: w.source === 'scan' ? 'measured' : w.source === 'capture' ? 'partial' : 'manual',
      ...w,
    }));
    raw.version = 2;
  }
  if (raw.version === 2 && raw.format === 'basement-planner') {
    raw.fixtures = [
      ...z.array(MarkerSchema).parse(raw.markers ?? []).map(markerFixture),
      ...z.array(WallItemSchema).parse(raw.wallItems ?? []).map(rectFixture),
      ...z.array(SoffitSchema).parse(raw.soffits ?? []).map(soffitFixture),
      ...z.array(ObstacleSchema).parse(raw.obstacles ?? []).map((o) =>
        boxFixture({ ...o, kind: 'real', category: o.label || 'object' }, o.poly, 0, o.height)),
      ...z.array(BoxSchema).parse(raw.boxes ?? []).map((b) =>
        boxFixture({ ...b, kind: 'new', source: 'manual', category: 'box' }, b.poly, b.z0, b.z1 - b.z0)),
    ];
    raw.version = PLAN_VERSION;
  }
  return raw;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Validate an unknown JSON value as a plan. Throws a readable error on failure. */
export function parsePlan(json: unknown): Plan {
  json = migratePlan(json);
  const version = json && typeof json === 'object' ? (json as { version?: unknown }).version : undefined;
  if (typeof version === 'number' && version !== PLAN_VERSION) throw new Error(`That plan was saved in an unsupported Basement Planner format (${version}); this version only opens format ${PLAN_VERSION}.`);
  const result = PlanSchema.safeParse(json);
  if (!result.success) {
    const first = result.error.issues[0];
    throw new Error(
      `Not a valid plan file: ${first?.path.join('.') || '(root)'} ${first?.message ?? ''}`.trim(),
    );
  }
  const plan = result.data;
  // Referential integrity: drop dangling walls/openings rather than crash.
  const nodeIds = new Set(plan.nodes.map((n) => n.id));
  plan.walls = plan.walls.filter((w) => nodeIds.has(w.a) && nodeIds.has(w.b) && w.a !== w.b);
  const wallIds = new Set(plan.walls.map((w) => w.id));
  plan.openings = plan.openings.filter((o) => wallIds.has(o.wallId));
  plan.cutouts = plan.cutouts.filter((c) => wallIds.has(c.wallId));
  plan.fixtures = plan.fixtures.filter((f) => f.shape !== 'rect' || wallIds.has(f.attachment.wallId));
  for (const f of plan.fixtures) {
    if (f.shape === 'point' && f.attachment.kind === 'wall' && !wallIds.has(f.attachment.wallId)) f.attachment = { kind: 'floor' };
  }
  plan.constraints = plan.constraints.filter((c) => wallIds.has(c.a) && (c.b === null || wallIds.has(c.b)));
  if (!plan.levels.length) plan.levels.push({ id: DEFAULT_LEVEL, name: 'Basement', elevation: 0 });
  return plan;
}

let idCounter = 0;
export function newId(prefix: string): string {
  idCounter = (idCounter + 1) % 1e6;
  return `${prefix}_${Date.now().toString(36)}${idCounter.toString(36)}${Math.random()
    .toString(36)
    .slice(2, 6)}`;
}
