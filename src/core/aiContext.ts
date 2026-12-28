import { importedFixture, observedFixture } from './scene-fusion.js';
import { coveredByHiddenRegion } from './hidden-regions.js';
import { isScriptModel } from './proceduralModel.js';
import { worldToPlan, type PlanTransform } from './alignment.js';
import { pickFixture, pickWall, type Ray3 } from './pick.js';
import { INCH_M } from './units.js';
import { BUILTIN_MODELS } from './builtinModels.js';
import { ceilingFor } from './ceiling.js';
import { fixtureFootprint, fixtureSoffits, fixtureTop } from './fixtures.js';
import type { SpatialMark } from './marks.js';
import { wallEnds, wallLength } from './ops.js';
import type { Plan } from './plan.js';
import { faceAt, findRoomFaces, openSpot, resolveRooms } from './rooms.js';
import { isConcreteBacked, materialTakeoff } from './takeoff.js';

export interface AIViewer {
  position: number[];
  forward: number[];
  right: number[];
  inFrontPoint: [number, number];
  facingViewerYaw: number;
  awayFromViewerYaw: number;
  roomId: string | null;
  unnamedRoomSeed: number[] | null;
  lookingAt: { kind: 'wall' | 'fixture' | 'floor'; id?: string; point: number[]; distanceIn: number } | null;
}

export function buildViewerContext(plan: Plan, transform: PlanTransform, gaze: Ray3, heading = gaze.dir): AIViewer {
  const at = worldToPlan(transform, gaze.origin);
  const c = Math.cos(transform.theta),
    s = Math.sin(transform.theta);
  const fx = c * heading.x + s * heading.z,
    fy = -s * heading.x + c * heading.z;
  const length = Math.hypot(fx, fy);
  const forward = length > 1e-6 ? [fx / length, fy / length] : [0, -1];
  const faces = findRoomFaces(plan);
  const face = faceAt(faces, at);
  let advance = 60;
  if (face) {
    // Intersect the line of sight with the nearest boundary in each direction.
    // A viewer already within 18 inches of the forward wall may need to place
    // the object slightly behind them, rather than returning an unsafe point.
    let ahead = Infinity,
      behind = -Infinity;
    for (const loop of [face.inner, ...face.holes]) {
      for (let i = 0; i < loop.length; i++) {
        const a = loop[i]!,
          b = loop[(i + 1) % loop.length]!;
        const ex = b.x - a.x,
          ey = b.y - a.y;
        const cross = forward[0] * ey - forward[1] * ex;
        if (Math.abs(cross) < 1e-9) continue;
        const ax = a.x - at.x,
          ay = a.y - at.y;
        const t = (ax * ey - ay * ex) / cross;
        const u = (ax * forward[1] - ay * forward[0]) / cross;
        if (u < 0 || u > 1) continue;
        if (t >= 0) ahead = Math.min(ahead, t);
        else behind = Math.max(behind, t);
      }
    }
    const near = behind + 18,
      far = ahead - 18;
    advance = near <= far ? Math.max(near, Math.min(60, far)) : (behind + ahead) / 2;
    if (!Number.isFinite(advance)) advance = 60;
  }
  const room = face ? resolveRooms(plan, faces).find((entry) => entry.face === face)?.room : undefined;
  const floorDistance = gaze.dir.y < -0.0001 && gaze.origin.y >= 0 ? -gaze.origin.y / gaze.dir.y : Infinity;
  const max = Math.min(15, floorDistance);
  const wall = pickWall(plan, transform, gaze, max, false, () => true);
  const fixture = pickFixture(plan, transform, gaze, wall?.distance ?? max, f =>
    f.shape!=='point' && !plan.hiddenRegions.some(r=>r.fixtureId===f.id) &&
    (f.shape!=='rect' || plan.walls.some(w=>w.id===f.attachment.wallId && !w.demolish)));
  const distance = fixture?.distance ?? wall?.distance ?? floorDistance;
  let lookingAt: AIViewer['lookingAt'] = null;
  if (distance >= 0 && distance <= 15) {
    const position = worldToPlan(transform, {
      x: gaze.origin.x + gaze.dir.x * distance,
      z: gaze.origin.z + gaze.dir.z * distance,
    });
    lookingAt = {
      kind: fixture ? 'fixture' : wall ? 'wall' : 'floor',
      ...(fixture ? { id: fixture.fixture.id } : wall ? { id: wall.wall.id } : {}),
      point: [inches(position.x), inches(position.y), inches((gaze.origin.y + gaze.dir.y * distance) / INCH_M)],
      distanceIn: inches(distance / INCH_M),
    };
  }
  return {
    position: [inches(at.x), inches(at.y), inches(gaze.origin.y / INCH_M)],
    inFrontPoint: [inches(at.x + forward[0] * advance), inches(at.y + forward[1] * advance)],
    facingViewerYaw: Math.round(Math.atan2(forward[0], -forward[1]) * 1000) / 1000,
    awayFromViewerYaw: Math.atan2(-forward[0], forward[1]),
    forward,
    right: [-forward[1], forward[0]],
    roomId: room?.id ?? null,
    unnamedRoomSeed: face && !room ? xy(openSpot(face.inner, face.holes)) : null,
    lookingAt,
  };
}

