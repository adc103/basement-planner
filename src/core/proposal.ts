import { regionForFixture, restoreHiddenRegion, saveHiddenRegion } from './hidden-regions.js';
import { CustomMaterialSchema, MaterialIdSchema } from './materials.js';
import { produce, type Draft } from 'immer';
import { z } from 'zod';
import {
  newId,
  CEILING_TYPES,
  FINISHES,
  FixtureSchema,
  HiddenRegionSchema,
  OpeningSchema,
  PAINTS,
  type Plan,
  fixtureMaterialIds,
} from './plan.js';
import { ceilingFor } from './ceiling.js';
import { resolveFixtureModel } from './builtinModels.js';
import { fixtureTop, validateFixture } from './fixtures.js';
import {
  addCutout,
  addOpening,
  addWallBetween,
  deleteCutout,
  deleteFixture,
  deleteOpening,
  deleteWall,
  flipOpening,
  moveOpening,
  moveWall,
  placeFixture,
  setOpeningWidth,
  setWallHeight,
  setWallLength,
  setWallRemoved,
  setWallThickness,
  setWallKind,
  setCutoutBounds,
  locateOnWall,
  updateFixture,
  upsertRoom,
  wallEnds,
  wallLength,
} from './ops.js';
import { isSimplePolygon, ModelIdSchema, ProceduralModelSchema } from './proceduralModel.js';
import { pointInPolygon } from './poly.js';
import { faceAt, findRoomFaces, type RoomFace } from './rooms.js';
import type { PlanStore } from './store.js';
import { keepPartMaterials } from './finishes.js';
import { materialProposal, type SurfaceTarget, type SurfaceMaterial } from './spatialUI.js';
import {
  proposalDependencies,
  effectiveSelection,
  requestedSelection,
  rebaseManualPreview,
} from './proposal-selection.js';

const coordinate = z.number().min(-24000).max(24000);
const point = z.object({ x: coordinate, y: coordinate });

function enclosedFace(faces: RoomFace[], seed: { x: number; y: number }): RoomFace | undefined {
  const face = faceAt(faces, seed);
  return face && pointInPolygon(seed, face.inner) && !face.holes.some((hole) => pointInPolygon(seed, hole))
    ? face
    : undefined;
}
const fixtureAttachment = z.union([
  z.strictObject({ kind: z.literal('floor') }),
  z.strictObject({
    kind: z.literal('wall'),
    wallId: z.string(),
    offset: z.number(),
    side: z.union([z.literal(1), z.literal(-1)]),
  }),
]);

// The nested patch object allows wall/fixture "kind" to remain a real
// property rather than collide with the operation discriminator.
const wallPatch = z
  .strictObject({
    height: z.number().min(24).max(240).optional(),
    thickness: z.number().min(0.5).max(36).optional(),
    kind: z.enum(['new', 'existing']).optional(),
    demolish: z.boolean().optional(),
    paint: z.enum(PAINTS).nullable().optional(),
    studSize: z.enum(['2x4', '2x6']).optional(),
    /** Keeps end a and moves end b (a single perpendicular wall at b follows to stay square). */
    length: z.number().min(0.5).max(24000).optional(),
    /** Moves both ends. */
    dx: coordinate.optional(),
    dy: coordinate.optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0);
const openingPatch = OpeningSchema.pick({ height: true, sill: true, type: true, kind: true, look: true, materialId: true })
  .partial()
  .extend({
    offset: z.number().optional(),
    width: z.number().positive().optional(),
    /** Swap hinge side and swing. */
    flip: z.literal(true).optional(),
  })
  .strict()
  .refine((patch) => Object.keys(patch).length > 0);
const cutoutPatch = z
  .strictObject({
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
    width: z.number().positive().optional(),
    height: z.number().positive().optional(),
    sill: z.number().min(0).optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0);
const fixturePatch = z
  .strictObject({
    label: z.string().trim().max(120).optional(),
    category: z.string().trim().min(1).max(80).optional(),
    x: coordinate.optional(),
    y: coordinate.optional(),
    z: z.number().min(0).max(24000).optional(),
    width: z.number().positive().max(24000).optional(),
    depth: z.number().positive().max(24000).optional(),
    height: z.number().positive().max(24000).optional(),
    yaw: z.number().optional(),
    kind: z.enum(['real', 'new']).optional(),
    attachment: fixtureAttachment.optional(),
    assetId: ModelIdSchema.nullable().optional(),
    materialId: ModelIdSchema.nullable().optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0);
const roomPatch = z
  .strictObject({
    name: z.string().trim().min(1).max(80).optional(),
    finish: z.enum(FINISHES).optional(),
    ceilingType: z.enum(CEILING_TYPES).nullable().optional(),
    ceilingHeight: z.number().positive().max(240).nullable().optional(),
    ceilingPaint: z.enum(PAINTS).nullable().optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0);
const settingsPatch = z
  .strictObject({
    defaultFloorFinish: z.enum(FINISHES).optional(),
    wallHeight: z.number().min(24).max(240).optional(),
    joistHeight: z.number().positive().max(240).nullable().optional(),
    /** With defaultFloorFinish: also refinish every unlocked named room (flooring throughout). */
    applyToRooms: z.boolean().optional(),
  })
  .refine((patch) => Object.keys(patch).some((key) => key !== 'applyToRooms'));

export const ProposalSchema = z.object({
  summary: z.string().trim().min(1).max(240),
  changes: z
    .array(
      z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('hideRealRegion'), region: HiddenRegionSchema }),
        z.strictObject({ kind: z.literal('restoreRealRegion'), id: z.string().min(1) }),
        z.strictObject({ kind: z.literal('relocateFixture'), id: z.string().min(1),
          resultId: z.string().min(1), regionId: z.string().min(1), x: coordinate, y: coordinate }),
        z.strictObject({ kind: z.literal('defineMaterial'), id: MaterialIdSchema, material: CustomMaterialSchema }),
        z.strictObject({
          kind: z.literal('setSurfaceMaterial'),
          target: z.enum(['wall', 'room-floor', 'room-ceiling', 'default-floor', 'fixture']),
          id: z.string().optional(),
          materialId: MaterialIdSchema.nullable(),
        }),
        z.strictObject({ kind: z.literal('patchWall'), id: z.string(), patch: wallPatch }),
        z.strictObject({ kind: z.literal('patchOpening'), id: z.string(), patch: openingPatch }),
        z.strictObject({ kind: z.literal('patchCutout'), id: z.string(), patch: cutoutPatch }),
        z.strictObject({ kind: z.literal('patchFixture'), id: z.string(), patch: fixturePatch }),
        z.strictObject({ kind: z.literal('patchRoom'), id: z.string(), patch: roomPatch }),
        z.strictObject({ kind: z.literal('patchSettings'), patch: settingsPatch }),
        // The optional ref can be used as a wallId later in this proposal.
        z.object({
          kind: z.literal('addWall'),
          ref: z.string().min(1).optional(),
          a: point,
          b: point,
          height: z.number().min(24).max(240).optional(),
          thickness: z.number().min(0.5).max(36).optional(),
        }),
        z.object({
          kind: z.literal('addOpening'),
          ref: z.string().min(1).optional(),
          opening: OpeningSchema.pick({
            type: true,
            wallId: true,
            offset: true,
            width: true,
            height: true,
            sill: true,
            hinge: true,
            swing: true,
            kind: true,
            look: true,
            materialId: true,
          }),
        }),
        z.object({ kind: z.literal('deleteWall'), id: z.string() }),
        z.object({ kind: z.literal('deleteOpening'), id: z.string() }),
        z.object({
          kind: z.literal('upsertRoom'),
          id: z.string().optional(),
          ref: z.string().min(1).optional(),
          seed: point,
          name: z.string().trim().min(1).max(80),
          finish: z.enum(FINISHES).optional(),
        }),
        z.object({
          kind: z.literal('addCutout'),
          ref: z.string().min(1).optional(),
          wallId: z.string(),
          points: z
            .array(z.object({ u: z.number(), v: z.number() }))
            .min(3)
            .max(24),
        }),
        z.object({ kind: z.literal('deleteCutout'), id: z.string() }),
        z.object({ kind: z.literal('deleteFixture'), id: z.string() }),
        z.object({ kind: z.literal('defineModel'), id: ModelIdSchema, model: ProceduralModelSchema }),
        z.object({ kind: z.literal('placeFixture'), fixture: FixtureSchema }),
      ]),
    )
    .min(1)
    .max(50),
});
export type Proposal = z.infer<typeof ProposalSchema>;

