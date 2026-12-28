import type { CustomMaterial } from './materials.js';
import { resolveFixtureModel } from './builtinModels.js';
import { isScriptModel, type ProceduralModel } from './proceduralModel.js';
import { fixtureFootprint, objectPreset } from './fixtures.js';
import { fixtureMaterialIds, type CeilingType, type Finish, type Fixture, type Plan, type Room } from './plan.js';

/**
 * The finishes you can pick from, for floors and walls. They are the same kind of thing Ask AI makes
 * (a CustomMaterial in plan.materials), so one picker shows both. A plan holds only the ones it uses.
 */
export interface Look {
  id: string;
  material: CustomMaterial;
}
export interface LookGroup {
  id: string;
  label: string;
  looks: Look[];
}

const LIBRARY = 'look-';
const TURNED = '-turned';

type Style = Partial<Omit<CustomMaterial, 'name' | 'baseColor'>>;
const make = (style: Style) => (id: string, name: string, baseColor: string, secondaryColor?: string, more: Style = {}): Look => ({
  id: LIBRARY + id,
  material: {
    name, baseColor, pattern: 'solid', tileWidthIn: 24, tileHeightIn: 24, rotationDeg: 0, roughness: 0.75, metalness: 0,
    bumpStrength: 0.35, ...style, ...(secondaryColor ? { secondaryColor } : {}), ...more,
  },
});
const plank = make({ pattern: 'plank', tileWidthIn: 7, tileHeightIn: 48, roughness: 0.6 });
const tile = make({ pattern: 'tile', tileWidthIn: 12, tileHeightIn: 24, roughness: 0.35, bumpStrength: 0.25, groutColor: '#b9b6b0' });
const stone = make({ pattern: 'stone', tileWidthIn: 12, tileHeightIn: 12, roughness: 0.6 });
const carpet = make({ pattern: 'carpet', roughness: 1, bumpStrength: 0.9 });
const concrete = make({ pattern: 'concrete', tileWidthIn: 36, tileHeightIn: 36, roughness: 0.7 });
const epoxy = make({ pattern: 'solid', roughness: 0.15, bumpStrength: 0.05 });
const paint = make({ pattern: 'drywall', roughness: 0.9, bumpStrength: 0.15 });
const brick = make({ pattern: 'brick', tileWidthIn: 8, tileHeightIn: 2.67, roughness: 0.9, bumpStrength: 0.8, groutColor: '#b5aca1' });

export const FLOOR_LOOKS: LookGroup[] = [
  { id: 'wood', label: 'Wood', looks: [
    plank('oak', 'Natural oak', '#c9a477', '#a67c50'),
    plank('light-oak', 'Light oak', '#dcc7a5', '#bfa27a'),
    plank('honey', 'Honey oak', '#bd8347', '#925b29'),
    plank('walnut', 'Walnut', '#7d583d', '#533824'),
    plank('espresso', 'Espresso oak', '#4c3a2f', '#2f231c'),
    plank('gray-wash', 'Gray wash oak', '#aaa59d', '#827c74'),
  ] },
  { id: 'tile', label: 'Tile', looks: [
    tile('white-tile', 'White tile', '#eeece7', '#dedbd4'),
    tile('gray-tile', 'Gray tile', '#c4c5c4', '#aeb0b0', { groutColor: '#8f9090' }),
    tile('charcoal-tile', 'Charcoal tile', '#4b4d50', '#3b3d40', { groutColor: '#2a2b2d' }),
    stone('travertine', 'Travertine', '#d6c4a6', '#bba280', { groutColor: '#a89270', tileWidthIn: 18, tileHeightIn: 18 }),
    stone('slate', 'Slate', '#5e6669', '#454c50', { groutColor: '#33383a' }),
    stone('terracotta', 'Terracotta', '#b96a48', '#96502f', { groutColor: '#cdb9a3' }),
  ] },
  { id: 'carpet', label: 'Carpet', looks: [
    carpet('cream-carpet', 'Cream carpet', '#e2d8c6', '#cbbfa9'),
    carpet('oatmeal-carpet', 'Oatmeal carpet', '#c4b49b', '#a8967b'),
    carpet('gray-carpet', 'Gray carpet', '#b5b4b1', '#989793'),
    carpet('charcoal-carpet', 'Charcoal carpet', '#55565a', '#3e3f43'),
    carpet('navy-carpet', 'Navy carpet', '#364663', '#263349'),
    carpet('sage-carpet', 'Sage carpet', '#97a287', '#7a866b'),
  ] },
  { id: 'smooth', label: 'Concrete', looks: [
    concrete('concrete', 'Concrete', '#aeaca7', '#928f89'),
    concrete('dark-concrete', 'Dark concrete', '#74736f', '#5b5a57'),
    concrete('brown-concrete', 'Stained brown', '#8a6a4e', '#694e37', { roughness: 0.35 }),
    epoxy('gray-epoxy', 'Gray epoxy', '#a3aab0', '#959ca3'),
    epoxy('white-epoxy', 'White epoxy', '#e4e6e6', '#d8dbdb'),
    epoxy('blue-epoxy', 'Blue epoxy', '#6f8ba4', '#637f98'),
  ] },
];