export type AIPhotoSurfaceHit = {
  source?: 'scan-box'|'scan-plane'|'depth';
  depthCheck?: 'consistent'|'conflict'|'mixed'|'depth-only'|'unavailable';
  kind: 'surface';
  point: [number, number, number];
  distanceIn: number;
  semanticLabel?: string;
  surfaceSizeIn?: [number,number];
  objectSizeIn?: [number, number, number];
};
export interface AIDetectedObject {
  id?: string;
  floorId?: string;
  floorIn?: number;
  sameFloorAsViewer?: boolean;
  footprint?: {x:number;y:number}[];
  yaw?: number;
  topIn?: number;
  source?: 'plane'|'mesh'|'plane+mesh';
  label: string;
  center: [number, number, number];
  size: [number, number, number];
}
export interface AIPhotoContext {
  questTableCorners?:boolean;
  questPhotoPoints?:boolean;
  /** Pose is the headset. Only a paired XR view image has registered pixels. */
  registration?: 'head-direction-only'|'xr-view';
  depthView?:{width:number;height:number;target:[number,number];source:'view-center'|'physical-pointer'|'head-direction';pointer?:[number,number];unchecked?:boolean};
  framePixels?: [number,number];
  gazeDirection?: [number,number,number];
  physicalHit?: AIPhotoSurfaceHit | null;
  pointerHit?:{epoch:number;point:[number,number,number];nearAim:boolean;scan?:AIPhotoSurfaceHit};
  planHit?: {
    kind: 'fixture'|'wall'|'floor'; id?:string; point:[number,number,number]; distanceIn:number;
    origin:'planned'|'existing'|'assumed-floor'; fixtureSizeIn?:[number,number,number];
  } | null;
  cameraPosition: [number, number, number];
  lookDirection: [number, number];
  roomId: string | null;
  centerHit: {
    kind: 'fixture' | 'wall' | 'surface' | 'floor';
    id?: string;
    point: [number, number, number];
    distanceIn: number;
    fixtureSizeIn?: [number, number, number];
    semanticLabel?: string;
    objectSizeIn?: [number, number, number];
  } | null;
}