export type ProposalTarget = 'wall' | 'door' | 'cutout' | 'fixture' | 'room';
export type ProposalReferences = Map<string, string>;
export function resolveProposalReference(refs: ProposalReferences, kind: ProposalTarget, id: string): string {
  return refs.get(kind + ':' + id) ?? id;
}
export type ProposalOutcome = 'applied' | 'discarded' | 'edited';

export function applyProposal(
  plan: Plan,
  input: unknown,
  references?: ProposalReferences,
  creationIds?: Map<number, string>,
  sourceIndices?: readonly number[],
  geometryIds?: Map<string, string>,
  roomDependencies?: number[][],
): Plan {
  const proposal = ProposalSchema.parse(input);
  const touchedRooms = new Set<string>();
  const roomCreators = new Map<number, string>();
  const wallCreators = new Map<string, number>();
  const result = produce(plan, (draft) => {
    const refs = new Map<string, string>();
    const resolve = (kind: ProposalTarget, id: string) => resolveProposalReference(refs, kind, id);
    const defineRef = (kind: ProposalTarget, ref: string | undefined, id: string, items: { id: string }[]) => {
      if (ref === undefined) return;
      const key = kind + ':' + ref;
      if (refs.has(key) || items.some((item) => item.id === ref))
        throw new Error('Proposal references must be unique for each item type.');
      refs.set(key, id);
    };
    const wallId = (id: string) => resolve('wall', id);
    const wallForEdit = (id: string) => {
      const wall = draft.walls.find((item) => item.id === wallId(id));
      if (!wall || wall.locked || wall.demolish) throw new Error('Choose a wall that is staying and unlocked.');
      return wall;
    };
    const openingForEdit = (id: string) => {
      const opening = draft.openings.find((item) => item.id === resolve('door', id));
      if (!opening || opening.locked) throw new Error('Choose an opening that exists and is unlocked.');
      wallForEdit(opening.wallId);
      return opening;
    };
    const roomForEdit = (id: string) => {
      const room = draft.rooms.find((item) => item.id === resolve('room', id));
      if (!room || room.locked) throw new Error('This room is no longer in the plan or is locked.');
      return room;
    };
    const checkAsset = (id?: string | null) => {
      if (id != null && !resolveFixtureModel(draft.models, id))
        throw new Error(`Model "${id}" is undefined. Define it before using it.`);
    };
    const checkMaterial = (id?: string | null) => {
      if (id != null && !Object.hasOwn(draft.materials, id))
        throw new Error(`Material "${id}" is undefined. Define it before using it.`);
    };
    const roomFaces = () => findRoomFaces({ ...draft, walls: draft.walls.filter((wall) => !wall.demolish) });
    for (const [index, change] of proposal.changes.entries()) {
      const stableId = (prefix: string) => {
        if (!creationIds) return undefined;
        const key = sourceIndices?.[index] ?? index;
        let id = creationIds.get(key);
        if (!id) {
          id = newId(prefix);
          creationIds.set(key, id);
        }
        return id;
      };
      const sourceIndex = sourceIndices?.[index] ?? index;
      const allocateGeometry = (prefix: string, key: string) => {
        const scoped = sourceIndex + ':' + key;
        let id = geometryIds?.get(scoped);
        if (!id) {
          id = newId(prefix);
          geometryIds?.set(scoped, id);
        }
        const split = key.indexOf('split-wall:');
        if (split >= 0) {
          const creator = wallCreators.get(key.slice(split + 'split-wall:'.length));
          if (creator !== undefined) wallCreators.set(id, creator);
        }
        return id;
      };
      switch (change.kind) {
        case 'hideRealRegion':
          saveHiddenRegion(draft, change.region);
          break;
        case 'relocateFixture': {
          const source = draft.fixtures.find(fixture => fixture.id === change.id);
          if (source?.kind !== 'real' || source.shape !== 'box' || source.locked || source.category === 'soffit' ||
              draft.hiddenRegions.some(region => region.fixtureId === source.id) ||
              draft.fixtures.some(fixture => fixture.shape === 'box' && fixture.relocatedFrom === source.id))
            throw Error('Choose an unlocked real furniture box that is still in its original spot.');
          if (draft.hiddenRegions.some(region => region.id === change.regionId))
            throw Error('That hidden area ID is already in use.');
          const region = regionForFixture(draft, source)!;
          saveHiddenRegion(draft, { ...region, id: change.regionId });
          const assetId = source.assetId ?? (resolveFixtureModel(draft.models, source.category) ? source.category : undefined);
          placeFixture(draft, {
            kind: 'new', shape: 'box', attachment: { kind: 'floor' },
            category: source.category, label: source.label || source.category,
            x: change.x, y: change.y, z: source.z, yaw: source.yaw,
            width: source.width, depth: source.depth, height: source.height,
            materialId: source.materialId, partMaterials: source.partMaterials, assetId, relocatedFrom: source.id,
          }, change.resultId);
          break;
        }
        case 'restoreRealRegion':
          restoreHiddenRegion(draft, change.id);
          break;
        case 'defineMaterial': {
          const id = change.id;
          if (
            draft.walls.some((w) => w.locked && w.materialId === id) ||
            draft.openings.some((o) => o.locked && o.materialId === id) ||
            draft.rooms.some((r) => r.locked && (r.floorMaterialId === id || r.ceilingMaterialId === id)) ||
            draft.fixtures.some((f) => f.locked && fixtureMaterialIds(f).includes(id))
          )
            throw new Error('That material is used by a locked surface. Define a new material ID instead.');
          draft.materials[id] = change.material;
          break;
        }
        case 'setSurfaceMaterial': {
          checkMaterial(change.materialId);
          const id = change.id,
            materialId = change.materialId ?? undefined;
          if (change.target === 'default-floor') {
            if (id !== undefined) throw new Error('Default floor does not have a target ID.');
            if (materialId) draft.settings.defaultFloorMaterialId = materialId;
            else delete draft.settings.defaultFloorMaterialId;
          } else {
            if (!id) throw new Error('Choose the target surface ID.');
            if (change.target === 'wall') {
              const wall = wallForEdit(id);
              if (materialId) wall.materialId = materialId;
              else delete wall.materialId;
            } else if (change.target === 'room-floor') {
              const room = roomForEdit(id);
              if (materialId) room.floorMaterialId = materialId;
              else delete room.floorMaterialId;
            } else if (change.target === 'room-ceiling') {
              const room = roomForEdit(id);
              if (materialId) room.ceilingMaterialId = materialId;
              else delete room.ceilingMaterialId;
            } else {
              const fixture = draft.fixtures.find((f) => f.id === id);
              if (!fixture || fixture.locked) throw new Error('Choose a fixture that exists and is unlocked.');
              if (materialId) fixture.materialId = materialId;
              else delete fixture.materialId;
              delete fixture.partMaterials;
            }
          }
          break;
        }
        case 'patchWall': {
          const wall = draft.walls.find((item) => item.id === wallId(change.id));
          if (!wall || wall.locked) throw new Error('Choose a wall that exists and is unlocked.');
          const p = change.patch;
          if (wall.demolish && p.demolish !== false && p.kind !== 'new')
            throw new Error('Keep the wall before editing it.');
          const kind = p.kind ?? wall.kind;
          if (kind === 'new' && (p.demolish === true || draft.cutouts.some((c) => c.wallId === wall.id))) {
            throw new Error('Only real walls can have cutouts or be marked for removal.');
          }
          if (p.kind !== undefined) setWallKind(draft, wall.id, p.kind);
          if (kind === 'new') wall.demolish = false;
          if (p.dx !== undefined || p.dy !== undefined) moveWall(draft, wall.id, { x: p.dx ?? 0, y: p.dy ?? 0 });
          if (p.length !== undefined && !setWallLength(draft, wall.id, p.length))
            throw new Error('That wall length does not fit.');
          if (p.height !== undefined) {
            const openings = draft.openings.filter((o) => o.wallId === wall.id).map((o) => o.sill + o.height);
            const fixtures = draft.fixtures.flatMap((f) =>
              f.shape === 'rect' && f.attachment.wallId === wall.id ? [f.z + f.height] : [],
            );
            if (p.height < Math.max(0, ...openings, ...fixtures))
              throw new Error('The wall must be taller than its openings and fixtures.');
            setWallHeight(draft, wall.id, p.height);
          }
          if (p.thickness !== undefined) setWallThickness(draft, wall.id, p.thickness);
          if (p.studSize !== undefined) wall.framing.studSize = p.studSize;
          if (p.paint !== undefined) {
            wall.paint = p.paint;
            delete wall.materialId;
          }
          if (p.demolish !== undefined) setWallRemoved(draft, wall.id, p.demolish);
          break;
        }
        case 'patchOpening': {
          const opening = openingForEdit(change.id);
          const wall = wallForEdit(opening.wallId);
          const { offset, width, flip, ...patch } = change.patch;
          const type = patch.type ?? opening.type;
          const sill = patch.sill ?? (patch.type === 'door' ? 0 : opening.sill);
          const height = patch.height ?? opening.height;
          if ((type === 'door' && sill !== 0) || height + sill > wall.height)
            throw new Error('Doors need a zero sill and every opening must fit its wall height.');
          checkMaterial(patch.materialId);
          Object.assign(opening, patch, { sill });
          if (width !== undefined && !setOpeningWidth(draft, opening.id, width))
            throw new Error('That opening width does not fit.');
          if (offset !== undefined && !moveOpening(draft, opening.id, offset, false))
            throw new Error('That opening offset is outside the wall or overlaps another opening.');
          if (flip) flipOpening(draft, opening.id);
          break;
        }
        case 'patchCutout': {
          const cut = draft.cutouts.find((c) => c.id === resolve('cutout', change.id));
          if (!cut || cut.locked) throw new Error('Choose a cutout that exists and is unlocked.');
          wallForEdit(cut.wallId);
          const { color, ...bounds } = change.patch;
          if (Object.keys(bounds).length && !setCutoutBounds(draft, cut.id, bounds)) {
            throw new Error('The resized cutout must fit within its wall.');
          }
          if (color !== undefined) cut.color = color;
          break;
        }
        case 'patchFixture': {
          const fixture = draft.fixtures.find((f) => f.id === change.id);
          if (!fixture || fixture.locked) throw new Error('Choose a fixture that exists and is unlocked.');
          const { assetId, materialId, attachment, ...rest } = change.patch;
          checkAsset(assetId);
          const p = {
            ...rest,
            ...(assetId === undefined ? {} : { assetId: assetId ?? undefined }),
            ...(materialId === undefined ? {} : { materialId: materialId ?? undefined }),
            // A new model keeps the finishes on parts it shares with the old one; one finish over everything ends them.
            ...(materialId !== undefined ? { partMaterials: undefined } : assetId === undefined ? {} : { partMaterials: keepPartMaterials(draft, fixture, assetId ?? undefined) }),
            ...(attachment === undefined
              ? {}
              : {
                  attachment:
                    attachment.kind === 'wall'
                      ? { ...attachment, wallId: wallForEdit(attachment.wallId).id }
                      : attachment,
                }),
          };
          if (p.yaw !== undefined && fixture.shape !== 'box') throw new Error('Yaw applies only to floor boxes.');
          if (fixture.shape === 'rect' && (p.x !== undefined || p.y !== undefined)) {
            const wall = wallForEdit(fixture.attachment.wallId);
            const { a, b } = wallEnds(draft, wall);
            const length = wallLength(draft, wall);
            const current = {
              x: a.x + ((b.x - a.x) * fixture.attachment.offset) / length,
              y: a.y + ((b.y - a.y) * fixture.attachment.offset) / length,
            };
            const offset = locateOnWall(draft, wall, { x: p.x ?? current.x, y: p.y ?? current.y }).along;
            updateFixture(draft, fixture.id, { ...p, attachment: { ...fixture.attachment, offset } });
          } else updateFixture(draft, fixture.id, p);
          break;
        }
        case 'patchRoom': {
          const room = roomForEdit(change.id);
          const { ceilingHeight, ...patch } = change.patch;
          Object.assign(room, patch);
          if (patch.finish !== undefined) delete room.floorMaterialId;
          if (patch.ceilingPaint !== undefined) delete room.ceilingMaterialId;
          if (ceilingHeight !== undefined)
            room.ceilingHeight =
              ceilingHeight === null ? null : Math.min(ceilingHeight, draft.settings.joistHeight ?? Infinity);
          if (patch.name !== undefined) touchedRooms.add(room.id);
          break;
        }
        case 'patchSettings': {
          const { applyToRooms = false, ...patch } = change.patch;
          Object.assign(draft.settings, patch);
          if (patch.defaultFloorFinish !== undefined) {
            delete draft.settings.defaultFloorMaterialId;
            if (applyToRooms)
              for (const room of draft.rooms)
                if (!room.locked) {
                  room.finish = patch.defaultFloorFinish;
                  delete room.floorMaterialId;
                }
          }
          break;
        }
        case 'addWall': {
          const id = addWallBetween(
            draft,
            change.a,
            change.b,
            {
              height: change.height ?? draft.settings.wallHeight,
              thickness: change.thickness ?? draft.settings.wallThickness,
            },
            stableId('w'),
            allocateGeometry,
          );
          if (!id) throw new Error('The planned wall overlaps an existing segment or is too short.');
          wallCreators.set(id, sourceIndex);
          defineRef('wall', change.ref, id, draft.walls);
          break;
        }
        case 'addOpening': {
          const wall = wallForEdit(change.opening.wallId);
          checkMaterial(change.opening.materialId);
          const id = addOpening(draft, { ...change.opening, wallId: wall.id }, false, stableId('o'));
          if (!id)
            throw new Error('That opening does not fit at the requested offset and height. Doors require a zero sill.');
          defineRef('door', change.ref, id, draft.openings);
          break;
        }
        case 'deleteWall': {
          const wall = draft.walls.find((item) => item.id === wallId(change.id));
          if (!wall || wall.locked) throw new Error('Choose a wall that exists and is unlocked.');
          deleteWall(draft, wall.id);
          break;
        }
        case 'deleteOpening':
          deleteOpening(draft, openingForEdit(change.id).id);
          break;
        case 'upsertRoom': {
          const faces = roomFaces();
          const face = enclosedFace(faces, change.seed);
          if (!face) throw new Error('Choose a room seed inside an enclosed room.');
          const occupant = draft.rooms.find((item) => faceAt(faces, item.seed) === face);
          const requested = change.id ? roomForEdit(change.id) : undefined;
          if (requested && occupant && occupant.id !== requested.id)
            throw new Error('That enclosed face already has a named room.');
          const existingId = requested?.id ?? occupant?.id;
          if (existingId) roomForEdit(existingId).seed = change.seed;
          const id = upsertRoom(
            draft,
            change.seed,
            {
              name: change.name,
              ...(change.finish === undefined ? {} : { finish: change.finish }),
            },
            existingId,
            stableId('r'),
          );
          touchedRooms.add(id);
          roomCreators.set(sourceIndex, id);
          defineRef('room', change.ref, id, draft.rooms);
          break;
        }
        case 'addCutout': {
          const wall = wallForEdit(change.wallId);
          const length = wallLength(draft, wall);
          const points = change.points;
          const rounded = points.map(
            ({ u, v }) =>
              [Math.min(length, Math.round(u * 4) / 4), Math.min(wall.height, Math.round(v * 4) / 4)] as const,
          );
          if (points.some(({ u, v }) => u < 0 || u > length || v < 0 || v > wall.height) || !isSimplePolygon(rounded)) {
            throw new Error('Choose a simple cutout at least 3 inches wide and high, inside a real wall.');
          }
          const id = addCutout(draft, wall.id, points, stableId('c'));
          if (!id) throw new Error('Choose a simple cutout at least 3 inches wide and high, inside a real wall.');
          defineRef('cutout', change.ref, id, draft.cutouts);
          break;
        }
        case 'deleteCutout': {
          const cutout = draft.cutouts.find((item) => item.id === resolve('cutout', change.id));
          if (!cutout || cutout.locked) throw new Error('Choose a cutout that exists and is unlocked.');
          wallForEdit(cutout.wallId);
          deleteCutout(draft, cutout.id);
          break;
        }
        case 'deleteFixture': {
          const fixture = draft.fixtures.find((item) => item.id === change.id);
          if (!fixture || fixture.locked) throw new Error('Choose a fixture that exists and is unlocked.');
          deleteFixture(draft, change.id);
          break;
        }
        case 'defineModel':
          if (draft.fixtures.some((fixture) => fixture.locked && fixture.assetId === change.id)) {
            throw new Error('That model is used by a locked fixture. Define a new model ID instead.');
          }
          // Preserve insertion recency so recent model definitions can be edited in later AI turns.
          if (Object.hasOwn(draft.models, change.id)) delete draft.models[change.id];
          draft.models[change.id] = change.model;
          break;
        case 'placeFixture': {
          const f = change.fixture;
          checkAsset(f.assetId);
          const attachment =
            f.attachment.kind === 'wall'
              ? { ...f.attachment, wallId: wallForEdit(f.attachment.wallId).id }
              : f.attachment;
          placeFixture(
            draft,
            { ...f, attachment, kind: 'new', source: 'manual', scanKey: undefined, locked: false },
            f.id,
          );
          break;
        }
      }
    }
    if (touchedRooms.size) {
      const faces = roomFaces();
      if (roomDependencies)
        for (const [index, id] of roomCreators) {
          const room = draft.rooms.find((r) => r.id === id);
          const face = room && enclosedFace(faces, room.seed);
          if (!face) continue;
          const boundary = new Set(
            face.nodeIds.map((a, i) => [a, face.nodeIds[(i + 1) % face.nodeIds.length]].sort().join('|')),
          );
          for (const wall of draft.walls) {
            if (wall.demolish || !boundary.has([wall.a, wall.b].sort().join('|'))) continue;
            const creator = wallCreators.get(wall.id);
            if (creator !== undefined && !roomDependencies[index].includes(creator))
              roomDependencies[index].push(creator);
          }
        }
      if (draft.rooms.some((room) => touchedRooms.has(room.id) && !enclosedFace(faces, room.seed))) {
        throw new Error('Keep each new or renamed room enclosed at the end of the proposal.');
      }
    }
    if (references) for (const [key, id] of refs) references.set(key, id);
  });
  validatePreviewGeometry(plan, result);
  return result;
}

