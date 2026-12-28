import type { CustomMaterial } from './materials.js';
import type { CeilingType, Finish, Plan, Room } from './plan.js';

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

const ALL = new Map([...FLOOR_LOOKS, ...WALL_LOOKS, PANELS].flatMap((g) => g.looks).map((l) => [l.id, l.material]));

export const isLibraryLook = (id: string): boolean => id.startsWith(LIBRARY);
/** A library finish by ID, including the same one turned a quarter. */
export function libraryLook(id: string): CustomMaterial | undefined {
  if (!id.endsWith(TURNED)) return ALL.get(id);
  const m = ALL.get(id.slice(0, -TURNED.length));
  return m && { ...m, rotationDeg: (m.rotationDeg + 90) % 180 };
}
export const turnedLook = (id: string): string => (id.endsWith(TURNED) ? id.slice(0, -TURNED.length) : id + TURNED);
export const baseLook = (id: string): string => (isLibraryLook(id) && id.endsWith(TURNED) ? id.slice(0, -TURNED.length) : id);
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
    ...plan.walls.map((w) => w.materialId), ...plan.fixtures.map((f) => f.materialId)]);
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