/** Keep the model and physical sensing separate even when a planned item intersects the head ray. */
export function buildPhotoContext(
  plan: Plan,
  transform: PlanTransform,
  gaze: Ray3,
  heading = gaze.dir,
  envHit?: AIPhotoSurfaceHit | null,
): AIPhotoContext {
  const viewer = buildViewerContext(plan, transform, gaze, heading);
  const hit = viewer.lookingAt;
  const fixture = hit?.kind === 'fixture' ? plan.fixtures.find((f) => f.id === hit.id) : undefined;
  const wall = hit?.kind==='wall' ? plan.walls.find(w=>w.id===hit.id) : undefined;
  const planHit: AIPhotoContext['planHit'] = hit ? {
    ...hit, point:hit.point as [number,number,number],
    origin:hit.kind==='floor'?'assumed-floor':(fixture ?? wall)?.kind==='new'?'planned':'existing',
    ...(fixture ? {fixtureSizeIn:[inches(fixture.width),inches(fixture.depth),
      inches(fixtureTop(plan,fixture)-fixture.z)] as [number,number,number]} : {})
  } : null;
  let physicalHit: AIPhotoSurfaceHit|null=null;
  if (envHit && Number.isFinite(envHit.distanceIn) && envHit.distanceIn>0 && envHit.point.every(Number.isFinite)) {
    const {objectSizeIn,surfaceSizeIn,...surface}=envHit;
    physicalHit={...surface,point:envHit.point.map(inches) as [number,number,number],distanceIn:inches(envHit.distanceIn)};
    if(surfaceSizeIn?.every(n=>Number.isFinite(n)&&n>0)&&surface.source==='scan-plane'&&surface.depthCheck!=='mixed'&&surface.depthCheck!=='conflict')
      physicalHit.surfaceSizeIn=[inches(surfaceSizeIn[0]),inches(surfaceSizeIn[1])];
    if (objectSizeIn?.every(x=>Number.isFinite(x) && x>0) && surface.source==='scan-box' &&
        surface.depthCheck!=='conflict' && surface.depthCheck!=='mixed')
      physicalHit.objectSizeIn=objectSizeIn.map(inches) as [number,number,number];
  }
  const centerHit = physicalHit && (!planHit || physicalHit.distanceIn<planHit.distanceIn) ? physicalHit : planHit;
  const c=Math.cos(transform.theta), s=Math.sin(transform.theta);
  return {
    registration:'head-direction-only', physicalHit, planHit,
    gazeDirection:[gaze.dir.x*c+gaze.dir.z*s,gaze.dir.z*c-gaze.dir.x*s,gaze.dir.y],
    cameraPosition: viewer.position as [number, number, number],
    lookDirection: viewer.forward as [number, number],
    roomId: viewer.roomId,
    centerHit,
  };
}

export interface AISelection {
  kind: string;
  id: string;
}

const sorted = <T extends { id: string }>(items: readonly T[]) =>
  [...items].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
const EMPTY_IDS = new Set<string>();
const inches = (value: number) => Math.round(value * 100) / 100;
const xy = (p: { x: number; y: number }) => [inches(p.x), inches(p.y)];