function validatePreviewGeometry(plan: Plan, result: Plan): void {
  const changedHidden = changedIds(plan.hiddenRegions, result.hiddenRegions);
  if (plan.hiddenRegions.some((r) => r.locked && changedHidden.has(r.id)))
    throw new Error('That hidden region is locked.');
  const changedMaterial = (id?: string) => !!id && plan.materials[id] !== result.materials[id];
  if (
    plan.walls.some((w) => w.locked && changedMaterial(w.materialId)) ||
    plan.openings.some((o) => o.locked && changedMaterial(o.materialId)) ||
    plan.rooms.some((r) => r.locked && (changedMaterial(r.floorMaterialId) || changedMaterial(r.ceilingMaterialId))) ||
    plan.fixtures.some((f) => f.locked && fixtureMaterialIds(f).some(changedMaterial))
  )
    throw new Error('That would change a locked material.');

  if (plan.settings.joistHeight !== result.settings.joistHeight) {
    if (
      result.settings.joistHeight !== null &&
      result.rooms.some((room) => room.ceilingHeight !== null && room.ceilingHeight > result.settings.joistHeight!)
    )
      throw new Error('Joist height must be at least as high as every explicit room ceiling.');
    const faces = findRoomFaces(plan);
    for (const room of plan.rooms) {
      if (!room.locked) continue;
      const outline = faceAt(faces, room.seed)?.outline ?? null;
      if (ceilingFor(plan, room, outline).height !== ceilingFor(result, room, outline).height)
        throw new Error('That would change a locked room ceiling.');
    }
    for (const fixture of result.fixtures) {
      if (fixture.shape !== 'box' || !fixture.toJoists) continue;
      if (result.settings.joistHeight !== null && result.settings.joistHeight <= fixture.z)
        throw new Error('Joist height must leave room above attached soffits.');
      const before = plan.fixtures.find((f) => f.id === fixture.id);
      if (before?.locked && fixtureTop(plan, before) !== fixtureTop(result, fixture))
        throw new Error('That would change locked geometry. Unlock it or revise the edit.');
    }
  }
  const movedNodes = changedIds(plan.nodes, result.nodes);
  const changedWalls = changedIds(plan.walls, result.walls);
  const movedWalls = new Set(
    plan.walls.filter((wall) => movedNodes.has(wall.a) || movedNodes.has(wall.b)).map((wall) => wall.id),
  );
  // A wall edit may stretch adjacent walls or automatically settle their openings.
  const changedLocked = <T extends { id: string; locked: boolean }>(
    before: T[],
    after: T[],
    host?: (item: T) => string | undefined,
  ) => {
    const changed = changedIds(before, after);
    return before.some((item) => item.locked && (changed.has(item.id) || movedWalls.has(host?.(item) ?? '')));
  };
  if (
    plan.walls.some((wall) => wall.locked && (changedWalls.has(wall.id) || movedWalls.has(wall.id))) ||
    changedLocked(plan.openings, result.openings, (o) => o.wallId) ||
    changedLocked(plan.cutouts, result.cutouts, (c) => c.wallId) ||
    changedLocked(plan.fixtures, result.fixtures, (f) =>
      f.attachment.kind === 'wall' ? f.attachment.wallId : undefined,
    )
  ) {
    throw new Error('That would change locked geometry. Unlock it or revise the edit.');
  }
  for (const wall of result.walls) {
    if (!movedWalls.has(wall.id) && !changedWalls.has(wall.id)) continue;
    const length = wallLength(result, wall);
    if (length < 0.5)
      throw new Error('That edit would collapse a connected wall. Keep every wall at least 0.5 inches long.');
    if (result.openings.some((o) => o.wallId === wall.id && o.sill + o.height > wall.height))
      throw new Error('Opening must fit its wall height.');
    if (
      result.cutouts.some(
        (cutout) => cutout.wallId === wall.id && cutout.points.some(({ u, v }) => u > length || v > wall.height),
      )
    ) {
      throw new Error('That edit would leave a cutout outside its wall.');
    }
    if (!wall.demolish)
      for (const fixture of result.fixtures) {
        if (fixture.shape === 'rect' && fixture.attachment.wallId === wall.id) validateFixture(result, fixture);
      }
  }
}