export const WALL_LOOKS: LookGroup[] = [
  { id: 'paint', label: 'Paint', looks: [
    paint('white-paint', 'White', '#f2f1ed'),
    paint('warm-paint', 'Warm white', '#ece4d4'),
    paint('greige-paint', 'Greige', '#cbc2b4'),
    paint('gray-paint', 'Gray', '#b4b7b8'),
    paint('charcoal-paint', 'Charcoal', '#46494d'),
    paint('black-paint', 'Black', '#1f2022'),
    paint('sage-paint', 'Sage', '#a3ae95'),
    paint('blue-paint', 'Dusty blue', '#8fa5b5'),
    paint('navy-paint', 'Navy', '#2f3f58'),
  ] },
  { id: 'panel', label: 'Wood', looks: [
    make({ pattern: 'plank', tileWidthIn: 6, tileHeightIn: 120, rotationDeg: 90, roughness: 0.6 })('shiplap', 'White shiplap', '#efeee9', '#e6e4de', { groutColor: '#a9a69f' }),
    plank('oak-panel', 'Oak', '#c9a477', '#a67c50', { tileWidthIn: 5, tileHeightIn: 96 }),
    plank('walnut-panel', 'Walnut', '#7d583d', '#533824', { tileWidthIn: 5, tileHeightIn: 96 }),
    plank('barnwood', 'Barnwood', '#8d8175', '#5f554b', { rotationDeg: 90, tileWidthIn: 6, tileHeightIn: 72, roughness: 0.95 }),
    plank('black-panel', 'Black wood', '#35322f', '#23211f', { tileWidthIn: 5, tileHeightIn: 96 }),
    plank('green-panel', 'Green panel', '#5d6d5b', '#516050', { tileWidthIn: 5, tileHeightIn: 96 }),
  ] },
  { id: 'masonry', label: 'Tile, brick', looks: [
    brick('subway', 'Subway tile', '#f2f1ec', '#e7e5df', { tileWidthIn: 6, tileHeightIn: 3, roughness: 0.2, bumpStrength: 0.35, groutColor: '#c2bfb8' }),
    tile('large-white', 'White tile', '#eeece7', '#e2dfd8', { tileWidthIn: 24, tileHeightIn: 12 }),
    brick('green-subway', 'Green tile', '#5f7c6c', '#4e6a5b', { tileWidthIn: 6, tileHeightIn: 3, roughness: 0.2, groutColor: '#c9cdc6' }),
    brick('red-brick', 'Red brick', '#a1553f', '#7d3d2d'),
    brick('white-brick', 'White brick', '#e6e2da', '#d2ccc1', { groutColor: '#cfcac0' }),
    stone('gray-stone', 'Gray stone', '#8b8a86', '#696864', { tileWidthIn: 16, tileHeightIn: 8, groutColor: '#575651', bumpStrength: 0.9 }),
  ] },
];

