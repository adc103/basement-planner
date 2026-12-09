import { BUILTIN_MODELS } from './builtinModels.js';
import { ceilingFor } from './ceiling.js';
import { fixtureFootprint, fixtureSoffits, fixtureTop } from './fixtures.js';
import type { SpatialMark } from './marks.js';
import { wallEnds, wallLength } from './ops.js';
import type { Plan } from './plan.js';
import { faceAt, findRoomFaces, openSpot, resolveRooms } from './rooms.js';
import { materialTakeoff } from './takeoff.js';

export interface AISelection { kind: string; id: string }

const sorted = <T extends { id: string }>(items: readonly T[]) =>
  [...items].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const inches = (value: number) => Math.round(value * 100) / 100;
const xy = (p: { x: number; y: number }) => [inches(p.x), inches(p.y)];

/** JSON-ready design context. All geometry, including clearance dimensions, is in plan inches. */
export function buildAIContext(plan: Plan, marks: readonly SpatialMark[], selection: AISelection | null) {
  const walls = sorted(plan.walls).map((w) => {
    const { a, b } = wallEnds(plan, w);
    return { id: w.id, a: xy(a), b: xy(b), thickness: inches(w.thickness), length: inches(wallLength(plan, w)), height: inches(w.height), kind: w.kind,
      removed: w.demolish, locked: w.locked, paint: w.paint };
  });
  const openings = sorted(plan.openings).map((o) => ({
    id: o.id, wall: o.wallId, type: o.type, kind: o.kind, offset: inches(o.offset), width: inches(o.width),
    height: inches(o.height), sill: inches(o.sill), hinge: o.hinge, swing: o.swing, locked: o.locked,
  }));
  const fixtures = sorted(plan.fixtures).map((f) => {
    const poly = fixtureFootprint(plan, f);
    const xs = poly.length ? poly.map((p) => p.x) : [f.x];
    const ys = poly.length ? poly.map((p) => p.y) : [f.y];
    const top = fixtureTop(plan, f);
    return { id: f.id, shape: f.shape, category: f.category, label: f.label, kind: f.kind, locked: f.locked,
      attachment: f.attachment, size: [f.width, f.depth, top - f.z].map(inches),
      bounds: [[Math.min(...xs), Math.min(...ys), f.z], [Math.max(...xs), Math.max(...ys), top]].map((p) => p.map(inches)),
      assetId: f.assetId, materialId: f.materialId };
  });
  const faces = findRoomFaces(plan);
  const resolved = resolveRooms(plan, faces);
  const named = new Set(resolved.map(({ face }) => face));
  const unnamedRooms = faces.filter((face) => !named.has(face)).sort((a, b) => a.key < b.key ? -1 : 1).flatMap((face) => {
    const seed = xy(openSpot(face.inner, face.holes));
    return faceAt(faces, { x: seed[0], y: seed[1] }) === face ? [{ seed, areaSqFt: inches(face.areaSqFt) }] : [];
  });
  const takeoff = materialTakeoff(plan, resolved);
  const selectedAsset = selection?.kind === 'fixture' || selection?.kind === 'pin' || selection?.kind === 'soffit'
    ? plan.fixtures.find(({ id }) => id === selection.id)?.assetId : undefined;
  const models = sorted(Object.entries({ ...BUILTIN_MODELS, ...plan.models }).map(([id, model]) => ({
    id, bounds: model.bounds, partCount: model.parts.length,
    ...(id === selectedAsset && Object.hasOwn(plan.models, id) ? { materials: model.materials, parts: model.parts } : {}),
  })));
  const ceiling = {
    joistHeight: plan.settings.joistHeight,
    rooms: sorted(resolved.map(({ room, face }) => {
      const info = ceilingFor(plan, room, face?.outline ?? null);
      return { id: room.id, ceilingType: info.type, ceilingHeight: info.height, ceilingPaint: room.ceilingPaint };
    })),
    soffits: sorted(fixtureSoffits(plan)).map(({ id, bottom }) => ({ id, bottom: inches(bottom) })),
  };
  const cutouts = sorted(plan.cutouts).map(({ id, wallId, points }) => {
    const u = points.map((p) => p.u), v = points.map((p) => p.v);
    const bottom = Math.min(...v), left = Math.min(...u);
    return { id, wallId, offset: inches(left), width: inches(Math.max(...u) - left),
      height: inches(Math.max(...v) - bottom), bottom: inches(bottom) };
  });
  const rooms = resolved.map(({ room, face }) => ({
    id: room.id, label: room.name, finish: room.finish, seed: xy(room.seed), inner: face?.inner.map(xy) ?? null,
    holes: face?.holes.map((hole) => hole.map(xy)) ?? [],
  }));
  const toA = (o: Plan['openings'][number]) => o.offset - o.width / 2;
  const toB = (o: Plan['openings'][number]) => o.offset + o.width / 2;
  const doors = sorted(plan.openings).flatMap((door) => {
    const wall = plan.walls.find((w) => w.id === door.wallId);
    if (door.type !== 'door' || !wall) return [];
    const neighbors = plan.openings.filter((o) => o.wallId === wall.id && o.id !== door.id);
    const a = toA(door) - Math.max(0, ...neighbors.filter((o) => o.offset < door.offset).map(toB));
    const b = Math.min(wallLength(plan, wall), ...neighbors.filter((o) => o.offset > door.offset).map(toA)) - toB(door);
    return [{ id: door.id, toA: inches(a), toB: inches(b), swingRadius: inches(door.width) }];
  });
  // Planning envelopes. Panel manufacturer, service voltage and jurisdiction can change the required workspace.
  const panels = sorted(plan.fixtures).filter((f) => f.category === 'panel').map((f) => ({
    id: f.id, origin: panelOrigin(plan, f).map(inches), wall: f.attachment.kind === 'wall' ? f.attachment.wallId : null,
    side: f.attachment.kind === 'wall' ? f.attachment.side : null,
    planningEnvelope: [Math.max(30, inches(f.width)), 36, Math.max(78, inches(fixtureTop(plan, f)))],
  }));
  return { revision: [plan.createdAt, plan.updatedAt], units: 'in', rooms: sorted(rooms), unnamedRooms, walls, openings, fixtures, cutouts, ceiling, models,
    takeoff: { studs: takeoff.studs, plateFeet: inches(takeoff.plateFeet), drywallSheets: takeoff.drywallSheets,
      flooring: takeoff.flooring.map((entry) => ({ ...entry, areaSqFt: inches(entry.areaSqFt) })) },
    marks: marks.map((m) => m.kind === 'area'
      ? { id: m.id, kind: m.kind, surface: m.surface, points: m.points.map((p) => p.map(inches)), normal: m.normal }
      : { id: m.id, kind: m.kind, surface: m.surface, point: [m.x, m.y, m.z].map(inches), normal: m.normal }),
    selection, clearances: { doors, panels, narrowHallways: takeoff.narrowHallways
      .map(({ name, clearIn }) => ({ name, clearIn: inches(clearIn) }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.clearIn - b.clearIn)) } };
}

function panelOrigin(plan: Plan, fixture: Plan['fixtures'][number]) {
  if (fixture.shape === 'rect') {
    const p = fixtureFootprint(plan, fixture);
    if (p.length) return [p.reduce((sum, v) => sum + v.x / p.length, 0), p.reduce((sum, v) => sum + v.y / p.length, 0), fixture.z];
  }
  return [fixture.x, fixture.y, fixture.z];
}