export function changedIds<T extends { id: string }>(before: readonly T[], after: readonly T[]): Set<string> {
  const old = new Map(before.map((item) => [item.id, item]));
  const added = new Map(after.map((item) => [item.id, item]));
  return new Set([...old.keys(), ...added.keys()].filter((id) => old.get(id) !== added.get(id)));
}

export type PreviewEditState = {
  requested: boolean[];
  included: boolean[];
  references: ProposalReferences;
  creationIds: Map<number, string>;
  geometryIds: Map<string, string>;
  after: Plan;
  unadjusted: Plan;
  swatches: Map<string, { target: SurfaceTarget; material: SurfaceMaterial }>;
  swatchIds: Set<string>;
  outcome: ProposalOutcome | undefined;
};
export type ProposalRequestState = { base: Plan; preview: Plan | null; revision: number; editRevision: number };

export class ProposalReview {
  activeProposal: Proposal | null = null;
  lastAppliedProposal: Proposal | null = null;
  lastAppliedSelection: Proposal | null = null;
  outcome?: ProposalOutcome;
  private references: ProposalReferences = new Map();
  private creationIds = new Map<number, string>();
  private geometryIds = new Map<string, string>();
  private swatches = new Map<string, { target: SurfaceTarget; material: SurfaceMaterial }>();
  private swatchIds = new Set<string>();
  private requested: boolean[] = [];
  private included: boolean[] = [];
  private kept = 0;
  private readonly listeners = new Set<() => void>();
  private dependencies: number[][] = [];
  private unadjusted: Plan | null = null;
  previewRevision = 0;
  private editRevision = 0;
  requestState(base: Plan): ProposalRequestState {
    return { base, preview: this.after, revision: this.previewRevision, editRevision: this.editRevision };
  }
  matchesRequest(base: Plan, state: ProposalRequestState): boolean {
    return (
      (base === state.base || (!state.preview && !this.after)) &&
      this.after === state.preview &&
      this.previewRevision === state.revision &&
      this.editRevision === state.editRevision
    );
  }
  captureEditState(): PreviewEditState | null {
    return this.after && this.unadjusted
      ? {
          requested: this.requested.slice(),
          included: this.included.slice(),
          references: new Map(this.references),
          creationIds: new Map(this.creationIds),
          geometryIds: new Map(this.geometryIds),
          after: this.after,
          unadjusted: this.unadjusted,
          swatches: new Map(this.swatches),
          swatchIds: new Set(this.swatchIds),
          outcome: this.outcome,
        }
      : null;
  }
  /** Detached transaction for a provider turn. Frozen plans are shared,
   * mutable replay state is copied and no UI subscribers are inherited. */
  forkPreview(base: Plan): ProposalReview {
    const draft = new ProposalReview();
    if (!this.isCurrent(base)) return draft;
    draft.base = base;
    draft.activeProposal = this.activeProposal;
    draft.dependencies = this.dependencies.map(row=>row.slice());
    if (!draft.restoreEditState(base,this.captureEditState()!)) throw Error('Invalid preview snapshot.');
    return draft;
  }