const wallGroup = (id: string) => WALL_LOOKS.find((g) => g.id === id)!;
const panel = make({ pattern: 'tile', roughness: 0.95, bumpStrength: 0.4, groutColor: '#8f8e8a' });
/** What a drop ceiling's panels can be. */
const PANELS: LookGroup = { id: 'panels', label: 'Panels', looks: [
  panel('white-panel', 'White panels', '#f1f0ec', '#e6e4df'),
  panel('long-panel', 'Long white', '#f1f0ec', '#e6e4df', { tileWidthIn: 24, tileHeightIn: 48 }),
  panel('black-panels', 'Black panels', '#2b2c2e', '#222325', { groutColor: '#6a6c6f' }),
  panel('gray-panels', 'Gray panels', '#8f9192', '#7f8182', { groutColor: '#4c4e50' }),
  panel('oak-panels', 'Oak panels', '#c9a477', '#b98f5f', { groutColor: '#6d4f30' }),
  panel('walnut-panels', 'Walnut panels', '#7d583d', '#66462f', { groutColor: '#33231a' }),
] };
/** Bare joists can only be painted; drywall also takes boards. */
export const CEILING_LOOKS: Record<CeilingType, LookGroup[]> = {
  open: [wallGroup('paint')],
  drywall: [wallGroup('paint'), wallGroup('panel')],
  drop: [PANELS],
};

// Wide boards, so a tabletop is a few of them and a cabinet door is one.
const board = make({ pattern: 'plank', tileWidthIn: 30, tileHeightIn: 96, rotationDeg: 90, roughness: 0.5, bumpStrength: 0.2 });
const slab = make({ pattern: 'concrete', tileWidthIn: 40, tileHeightIn: 40, roughness: 0.25, bumpStrength: 0.02 });
const cloth = make({ pattern: 'fabric', roughness: 0.95, bumpStrength: 0.6 });
const hide = make({ pattern: 'solid', roughness: 0.45, bumpStrength: 0.2 });
const metal = make({ pattern: 'solid', roughness: 0.3, metalness: 0.7, bumpStrength: 0 });
const GOODS: Record<'wood' | 'stone' | 'fabric' | 'metal', LookGroup> = {
  wood: { id: 'boards', label: 'Wood', looks: [
    board('wood-oak', 'Oak', '#c9a477', '#a67c50'),
    board('wood-light', 'Light oak', '#dcc7a5', '#bfa27a'),
    board('wood-walnut', 'Walnut', '#7d583d', '#533824'),
    board('wood-cherry', 'Cherry', '#9b5a3c', '#7a4028'),
    board('wood-espresso', 'Espresso', '#4c3a2f', '#2f231c'),
    board('wood-black', 'Black wood', '#35322f', '#23211f'),
    board('butcher', 'Butcher block', '#c69a66', '#9b6d3d', { tileWidthIn: 1.75, tileHeightIn: 30 }),
  ] },
  stone: { id: 'stone', label: 'Stone', looks: [
    slab('white-quartz', 'White quartz', '#efede9', '#e0ddd7'),
    slab('marble', 'Marble', '#f1efeb', '#b3b1ad'),
    slab('gray-quartz', 'Gray quartz', '#b9b8b4', '#9f9e9b'),
    slab('sand-quartz', 'Sand quartz', '#d8cbb6', '#c2b196'),
    slab('soapstone', 'Soapstone', '#4d5557', '#394042'),
    slab('black-granite', 'Black granite', '#242528', '#45484d'),
  ] },
  fabric: { id: 'cloth', label: 'Fabric', looks: [
    cloth('linen', 'Linen', '#d9d0bf', '#c4b9a4'),
    cloth('gray-cloth', 'Gray', '#9a9b9a', '#838584'),
    cloth('charcoal-cloth', 'Charcoal', '#4a4d51', '#393c40'),
    cloth('navy-cloth', 'Navy', '#33445f', '#25334a'),
    cloth('green-cloth', 'Forest', '#4b5f4c', '#3a4b3b'),
    cloth('rust-cloth', 'Rust', '#a45b3a', '#87482c'),
    hide('brown-leather', 'Brown hide', '#6f4732'),
    hide('tan-leather', 'Tan leather', '#a8754c'),
    hide('black-leather', 'Black leather', '#232224'),
  ] },
  metal: { id: 'metal', label: 'Metal', looks: [
    metal('steel', 'Brushed steel', '#c2c7ca'),
    metal('chrome', 'Chrome', '#dfe3e5', undefined, { roughness: 0.08 }),
    metal('brass', 'Brass', '#c69c55'),
    metal('bronze', 'Bronze', '#6b4d38'),
    metal('black-metal', 'Black metal', '#2a2c2e', undefined, { metalness: 0.3, roughness: 0.5 }),
  ] },
};
/** What a part of a piece of furniture can be covered in. */
export const goodsLooks = (cloth: boolean): LookGroup[] =>
  cloth ? [GOODS.fabric, wallGroup('paint')] : [wallGroup('paint'), GOODS.wood, GOODS.stone, GOODS.metal];

