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

/** The picker's tabs, in order. "Yours" holds the models Ask AI made for this plan. */
export const OBJECT_GROUPS = ['living', 'bedroom', 'bath', 'kitchen', 'utility', 'electrical', 'structure', 'yours'] as const;
export type ObjectGroup = (typeof OBJECT_GROUPS)[number];
/** Buttons in the picker: the most a tab holds. */
export const OBJECT_SLOTS = 12;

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

/** A floor item drawn with the built-in model of the same ID, at that model's size unless told otherwise. */
const floorItem = (group: ObjectGroup, id: string, label: string, width: number, depth: number, height: number | 'joists', category = id): ObjectPreset =>
  ({ id, assetId: id, group, label, shape: 'box', category, dimensions: { width, depth, height } });
const wallItem = (group: ObjectGroup, id: string, label: string, width: number, depth: number, height: number, elevation: number | 'aim', category = id): ObjectPreset =>
  ({ id, assetId: id, group, label, shape: 'rect', category, dimensions: { width, depth, height }, elevation });
const pin = (group: ObjectGroup, id: Marker['type'], label: string, surface: 'wall' | 'ceiling' | 'floor' | 'floor-or-wall', elevation: number | 'joists' | 'hit'): ObjectPreset =>
  ({ id, group, label, shape: 'point', category: id, surface, elevation });

export const OBJECT_PRESETS: readonly ObjectPreset[] = [
  floorItem('living', 'couch', 'Couch', 84, 36, 34),
  floorItem('living', 'sectional', 'Sectional', 108, 84, 34, 'couch'),
  floorItem('living', 'armchair', 'Armchair', 34, 34, 34, 'chair'),
  floorItem('living', 'coffee-table', 'Coffee table', 48, 24, 18, 'table'),
  floorItem('living', 'tv-stand', 'TV stand', 60, 16, 22, 'storage'),
  wallItem('living', 'tv', 'TV', 57, 2.5, 33, 30, 'screen'),
  floorItem('living', 'bookshelf', 'Bookshelf', 36, 12, 72, 'storage'),
  wallItem('living', 'wall-frame', 'Wall art', 36, 1, 24, 'aim', 'wall art'),
  floorItem('living', 'pool-table', 'Pool table', 100, 56, 32),
  floorItem('living', 'treadmill', 'Treadmill', 34, 74, 56),
  floorItem('bedroom', 'bed-queen', 'Queen bed', 64, 84, 44, 'bed'),
  floorItem('bedroom', 'bed-twin', 'Twin bed', 42, 79, 44, 'bed'),
  floorItem('bedroom', 'nightstand', 'Nightstand', 22, 18, 26),
  floorItem('bedroom', 'dresser', 'Dresser', 60, 18, 34),
  floorItem('bedroom', 'wardrobe', 'Wardrobe', 40, 24, 80),
  floorItem('bedroom', 'desk', 'Desk', 55, 28, 30),
  floorItem('bedroom', 'desk-chair', 'Desk chair', 26, 26, 38, 'chair'),
  floorItem('bath', 'vanity', 'Vanity', 36, 21, 42),
  floorItem('bath', 'vanity-double', 'Wide vanity', 60, 21, 42, 'vanity'),
  floorItem('bath', 'toilet', 'Toilet', 19, 28, 30),
  floorItem('bath', 'tub', 'Bathtub', 60, 30, 24),
  floorItem('bath', 'shower', 'Shower', 48, 36, 80),
  wallItem('bath', 'mirror', 'Mirror', 30, 1, 36, 40),
  floorItem('bath', 'linen-tower', 'Tall cabinet', 18, 16, 80, 'storage'),
  floorItem('kitchen', 'island', 'Island', 72, 36, 36),
  floorItem('kitchen', 'base-cabinet', 'Cabinet', 36, 25, 36, 'cabinet'),
  floorItem('kitchen', 'sink-cabinet', 'Sink', 36, 25, 44, 'sink'),
  wallItem('kitchen', 'wall-cabinet', 'Wall cabinet', 36, 13, 30, 54, 'cabinet'),
  floorItem('kitchen', 'fridge', 'Fridge', 36, 30, 70),
  floorItem('kitchen', 'stove', 'Stove', 30, 27, 40),
  floorItem('kitchen', 'table', 'Table', 60, 30, 30),
  floorItem('kitchen', 'chair', 'Chair', 18, 20, 34),
  floorItem('kitchen', 'bar-stool', 'Bar stool', 17, 18, 38, 'chair'),
  floorItem('utility', 'washer', 'Washer', 27, 30, 39),
  floorItem('utility', 'dryer', 'Dryer', 27, 30, 39),
  floorItem('utility', 'utility-sink', 'Utility sink', 24, 24, 42, 'sink'),
  floorItem('utility', 'shelving', 'Shelves', 48, 18, 72, 'storage'),
  floorItem('utility', 'storage', 'Storage', 36, 18, 36),
  floorItem('utility', 'workbench', 'Workbench', 60, 24, 36, 'table'),
  floorItem('utility', 'furnace', 'Furnace', 24, 28, 60),
  floorItem('utility', 'water-heater', 'Water heater', 22, 22, 60),
  pin('utility', 'drain', 'Drain', 'floor', 0),
  pin('utility', 'pipe', 'Pipe', 'floor-or-wall', 'hit'),
  pin('electrical', 'outlet', 'Outlet', 'wall', 12),
  pin('electrical', 'switch', 'Switch', 'wall', 48),
  pin('electrical', 'light', 'Light', 'ceiling', 'joists'),
  wallItem('electrical', 'panel', 'Panel', 16, 1, 30, 42),
  floorItem('structure', 'stairs', 'Stairs', 36, 130, 'joists'),
  floorItem('structure', 'post', 'Post', 6, 6, 'joists'),
  { id: 'soffit', group: 'structure', label: 'Soffit', shape: 'soffit', category: 'soffit' },
  { id: 'custom-box', group: 'structure', label: 'Plain box', shape: 'box', category: 'box', dimensions: { width: 24, depth: 24, height: 24 } },
];