  restoreEditState(base: Plan, state: PreviewEditState): boolean {
    if (!this.isCurrent(base)) return false;
    try {
      validatePreviewGeometry(base, state.after);
    } catch {
      return false;
    }
    this.requested = state.requested.slice();
    this.included = state.included.slice();
    this.kept = this.included.filter(Boolean).length;
    this.references = new Map(state.references);
    this.creationIds = new Map(state.creationIds);
    this.geometryIds = new Map(state.geometryIds);
    this.after = state.after;
    this.unadjusted = state.unadjusted;
    this.swatches = new Map(state.swatches);
    this.swatchIds = new Set(state.swatchIds);
    this.outcome = state.outcome;
    this.editRevision++;
    this.comparisonFade = null;
    this.previewCompareMode = 'after';
    this.refreshDiff(base, state.after);
    this.notify();
    return true;
  }
  /** Null is the ordinary binary compare; a slider opts into ghost blending. */
  comparisonFade: number | null = null;

  resolveReference(kind: ProposalTarget, id: string): string {
    return resolveProposalReference(this.references, kind, id);
  }
  previewCompareMode: 'after' | 'before' = 'after';
  private base: Plan | null = null;
  private after: Plan | null = null;
  changedWalls = new Set<string>();
  changedRooms = new Set<string>();
  changedDefaultFloor = false;
  changedOpenings = new Set<string>();
  changedFixtures = new Set<string>();
  changedHiddenRegions = new Set<string>();
  changedCutouts = new Set<string>();
  changedCeilings = new Set<string>();