/** What a door can be. */
export const DOOR_LOOKS: LookGroup[] = [wallGroup('paint'), GOODS.wood];

const ALL = new Map([...FLOOR_LOOKS, ...WALL_LOOKS, PANELS, ...Object.values(GOODS)].flatMap((g) => g.looks).map((l) => [l.id, l.material]));

export const isLibraryLook = (id: string): boolean => id.startsWith(LIBRARY);

/** How shiny a furniture finish is, as three plain choices. */
export const SHINES = { matte: 0.85, satin: 0.35, polished: 0.07 } as const;
export type Shine = keyof typeof SHINES;
export const shineOf = (m: Pick<CustomMaterial, 'roughness'>): Shine => (m.roughness >= 0.6 ? 'matte' : m.roughness >= 0.18 ? 'satin' : 'polished');

/** A library ID is its finish, then whether it is turned, then how shiny when that was chosen. */
function split(id: string): { base: string; turned: string; shine?: Shine } {
  const [, base, turned = '', shine] = /^(.+?)(-turned)?(?:-(matte|satin|polished))?$/.exec(id)!;
  return { base: base!, turned, shine: shine as Shine | undefined };
}
const join = (base: string, turned: string, shine?: Shine): string => base + turned + (shine ? '-' + shine : '');
/** A library finish by ID, including the same one turned a quarter or made shinier. */
export function libraryLook(id: string): CustomMaterial | undefined {
  const { base, turned, shine } = split(id), m = ALL.get(base);
  if (!m || (!turned && !shine)) return m;
  return { ...m, ...(turned ? { rotationDeg: (m.rotationDeg + 90) % 180 } : {}), ...(shine ? { roughness: SHINES[shine] } : {}) };
}
export function turnedLook(id: string): string {
  const { base, turned, shine } = split(id);
  return join(base, turned ? '' : TURNED, shine);
}
export function shinedLook(id: string, shine: Shine): string {
  const { base, turned } = split(id);
  return join(base, turned, shine);
}
export const baseLook = (id: string): string => (isLibraryLook(id) ? split(id).base : id);
/** Whether turning it changes anything you can see. */
export const canTurn = (m: CustomMaterial): boolean => ['plank', 'tile', 'brick', 'stone'].includes(m.pattern);

/** A kind of floor with no exact finish chosen (older plans, or "vinyl plank" from Ask AI) looks like this. */
const KIND_LOOK: Record<Exclude<Finish, 'none'>, string> = {
  lvp: 'look-oak', tile: 'look-gray-tile', carpet: 'look-oatmeal-carpet', concrete: 'look-concrete', epoxy: 'look-gray-epoxy',
};
/** The kind of flooring a finish is, for areas and shopping. */
export function floorKind(m: CustomMaterial): Finish {
  switch (m.pattern) {
    case 'plank': return 'lvp';
    case 'tile': case 'brick': case 'stone': return 'tile';
    case 'carpet': case 'fabric': return 'carpet';
    case 'concrete': return 'concrete';
    default: return 'epoxy';
  }
}

export interface FloorChoice { finish: Finish; materialId?: string }
/** What a floor is drawn with and called; undefined when it is left unfinished. */
export function floorLook(plan: Pick<Plan, 'materials'>, floor: FloorChoice): Look | undefined {
  const { materialId } = floor;
  const own = materialId ? plan.materials[materialId] ?? libraryLook(materialId) : undefined;
  if (own) return { id: materialId!, material: own };
  return floor.finish === 'none' ? undefined : { id: KIND_LOOK[floor.finish], material: libraryLook(KIND_LOOK[floor.finish])! };
}

/** The finishes made with Ask AI in this plan. */
export const ownLooks = (plan: Plan): Look[] =>
  Object.entries(plan.materials).filter(([id]) => !isLibraryLook(id)).map(([id, material]) => ({ id, material }));

