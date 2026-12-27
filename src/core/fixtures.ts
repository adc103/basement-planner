import { EditBlocked } from './blocked.js';
import {
  FixtureSchema,
  MARKER_TYPES,
  type Fixture,
  type Marker,
  type Plan,
  type Soffit,
  type WallItem,
} from './plan.js';

export const OBJECT_GROUPS = ['electrical', 'mechanical', 'structure', 'furnishings'] as const;
export type ObjectGroup = (typeof OBJECT_GROUPS)[number];

type Dimensions = { width: number; depth: number; height: number | 'joists' };
type PresetBase = { id: string; group: ObjectGroup; label: string; assetId?: string };
export type ObjectPreset = PresetBase &
  (
    | {
        shape: 'point';
        category: Marker['type'];
        surface: 'wall' | 'ceiling' | 'floor' | 'floor-or-wall';
        elevation: number | 'joists' | 'hit';
      }
    | { shape: 'rect'; category: string; dimensions: Dimensions; elevation: number | 'aim' }
    | { shape: 'box'; category: string; dimensions: Dimensions }
    | { shape: 'soffit'; category: 'soffit' }
  );

export const OBJECT_PRESETS = [
  {
    id: 'outlet',
    group: 'electrical',
    label: 'Outlet',
    shape: 'point',
    category: 'outlet',
    surface: 'wall',
    elevation: 12,
  },
  {
    id: 'switch',
    group: 'electrical',
    label: 'Switch',
    shape: 'point',
    category: 'switch',
    surface: 'wall',
    elevation: 48,
  },
  {
    id: 'light',
    group: 'electrical',
    label: 'Light',
    shape: 'point',
    category: 'light',
    surface: 'ceiling',
    elevation: 'joists',
  },
  {
    id: 'panel',
    assetId: 'panel',
    group: 'electrical',
    label: 'Panel',
    shape: 'rect',
    category: 'panel',
    dimensions: { width: 16, depth: 1, height: 30 },
    elevation: 42,
  },
  {
    id: 'furnace',
    assetId: 'furnace',
    group: 'mechanical',
    label: 'Furnace',
    shape: 'box',
    category: 'furnace',
    dimensions: { width: 24, depth: 28, height: 60 },
  },
  {
    id: 'water-heater',
    assetId: 'water-heater',
    group: 'mechanical',
    label: 'Water heater',
    shape: 'box',
    category: 'water-heater',
    dimensions: { width: 22, depth: 22, height: 60 },
  },
  {
    id: 'drain',
    group: 'mechanical',
    label: 'Drain',
    shape: 'point',
    category: 'drain',
    surface: 'floor',
    elevation: 0,
  },
  {
    id: 'pipe',
    group: 'mechanical',
    label: 'Pipe',
    shape: 'point',
    category: 'pipe',
    surface: 'floor-or-wall',
    elevation: 'hit',
  },
  {
    id: 'post',
    assetId: 'post',
    group: 'structure',
    label: 'Post',
    shape: 'box',
    category: 'post',
    dimensions: { width: 6, depth: 6, height: 'joists' },
  },
  { id: 'soffit', group: 'structure', label: 'Soffit', shape: 'soffit', category: 'soffit' },
  {
    id: 'wall-frame',
    assetId: 'wall-frame',
    group: 'furnishings',
    label: 'Wall frame / TV',
    shape: 'rect',
    category: 'wall art',
    dimensions: { width: 36, depth: 1, height: 24 },
    elevation: 'aim',
  },
  {
    id: 'couch',
    assetId: 'couch',
    group: 'furnishings',
    label: 'Couch',
    shape: 'box',
    category: 'couch',
    dimensions: { width: 84, depth: 36, height: 34 },
  },
  {
    id: 'table',
    assetId: 'table',
    group: 'furnishings',
    label: 'Table / Desk',
    shape: 'box',
    category: 'table',
    dimensions: { width: 60, depth: 30, height: 30 },
  },
  {
    id: 'storage',
    assetId: 'storage',
    group: 'furnishings',
    label: 'Storage',
    shape: 'box',
    category: 'storage',
    dimensions: { width: 36, depth: 18, height: 36 },
  },
  {
    id: 'custom-box',
    group: 'furnishings',
    label: 'Custom box',
    shape: 'box',
    category: 'box',
    dimensions: { width: 24, depth: 24, height: 24 },
  },
] as const satisfies readonly ObjectPreset[];

const PRESETS_BY_ID = new Map<string, ObjectPreset>(OBJECT_PRESETS.map((preset) => [preset.id, preset]));

export function objectPreset(id?: string | null): ObjectPreset | undefined {
  return PRESETS_BY_ID.get(id ?? '');
}