  get previewPlan(): Plan | null {
    return this.after;
  }
  get changeCount(): number {
    return this.included.length;
  }
  get keptCount(): number {
    return this.kept;
  }
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private notify(): void {
    for (const fn of this.listeners) fn();
  }
  includesChange(index: number): boolean {
    return this.included[index] === true;
  }
  /** Resolve while the operation is included, before dropping its references. */
  changeTarget(index: number): { kind: ProposalTarget | 'hidden-region' | 'floor'; id: string } | undefined {
    const c = this.activeProposal?.changes[index];
    if (!c || !this.includesChange(index)) return;
    const target = (kind: ProposalTarget, id?: string) =>
      id ? {kind, id: this.resolveReference(kind,id)} : undefined;
    const created = this.creationIds.get(index);
    switch (c.kind) {
      case 'addWall': return target('wall', created);
      case 'addOpening': return target('door', created);
      case 'addCutout': return target('cutout', created);
      case 'patchWall': case 'deleteWall': return target('wall', c.id);
      case 'patchOpening': case 'deleteOpening': return target('door', c.id);
      case 'patchCutout': case 'deleteCutout': return target('cutout', c.id);
      case 'placeFixture': return {kind:'fixture', id:c.fixture.id};
      case 'relocateFixture': return {kind:'fixture', id:c.resultId};
      case 'patchFixture': case 'deleteFixture': return {kind:'fixture', id:c.id};
      case 'patchRoom': return target('room', c.id);
      case 'upsertRoom': return target('room', c.id ?? c.ref ??
        this.after?.rooms.find(r=>r.seed.x===c.seed.x && r.seed.y===c.seed.y)?.id ?? created);
      case 'hideRealRegion': return {kind:'hidden-region', id:c.region.id};
      case 'restoreRealRegion': return {kind:'hidden-region', id:c.id};
      case 'patchSettings': return c.patch.defaultFloorFinish ? {kind:'floor',id:''} : undefined;
      case 'setSurfaceMaterial':
        if (c.target==='default-floor') return {kind:'floor',id:''};
        return target(c.target==='wall' ? 'wall' : c.target==='fixture' ? 'fixture' : 'room',c.id);
    }
  }
  get selectedProposal(): Proposal | null {
    return this.activeProposal && this.keptCount
      ? {
          summary: this.activeProposal.summary,
          changes: this.activeProposal.changes.filter((_, i) => this.included[i]),
        }
      : null;
  }
  setComparisonFade(value: number): void {
    if (!Number.isFinite(value)) throw Error('Invalid comparison value.');
    this.comparisonFade = Math.max(0, Math.min(1, value));
    this.previewCompareMode = this.comparisonFade === 0 ? 'before' : 'after';
    this.notify();
  }
  clearComparisonFade(): void {
    this.comparisonFade = null;
  }