/** JSON-ready design context. All geometry, including clearance dimensions, is in plan inches. */
export function buildAIContext(
  plan: Plan,
  marks: readonly SpatialMark[],
  selection: AISelection | null,
  viewer: AIViewer | null = null,
  detectedObjects: readonly AIDetectedObject[] = [],
  hasCapture = false,
  requestedModels: ReadonlySet<string> = EMPTY_IDS,
) {
  const walls = sorted(plan.walls).map((w) => {
    const { a, b } = wallEnds(plan, w);
    return {
      id: w.id,
      a: xy(a),
      b: xy(b),
      thickness: inches(w.thickness),
      length: inches(wallLength(plan, w)),
      height: inches(w.height),
      kind: w.kind,
      removed: w.demolish,
      locked: w.locked,
      concreteBacked: isConcreteBacked(plan, w),
      source: w.source,
      paint: w.paint,
      materialId: w.materialId,
      studSize: w.framing.studSize,
    };
  });
  const openings = sorted(plan.openings).map((o) => ({
    id: o.id,
    wall: o.wallId,
    type: o.type,
    kind: o.kind,
    offset: inches(o.offset),
    width: inches(o.width),
    height: inches(o.height),
    sill: inches(o.sill),
    scanned: o.fromScan,
    hinge: o.hinge,
    swing: o.swing,
    ...(o.type === 'door' && { look: o.look, materialId: o.materialId }),
    locked: o.locked,
  }));
  const links=new Map(detectedObjects.map(o=>[o,importedFixture(plan,o)?.id]));
  const memoryLinks=new Map(detectedObjects.map(o=>[o,observedFixture(plan.roomMemory?.objects??[],o)?.id]));
  const seen=new Set([...links.values(),...memoryLinks.values()]);
  const status=(f:Plan['fixtures'][number])=>seen.has(f.id)?'observed':
    f.observation?.state==='ambiguous'?'ambiguous':'last known';
  const fixtures = sorted(plan.fixtures).map((f) => {
    const poly = fixtureFootprint(plan, f);
    const xs = poly.length ? poly.map((p) => p.x) : [f.x];
    const ys = poly.length ? poly.map((p) => p.y) : [f.y];
    const top = fixtureTop(plan, f);
    return {
      id: f.id,
      shape: f.shape,
      category: f.category,
      label: f.label,
      kind: f.kind,
      locked: f.locked,
      source: f.source,
      ...(f.scanKey && {physicalStatus:status(f),corrected:f.source==='manual'}),
      attachment: f.attachment,
      yaw: f.shape === 'box' ? f.yaw : undefined,
      size: [f.width, f.depth, top - f.z].map(inches),
      bounds: [
        [Math.min(...xs), Math.min(...ys), f.z],
        [Math.max(...xs), Math.max(...ys), top],
      ].map((p) => p.map(inches)),
      assetId: f.assetId,
      materialId: f.materialId,
      partMaterials: f.partMaterials,
      hiddenBy: plan.hiddenRegions.find((r) => r.fixtureId === f.id)?.id,
    };
  });
  const faces = findRoomFaces(plan);
  const resolved = resolveRooms(plan, faces);
  const named = new Set(resolved.map(({ face }) => face));
  const unnamedRooms = faces
    .filter((face) => !named.has(face))
    .sort((a, b) => (a.key < b.key ? -1 : 1))
    .flatMap((face) => {
      const seed = xy(openSpot(face.inner, face.holes));
      return faceAt(faces, { x: seed[0], y: seed[1] }) === face ? [{ seed, areaSqFt: inches(face.areaSqFt) }] : [];
    });
  const takeoff = materialTakeoff(plan, resolved, faces);
  const selectedAsset =
    selection?.kind === 'fixture' ? plan.fixtures.find(({ id }) => id === selection.id)?.assetId : undefined;
  const recent = new Set(Object.keys(plan.models).slice(-6));
  const models = sorted(
    Object.entries({ ...BUILTIN_MODELS, ...plan.models }).map(([id, model]) => ({
      id,
      bounds: model.bounds,
      partCount: isScriptModel(model) ? 0 : model.parts.length,
      ...(isScriptModel(model) ? { kind: 'script' } : {}),
      ...(isScriptModel(model)
        ? id === selectedAsset || requestedModels.has(id)
          ? { code: model.code }
          : {}
        : id === selectedAsset || requestedModels.has(id) || recent.has(id)
          ? { materials: model.materials, parts: model.parts }
          : {}),
    })),
  );
  const ceiling = {
    joistHeight: plan.settings.joistHeight,
    rooms: sorted(
      resolved.map(({ room, face }) => {
        const info = ceilingFor(plan, room, face?.outline ?? null);
        return {
          id: room.id,
          ceilingType: info.type,
          ceilingHeight: info.height,
          ceilingPaint: room.ceilingPaint,
          ceilingMaterialId: room.ceilingMaterialId,
        };
      }),
    ),
    soffits: sorted(fixtureSoffits(plan)).map(({ id, bottom }) => ({ id, bottom: inches(bottom) })),
  };
  const cutouts = sorted(plan.cutouts).map(({ id, wallId, points, color }) => {
    const u = points.map((p) => p.u),
      v = points.map((p) => p.v);
    const bottom = Math.min(...v),
      left = Math.min(...u);
    return {
      id,
      wallId,
      color,
      points: points.map(({ u, v }) => [inches(u), inches(v)]),
      offset: inches(left),
      width: inches(Math.max(...u) - left),
      height: inches(Math.max(...v) - bottom),
      bottom: inches(bottom),
    };
  });
  const rooms = resolved.map(({ room, face }) => ({
    id: room.id,
    label: room.name,
    finish: room.finish,
    floorMaterialId: room.floorMaterialId,
    ceilingMaterialId: room.ceilingMaterialId,
    seed: xy(room.seed),
    inner: face?.inner.map(xy) ?? null,
    holes: face?.holes.map((hole) => hole.map(xy)) ?? [],
    areaSqFt: face ? inches(face.areaSqFt) : null,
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
  const panels = sorted(plan.fixtures)
    .filter((f) => f.category === 'panel')
    .map((f) => ({
      id: f.id,
      origin: panelOrigin(plan, f).map(inches),
      wall: f.attachment.kind === 'wall' ? f.attachment.wallId : null,
      side: f.attachment.kind === 'wall' ? f.attachment.side : null,
      planningEnvelope: [Math.max(30, inches(f.width)), 36, Math.max(78, inches(fixtureTop(plan, f)))],
    }));
  const measures = sorted(plan.measures).map(({ id, a, b, truth,subject,physicalId,adjusted }) => ({
    ...(subject && {subject}), ...(physicalId && {physicalId}), ...(adjusted && {adjusted}),
    id,
    a: [a.x, a.y, a.z].map(inches),
    b: [b.x, b.y, b.z].map(inches),
    distanceIn: inches(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)),
    measuredIn: truth === null ? null : inches(truth),
  }));
  return {
    designBrief: plan.designBrief,
    ...(plan.roomMemory?.objects.length && {rememberedObjects:plan.roomMemory.objects
      .filter(f=>!seen.has(f.id)).slice(0,64).map(f=>({id:f.id,label:f.label,physicalStatus:status(f),
        center:[f.x,f.y,f.z+f.height/2].map(inches),size:[f.width,f.depth,f.height].map(inches)}))}),
    measures,
    revision: [plan.createdAt, plan.updatedAt],
    units: 'in',
    rooms: sorted(rooms),
    unnamedRooms,
    walls,
    openings,
    fixtures,
    cutouts,
    ceiling,
    models,
    materials: sorted(Object.entries(plan.materials).map(([id, material]) => ({ id, ...material }))),
    takeoff: {
      studs: takeoff.studs,
      plateFeet: inches(takeoff.plateFeet),
      drywallSheets: takeoff.drywallSheets,
      flooring: takeoff.flooring.map((entry) => ({ ...entry, areaSqFt: inches(entry.areaSqFt) })),
    },
    marks: marks.map((m) =>
      m.kind === 'area'
        ? { id: m.id, kind: m.kind, surface: m.surface, points: m.points.map((p) => p.map(inches)), normal: m.normal }
        : { id: m.id, kind: m.kind, surface: m.surface, point: [m.x, m.y, m.z].map(inches), normal: m.normal },
    ),
    selection,
    viewer,
    hiddenRegions: plan.hiddenRegions,
    hasCapture,
    ...(detectedObjects.length
      ? {
          detectedObjects: detectedObjects
            .filter((object) => !plan.hiddenRegions.some((r) => coveredByHiddenRegion(r, object.center, object.size, object.footprint)))
            .map((object) => ({
              ...object,
              fixtureId: links.get(object),
              ...(memoryLinks.get(object) && {physicalId:memoryLinks.get(object)}),
              ...(object.footprint && {footprint:object.footprint.map(p=>[inches(p.x),inches(p.y)])}),
              ...(object.yaw!=null && {yaw:Math.round(object.yaw*10000)/10000}),
              ...(object.floorIn!=null && {floorIn:inches(object.floorIn)}),
              ...(object.topIn!=null && {topIn:inches(object.topIn)}),
              center: object.center.map(inches),
              size: object.size.map(inches),
            })),
        }
      : {}),
    defaultFloorFinish: plan.settings.defaultFloorFinish,
    defaultFloorMaterialId: plan.settings.defaultFloorMaterialId,
    wallHeight: plan.settings.wallHeight,
    clearances: {
      doors,
      panels,
      narrowHallways: takeoff.narrowHallways
        .map(({ name, clearIn }) => ({ name, clearIn: inches(clearIn) }))
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.clearIn - b.clearIn)),
    },
  };
}

function panelOrigin(plan: Plan, fixture: Plan['fixtures'][number]) {
  if (fixture.shape === 'rect') {
    const p = fixtureFootprint(plan, fixture);
    if (p.length)
      return [p.reduce((sum, v) => sum + v.x / p.length, 0), p.reduce((sum, v) => sum + v.y / p.length, 0), fixture.z];
  }
  return [fixture.x, fixture.y, fixture.z];
}