export function objectPresetDimensions(
  settings: Plan['settings'],
  preset: Extract<ObjectPreset, { shape: 'rect' | 'box' }>,
) {
  const { width, depth, height } = preset.dimensions;
  return { width, depth, height: height === 'joists' ? (settings.joistHeight ?? settings.wallHeight) : height };
}

const RECTANGLE = [
  { x: -0.5, y: -0.5 },
  { x: 0.5, y: -0.5 },
  { x: 0.5, y: 0.5 },
  { x: -0.5, y: 0.5 },
];

export function fixtureFootprint(plan: Plan, f: Fixture) {
  let x = f.x,
    y = f.y,
    yaw = f.shape === 'box' ? f.yaw : 0;
  if (f.shape === 'rect') {
    const wall = plan.walls.find((w) => w.id === f.attachment.wallId);
    const a = plan.nodes.find((n) => n.id === wall?.a);
    const b = plan.nodes.find((n) => n.id === wall?.b);
    if (!wall || !a || !b) return [];
    yaw = Math.atan2(b.y - a.y, b.x - a.x);
    const face = ((wall.thickness + f.depth) / 2) * f.attachment.side;
    x = a.x + f.attachment.offset * Math.cos(yaw) - face * Math.sin(yaw);
    y = a.y + f.attachment.offset * Math.sin(yaw) + face * Math.cos(yaw);
  }
  return boxFootprint({ x, y }, f.width, f.depth, yaw);
}

export function boxFootprint({ x, y }: { x: number; y: number }, width: number, depth: number, yaw: number) {
  const c = Math.cos(yaw),
    s = Math.sin(yaw);
  return RECTANGLE.map((p) => ({
    x: x + p.x * width * c - p.y * depth * s,
    y: y + p.x * width * s + p.y * depth * c,
  }));
}

export function fixtureTop(plan: Plan, f: Fixture): number {
  return f.shape === 'box' && f.toJoists && plan.settings.joistHeight !== null
    ? Math.max(f.z + 1, plan.settings.joistHeight)
    : f.z + f.height;
}

export function fixtureMarkers(plan: Plan): Marker[] {
  return plan.fixtures.flatMap((f) =>
    f.shape === 'point'
      ? [
          {
            id: f.id,
            type: MARKER_TYPES.find((type) => type === f.category) ?? 'post',
            x: f.x,
            y: f.y,
            z: f.z,
            wallId: f.attachment.kind === 'wall' ? f.attachment.wallId : null,
            note: f.label,
            locked: f.locked,
          },
        ]
      : [],
  );
}

export function fixtureSoffits(plan: Plan): Soffit[] {
  return plan.fixtures.flatMap((f) =>
    f.shape === 'box' && f.category === 'soffit'
      ? [
          {
            id: f.id,
            bottom: f.z,
            width: f.depth,
            a: null,
            b: null,
            poly: fixtureFootprint(plan, f),
            locked: f.locked,
          },
        ]
      : [],
  );
}

export function fixtureWallItems(plan: Plan): WallItem[] {
  return plan.fixtures.flatMap((f) =>
    f.shape === 'rect'
      ? [
          {
            id: f.id,
            label: f.label,
            wallId: f.attachment.wallId,
            side: f.attachment.side,
            source: f.source,
            u0: f.attachment.offset - f.width / 2,
            u1: f.attachment.offset + f.width / 2,
            v0: f.z,
            v1: f.z + f.height,
          },
        ]
      : [],
  );
}

export function fixtureBoxes(plan: Plan) {
  return plan.fixtures.flatMap((f) =>
    f.shape === 'box' && f.category !== 'soffit'
      ? [
          {
            ...f,
            poly: fixtureFootprint(plan, f),
            z0: f.z,
            z1: fixtureTop(plan, f),
          },
        ]
      : [],
  );
}

export function validateFixture(plan: Plan, input: unknown): Fixture {
  const f = FixtureSchema.parse(input);
  if (f.attachment.kind === 'wall') {
    const attachment = f.attachment;
    const wall = plan.walls.find((w) => w.id === attachment.wallId);
    const a = plan.nodes.find((n) => n.id === wall?.a);
    const b = plan.nodes.find((n) => n.id === wall?.b);
    if (!wall || !a || !b || wall.demolish) throw new EditBlocked('Choose a wall that is staying for this fixture.');
    if (
      f.shape === 'rect' &&
      (attachment.offset - f.width / 2 < 0 ||
        attachment.offset + f.width / 2 > Math.hypot(b.x - a.x, b.y - a.y) ||
        f.z < 0 ||
        f.z + f.height > wall.height)
    )
      throw new EditBlocked('That rectangle does not fit on the wall.');
  }
  return f;
}