  propose(plan: Plan, input: unknown): void {
    const next = ProposalSchema.parse(input);
    const refs: ProposalReferences = new Map();
    const ids = new Map<number, string>();
    const geometry = new Map<string, string>(),
      dependencies = proposalDependencies(next.changes);
    const after = applyProposal(plan, next, refs, ids, undefined, geometry, dependencies);
    if (after === plan) throw new Error('This proposal would make no changes.');
    this.base = plan;
    this.after = after;
    this.activeProposal = next;
    this.references = refs;
    this.creationIds = ids;
    this.geometryIds = geometry;
    this.swatches.clear();
    this.swatchIds.clear();
    this.requested = next.changes.map(() => true);
    this.included = this.requested.slice();
    this.kept = this.included.length;
    this.dependencies = dependencies;
    this.unadjusted = after;
    this.previewRevision++;
    this.comparisonFade = null;
    this.previewCompareMode = 'after';
    if (this.outcome === 'edited') this.outcome = undefined;
    this.refreshDiff(plan, after);
    this.notify();
  }

  /** Selection is transactional. An invalid filtered plan or a conflict with
   * a manual adjustment leaves the old preview, flags and refs untouched. */
  toggleChange(plan: Plan, index: number, checked: boolean): void {
    if (!this.isCurrent(plan) || !this.activeProposal || !this.unadjusted || !this.after)
      throw Error('The proposal is no longer current.');
    const requested = requestedSelection(this.requested, this.dependencies, index, checked);
    const included = effectiveSelection(requested, this.dependencies);
    if (included.every((v, i) => v === this.included[i])) {
      this.requested = requested;
      return;
    }
    const indices = this.activeProposal.changes.flatMap((_, i) => (included[i] ? [i] : []));
    const refs: ProposalReferences = new Map(),
      ids = new Map(this.creationIds),
      geometry = new Map(this.geometryIds),
      swatchIds = new Set(this.swatchIds);
    let next = indices.length
      ? applyProposal(
          plan,
          { summary: this.activeProposal.summary, changes: indices.map((i) => this.activeProposal!.changes[i]) },
          refs,
          ids,
          indices,
          geometry,
        )
      : plan;
    if (indices.length)
      for (const { target, material } of this.swatches.values()) {
        const id = 'id' in target ? target.id : undefined;
        if (
          (target.kind === 'wall' && !next.walls.some((w) => w.id === id)) ||
          (target.kind === 'fixture' && !next.fixtures.some((f) => f.id === id)) ||
          ((target.kind === 'room-floor' || target.kind === 'room-ceiling') && !next.rooms.some((r) => r.id === id))
        )
          continue;
        next = this.applySwatch(next, target, material, swatchIds);
      }
    next = this.pruneSwatches(next, swatchIds);
    const adjusted = this.after === this.unadjusted ? next : rebaseManualPreview(this.unadjusted, this.after, next);
    validatePreviewGeometry(plan, adjusted);
    this.requested = requested;
    this.included = included;
    this.kept = indices.length;
    this.references = refs;
    this.creationIds = ids;
    this.geometryIds = geometry;
    this.swatchIds = swatchIds;
    this.unadjusted = next;
    this.after = adjusted;
    this.editRevision++;
    this.comparisonFade = null;
    this.previewCompareMode = 'after';
    this.refreshDiff(plan, adjusted);
    this.notify();
  }

  /** Local color choices belong to the replay baseline, not manual geometry edits. */
  private applySwatch(plan: Plan, target: SurfaceTarget, material: SurfaceMaterial, ids: Set<string>): Plan {
    const proposal = materialProposal(plan, target, material);
    for (const c of proposal.changes) if (c.kind === 'defineMaterial') ids.add(c.id);
    return applyProposal(plan, proposal);
  }
  private pruneSwatches(plan: Plan, ids: Set<string>): Plan {
    return produce(plan, (d) => {
      const used = new Set([
        d.settings.defaultFloorMaterialId,
        ...d.walls.map((w) => w.materialId),
        ...d.openings.map((o) => o.materialId),
        ...d.rooms.flatMap((r) => [r.floorMaterialId, r.ceilingMaterialId]),
        ...d.fixtures.flatMap(fixtureMaterialIds),
      ]);
      for (const id of ids) if (!used.has(id) && !this.base?.materials[id]) delete d.materials[id];
    });
  }
  previewMaterial(base: Plan, target: SurfaceTarget, material: SurfaceMaterial): void {
    if (!this.isCurrent(base)) {
      const proposal = materialProposal(base, target, material);
      if (applyProposal(base, proposal) === base) return;
      this.propose(base, proposal);
      for (const c of proposal.changes) if (c.kind === 'defineMaterial') this.swatchIds.add(c.id);
      return;
    }
    const ids = new Set(this.swatchIds);
    const next = this.pruneSwatches(this.applySwatch(this.after!, target, material, ids), ids);
    const baseline = this.pruneSwatches(this.applySwatch(this.unadjusted!, target, material, ids), ids);
    validatePreviewGeometry(base, next);
    this.swatches.set(JSON.stringify(target), { target, material });
    this.swatchIds = ids;
    this.after = next;
    this.unadjusted = baseline;
    this.editRevision++;
    this.comparisonFade = null;
    this.previewCompareMode = 'after';
    this.refreshDiff(base, next);
    this.notify();
  }