const PRESETS_BY_ID = new Map<string, ObjectPreset>(OBJECT_PRESETS.map((preset) => [preset.id, preset]));

const OWN = 'yours:';
let own: { models?: Plan['models']; fixtures?: Plan['fixtures']; presets: ObjectPreset[] } = { presets: [] };
/**
 * The models Ask AI made for this plan, newest first, as things to place. One stays here after you delete the
 * item it was made for. The same preset object is kept until its model or name changes.
 */
export function ownPresets(plan: Pick<Plan, 'models' | 'fixtures'>): readonly ObjectPreset[] {
  if (own.models === plan.models && own.fixtures === plan.fixtures) return own.presets;
  const before = new Map(own.presets.map((p) => [p.id, p]));
  const presets = Object.keys(plan.models).reverse().slice(0, OBJECT_SLOTS).map((modelId): ObjectPreset => {
    const used = plan.fixtures.find((f) => f.assetId === modelId);
    const [width, depth, height] = plan.models[modelId]!.bounds;
    const words = modelId.replace(/[-_]+/g, ' ').trim();
    const base = { id: OWN + modelId, assetId: modelId, group: 'yours' as const, label: (used?.label || words[0]!.toUpperCase() + words.slice(1)).slice(0, 24), category: used?.category ?? words };
    const next: ObjectPreset = used?.shape === 'rect'
      ? { ...base, shape: 'rect', dimensions: { width, depth, height }, elevation: used.z }
      : { ...base, shape: 'box', dimensions: { width, depth, height } };
    const old = before.get(next.id);
    return old && JSON.stringify(old) === JSON.stringify(next) ? old : next;
  });
  own = { models: plan.models, fixtures: plan.fixtures, presets };
  return presets;
}

/** What to place, by ID: a built-in item, or one of yours as last listed by `ownPresets`. */
export function objectPreset(id?: string | null): ObjectPreset | undefined {
  return PRESETS_BY_ID.get(id ?? '') ?? own.presets.find((p) => p.id === id);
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