/** Make sure the plan holds a finish it is about to use. False when there is no such finish. */
function hold(plan: Plan, id: string): boolean {
  if (Object.hasOwn(plan.materials, id)) return true;
  const material = libraryLook(id);
  if (!material) return false;
  plan.materials[id] = { ...material };
  return true;
}
/** Library finishes nothing uses any more are dropped; ones made with Ask AI stay. */
function prune(plan: Plan): void {
  const used = new Set<string | undefined>([plan.settings.defaultFloorMaterialId,
    ...plan.rooms.flatMap((r) => [r.floorMaterialId, r.ceilingMaterialId]),
    ...plan.walls.map((w) => w.materialId), ...plan.openings.map((o) => o.materialId), ...plan.fixtures.flatMap(fixtureMaterialIds)]);
  for (const id of Object.keys(plan.materials)) if (isLibraryLook(id) && !used.has(id)) delete plan.materials[id];
}

/** Every room, for a floor finish. */
export const WHOLE_FLOOR = 'all';
/** Put a finish on one room's floor or on every floor; null takes it off (a room then follows the whole floor). */
export function setFloorLook(plan: Plan, target: string, id: string | null): void {
  if (id !== null && !hold(plan, id)) return;
  const finish = id === null ? 'none' : floorKind(plan.materials[id]!);
  if (target === WHOLE_FLOOR) {
    plan.settings.defaultFloorFinish = finish;
    if (id) plan.settings.defaultFloorMaterialId = id;
    else delete plan.settings.defaultFloorMaterialId;
  }
  for (const room of plan.rooms) {
    if (room.locked || (target !== WHOLE_FLOOR && room.id !== target)) continue;
    // Rooms follow the whole floor, so a later change to it reaches them too.
    room.finish = target === WHOLE_FLOOR ? 'none' : finish;
    if (id && target !== WHOLE_FLOOR) room.floorMaterialId = id;
    else delete room.floorMaterialId;
  }
  prune(plan);
}
/** Put a finish on one wall, or on every planned wall; null leaves it bare. */
export function setWallLook(plan: Plan, target: string | null, id: string | null): void {
  if (id !== null && !hold(plan, id)) return;
  for (const wall of plan.walls) {
    if (wall.locked || wall.demolish || (target === null ? wall.kind !== 'new' : wall.id !== target)) continue;
    if (id) wall.materialId = id;
    else delete wall.materialId;
    wall.paint = null;
  }
  prune(plan);
}

/** Put a finish on one door, or on every planned one; null leaves it white. */
export function setDoorLook(plan: Plan, target: string | null, id: string | null): void {
  if (id !== null && !hold(plan, id)) return;
  for (const o of plan.openings) {
    if (o.type !== 'door' || o.locked || (target === null ? o.kind !== 'new' : o.id !== target)) continue;
    if (id) o.materialId = id;
    else delete o.materialId;
  }
  prune(plan);
}

/** A paint color saved before ceilings had finishes, as the finish it matches. */
const OLD_PAINT = { black: 'look-black-paint', white: 'look-white-paint', gray: 'look-gray-paint' } as const;
export function ceilingLook(plan: Pick<Plan, 'materials'>, room?: Pick<Room, 'ceilingMaterialId' | 'ceilingPaint'>): Look | undefined {
  const id = room?.ceilingMaterialId, own = id ? plan.materials[id] : undefined;
  if (own) return { id: id!, material: own };
  const old = room?.ceilingPaint && OLD_PAINT[room.ceilingPaint];
  return old ? { id: old, material: libraryLook(old)! } : undefined;
}
/** Put a finish on one room's ceiling; null leaves it plain. */
export function setCeilingLook(plan: Plan, target: string, id: string | null): void {
  if (id !== null && !hold(plan, id)) return;
  const room = plan.rooms.find((r) => r.id === target);
  if (!room || room.locked) return;
  if (id) room.ceilingMaterialId = id;
  else delete room.ceilingMaterialId;
  room.ceilingPaint = null;
  prune(plan);
}
/** Give every other unlocked room this room's kind of ceiling and its finish. */
export function copyCeiling(plan: Plan, from: string, type: CeilingType): void {
  const source = plan.rooms.find((r) => r.id === from);
  const look = ceilingLook(plan, source);
  for (const room of plan.rooms) {
    if (room.locked) continue;
    if (room.id !== from) {
      // Heights stay worked out for each room, from its own joists and ducts.
      if (room.ceilingType !== type) room.ceilingHeight = null;
      room.ceilingType = type;
    }
    setCeilingLook(plan, room.id, look?.id ?? null);
  }
}
/** Whether a ceiling of this kind can have this finish: another kind's panels or boards come off when it changes. */
export function ceilingTakes(type: CeilingType, id: string): boolean {
  return !isLibraryLook(id) || CEILING_LOOKS[type].some((g) => g.looks.some((l) => l.id === baseLook(id)));
}