  /** A committed metadata-only brief edit need not invalidate a geometry preview. */
  rebaseDesignBrief(previous: Plan, next: Plan): void {
    if (!this.isCurrent(previous) || !this.after || !this.unadjusted) return;
    this.base = next;
    this.after = { ...this.after, designBrief: next.designBrief };
    this.unadjusted = { ...this.unadjusted, designBrief: next.designBrief };
    this.previewRevision++;
    this.notify();
  }

  private refreshDiff(plan: Plan, after: Plan): void {
    this.changedWalls = changedIds(plan.walls, after.walls);
    this.changedRooms = changedIds(plan.rooms, after.rooms);
    const materialChanged = (id?: string) => !!id && plan.materials[id] !== after.materials[id];
    this.changedDefaultFloor =
      plan.settings.defaultFloorFinish !== after.settings.defaultFloorFinish ||
      plan.settings.defaultFloorMaterialId !== after.settings.defaultFloorMaterialId ||
      materialChanged(after.settings.defaultFloorMaterialId);
    this.changedOpenings = changedIds(plan.openings, after.openings);
    this.changedFixtures = changedIds(plan.fixtures, after.fixtures);
    this.changedHiddenRegions = changedIds(plan.hiddenRegions, after.hiddenRegions);
    this.changedCutouts = changedIds(plan.cutouts, after.cutouts);
    const ceilings = new Map(plan.rooms.map((room) => [room.id, room]));
    this.changedCeilings = new Set(
      [...this.changedRooms].filter((id) => {
        const old = ceilings.get(id);
        const next = after.rooms.find((room) => room.id === id);
        return (
          !old ||
          !next ||
          old.ceilingType !== next.ceilingType ||
          old.ceilingHeight !== next.ceilingHeight ||
          old.ceilingPaint !== next.ceilingPaint ||
          old.ceilingMaterialId !== next.ceilingMaterialId
        );
      }),
    );
    for (const wall of after.walls) if (materialChanged(wall.materialId)) this.changedWalls.add(wall.id);
    for (const room of after.rooms) {
      if (materialChanged(room.floorMaterialId)) this.changedRooms.add(room.id);
      if (materialChanged(room.ceilingMaterialId)) {
        this.changedRooms.add(room.id);
        this.changedCeilings.add(room.id);
      }
    }
    for (const fixture of after.fixtures) if (fixtureMaterialIds(fixture).some(materialChanged)) this.changedFixtures.add(fixture.id);
    const changedModels = new Set(
      [...Object.keys(plan.models), ...Object.keys(after.models)].filter((id) => plan.models[id] !== after.models[id]),
    );
    for (const fixture of after.fixtures)
      if (fixture.assetId && changedModels.has(fixture.assetId)) this.changedFixtures.add(fixture.id);
    for (const fixture of [...plan.fixtures, ...after.fixtures]) {
      if (fixture.category === 'soffit' && this.changedFixtures.has(fixture.id)) this.changedCeilings.add(fixture.id);
    }
    const nodes = changedIds(plan.nodes, after.nodes);
    for (const w of [...plan.walls, ...after.walls]) if (nodes.has(w.a) || nodes.has(w.b)) this.changedWalls.add(w.id);
  }

  isCurrent(plan: Plan): boolean {
    return this.activeProposal !== null && this.base === plan;
  }

  isEditingPreview(base: Plan): boolean {
    return this.isCurrent(base) && this.previewCompareMode === 'after';
  }

  editPreview(base: Plan, recipe: (draft: Draft<Plan>) => void): boolean {
    if (!this.isEditingPreview(base) || !this.after) return false;
    try {
      const next = produce(this.after, (d) => {
        recipe(d);
      });
      if (next === this.after) return true;
      validatePreviewGeometry(base, next);
      this.after = produce(next, (d) => {
        d.updatedAt = new Date().toISOString();
      });
      this.refreshDiff(base, this.after);
      this.outcome = 'edited';
      this.editRevision++;
      this.notify();
      return true;
    } catch {
      return false;
    }
  }

  effectivePlan(plan: Plan): Plan {
    return this.base === plan && this.previewCompareMode === 'after' ? (this.after ?? plan) : plan;
  }

  apply(store: PlanStore): boolean {
    if (this.isCurrent(store.plan) && !this.keptCount) return false;
    if (!this.activeProposal || !this.after || this.base !== store.plan) {
      this.discard();
      return false;
    }
    const next = this.after;
    this.lastAppliedProposal = this.activeProposal;
    this.lastAppliedSelection = this.selectedProposal;
    this.discard();
    this.outcome = 'applied';
    store.replace('Apply design proposal', { ...next, updatedAt: new Date().toISOString() });
    return true;
  }

  discard(): void {
    if (this.activeProposal) this.outcome = 'discarded';
    this.references.clear();
    this.creationIds.clear();
    this.geometryIds.clear();
    this.swatches.clear();
    this.swatchIds.clear();
    this.requested = [];
    this.included = [];
    this.kept = 0;
    this.dependencies = [];
    this.unadjusted = null;
    this.comparisonFade = null;
    this.previewRevision++;
    this.base = this.after = this.activeProposal = null;
    this.changedWalls.clear();
    this.changedRooms.clear();
    this.changedDefaultFloor = false;
    this.changedOpenings.clear();
    this.changedFixtures.clear();
    this.changedHiddenRegions.clear();
    this.changedCutouts.clear();
    this.changedCeilings.clear();
    this.previewCompareMode = 'after';
    this.notify();
  }
}