/** Fittings and glass: never recolored, and left alone when a whole built-in item gets one finish. */
const FITTINGS = new Set(['dark', 'basin', 'bowl', 'chrome', 'screen', 'glass', 'mirror', 'window', 'door', 'belt', 'burners', 'ring', 'pockets', 'vise', 'books', 'books2', 'back', 'backing', 'bins', 'boxes', 'risers']);
export interface ModelPart {
  id: string;
  label: string;
  /** The model's material names it covers. */
  keys: string[];
  cloth: boolean;
}
/** The parts of a model that can have their own finish, at most five; none when it can only be finished whole. */
export function modelParts(model: ProceduralModel | undefined): ModelPart[] {
  if (!model) return [];
  const named = isScriptModel(model) ? Object.entries(model.parts ?? {})
    : Object.entries(model.materials).filter(([key]) => model.parts.some((p) => p.material === key)).map(([key, m]) => [key, m.finish] as const);
  const out: ModelPart[] = [];
  for (const [key, finish] of named) {
    if (FITTINGS.has(key) || finish === 'glass') continue;
    // A cabinet and its doors are one color unless you design otherwise.
    const body = key === 'fronts' ? out.find((p) => p.id === 'body') : undefined;
    if (body) {
      body.keys.push(key);
      body.label = 'Cabinet';
      continue;
    }
    const words = key.replace(/[-_]+/g, ' ').replace(/([a-z])([A-Z0-9])/g, '$1 $2').trim().toLowerCase();
    out.push({ id: key, label: key === 'fronts' ? 'Cabinet' : (words[0]!.toUpperCase() + words.slice(1)).slice(0, 12), keys: [key], cloth: finish === 'fabric' });
  }
  return out.slice(0, 5);
}
export const fixtureParts = (plan: Pick<Plan, 'models'>, f: Pick<Fixture, 'assetId'>): ModelPart[] =>
  modelParts(f.assetId ? resolveFixtureModel(plan.models, f.assetId) : undefined);

/** The finish on one of a model's materials, or undefined to leave it as designed. */
export function partMaterialId(plan: Pick<Plan, 'models' | 'materials'>, f: Pick<Fixture, 'assetId' | 'materialId' | 'partMaterials'>, key = ''): string | undefined {
  const own = f.partMaterials?.[key];
  if (own && plan.materials[own]) return own;
  if (!f.materialId || !plan.materials[f.materialId]) return undefined;
  const builtin = !!f.assetId && !Object.hasOwn(plan.models, f.assetId);
  return builtin && FITTINGS.has(key) ? undefined : f.materialId;
}
/** The finishes that still fit when an item gets another model: those on parts the new one has too. */
export function keepPartMaterials(plan: Pick<Plan, 'models'>, f: Pick<Fixture, 'partMaterials'>, assetId: string | undefined): Record<string, string> | undefined {
  const keys = new Set(fixtureParts(plan, { assetId }).flatMap((p) => p.keys));
  const kept = Object.entries(f.partMaterials ?? {}).filter(([key]) => keys.has(key));
  return kept.length ? Object.fromEntries(kept) : undefined;
}
/** Whether an item still has the plain model it was placed with, not one Ask AI made. */
export const isPlainModel = (plan: Pick<Plan, 'models'>, f: Pick<Fixture, 'assetId'>): boolean => !f.assetId || !Object.hasOwn(plan.models, f.assetId);
/** The finish on an item, or on one part of it. */
export function fixtureLook(plan: Pick<Plan, 'models' | 'materials'>, f: Fixture | undefined, part?: ModelPart): Look | undefined {
  const id = f && (part ? partMaterialId(plan, f, part.keys[0]!) : f.materialId), material = id ? plan.materials[id] : undefined;
  return id && material ? { id, material } : undefined;
}
/** Put a finish on an item, or on the part of it with this ID; null goes back to how it came. */
export function setFixtureLook(plan: Plan, target: string, partId: string | null, id: string | null): void {
  if (id !== null && !hold(plan, id)) return;
  const f = plan.fixtures.find((x) => x.id === target);
  if (!f || f.locked) return;
  const parts = fixtureParts(plan, f), part = parts.find((p) => p.id === partId);
  if (!part) {
    if (id) f.materialId = id;
    else delete f.materialId;
    delete f.partMaterials;
  } else {
    const next: Record<string, string> = {};
    // A finish over the whole item becomes one on each part, so this part can change by itself.
    for (const p of parts) for (const key of p.keys) {
      const was = p === part ? id : partMaterialId(plan, f, key);
      if (was) next[key] = was;
    }
    delete f.materialId;
    if (Object.keys(next).length) f.partMaterials = next;
    else delete f.partMaterials;
  }
  prune(plan);
}
/** Cabinets: every planned item with doors or drawers. Finishing them alike is the usual wish. */
export const isCabinet = (plan: Pick<Plan, 'models'>, f: Fixture): boolean =>
  f.kind === 'new' && fixtureParts(plan, f).some((p) => p.keys.includes('fronts'));
/** What "use on all" says for this part, or empty when it stands alone. */
export function matchingPart(plan: Pick<Plan, 'models' | 'fixtures'>, f: Fixture, part: ModelPart | undefined): string {
  if (!part || !isCabinet(plan, f) || !plan.fixtures.some((x) => x.id !== f.id && isCabinet(plan, x))) return '';
  return part.id === 'top' ? 'Use on all tops' : part.id === 'handles' ? 'Use on all handles' : part.keys.includes('fronts') ? 'Use on all cabinets' : '';
}
/** How far away an item can be and still be part of the same set, inches. */
const SET_IN = 180;
/**
 * A new item takes the finish of the last one like it nearby: the same model, or for a cabinet any of its
 * kind, part by part. Finishing one and then having the next arrive plain meant doing it all again. True if it did.
 */
export function matchNearby(plan: Plan, id: string): boolean {
  const f = plan.fixtures.find((x) => x.id === id);
  if (!f || f.kind !== 'new' || f.shape === 'point' || !f.assetId) return false;
  const middle = (x: Fixture) => {
    const at = fixtureFootprint(plan, x);
    return { x: at.reduce((s, p) => s + p.x, 0) / (at.length || 1), y: at.reduce((s, p) => s + p.y, 0) / (at.length || 1) };
  };
  const here = middle(f);
  const near = plan.fixtures.filter((x) => {
    if (x.id === id || x.kind !== 'new' || x.shape === 'point') return false;
    const at = middle(x);
    return Math.hypot(at.x - here.x, at.y - here.y) <= SET_IN;
  }).reverse();
  const same = near.find((x) => x.assetId === f.assetId);
  if (same) {
    if (same.materialId) f.materialId = same.materialId;
    if (same.partMaterials) f.partMaterials = { ...same.partMaterials };
    return !!same.materialId || !!same.partMaterials;
  }
  // A vanity is not part of the kitchen, nor a nightstand of the bath.
  const group = objectPreset(f.assetId)?.group;
  const cabinet = isCabinet(plan, f) ? near.find((x) => isCabinet(plan, x) && objectPreset(x.assetId)?.group === group) : undefined;
  if (!cabinet) return false;
  let matched = false;
  for (const part of fixtureParts(plan, cabinet)) {
    const look = fixtureLook(plan, cabinet, part);
    if (!look || !fixtureParts(plan, f).some((p) => p.id === part.id)) continue;
    setFixtureLook(plan, id, part.id, look.id);
    matched = true;
  }
  return matched;
}
export function setMatchingLook(plan: Plan, partId: string, id: string): void {
  for (const f of plan.fixtures)
    if (isCabinet(plan, f) && fixtureParts(plan, f).some((p) => p.id === partId)) setFixtureLook(plan, f.id, partId, id);
}
