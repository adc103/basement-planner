import { formatLength } from './units.js';
import type { Ray3 } from './pick.js';
import { wallEnds, cutoutBounds } from './ops.js';
import type { Plan } from './plan.js';
import { fixtureFootprint, fixtureTop } from './fixtures.js';
import { wallFootprints } from './wallGeometry.js';
import { holeFaceVertex } from './wallHoles.js';

/** Height of grab handles above the floor, inches: about waist height. */
export const HANDLE_HEIGHT_IN = 36;

export type VolumeBounds = {
  x: number;
  y: number;
  z: number;
  yaw: number;
  width: number;
  depth: number;
  height: number;
};
export type ResizeAxes = { sx: -1 | 0 | 1; sy: -1 | 0 | 1; top: boolean };
/** Side and top handles change a single dimension. Corner handles change both. */
export function resizeReadout(v: VolumeBounds, h: ResizeAxes): string {
  if (h.top) return 'Height ' + formatLength(v.height);
  if (h.sx && h.sy) return 'W ' + formatLength(v.width) + ' · D ' + formatLength(v.depth);
  return h.sx ? 'Width ' + formatLength(v.width) : 'Depth ' + formatLength(v.depth);
}

export type VolumeHandle = ResizeAxes & {
  kind: 'volume-resize';
  id: string;
  region: boolean;
  x: number;
  y: number;
  z: number;
};
/**
 * Moves the whole object: every selected fixture, pin and hidden area has one,
 * at its center. Planned furniture can also be grabbed directly.
 */
export type MoveHandle = {
  kind: 'object-move';
  target: 'fixture' | 'pin' | 'region';
  id: string;
  x: number;
  y: number;
  z: number;
};
/** Turns a box or hidden area about its own center (see volumeRotatePoint). */
export type RotateHandle = { kind: 'volume-rotate'; id: string; region: boolean; x: number; y: number; z: number };
export type Handle =
  | MoveHandle
  | VolumeHandle
  | RotateHandle
  | { kind: 'node'; nodeId: string; x: number; y: number; z: number }
  | { kind: 'wall'; wallId: string; x: number; y: number; z: number }
  | {
      kind: 'cutout-vertex';
      id: string;
      wallId: string;
      vertexIndex: number;
      faceSide?: 1 | -1;
      x: number;
      y: number;
      z: number;
    }
  | {
      kind: 'aperture';
      id: string;
      wallId: string;
      cutout: boolean;
      edge: string;
      faceSide?: 1 | -1;
      x: number;
      y: number;
      z: number;
    }
  | { kind: 'door'; openingId: string; wallId: string; x: number; y: number; z: number };

export const HANDLE_R_M = 0.035;

export function handleScale(h: Handle): number {
  if (h.kind === 'volume-resize') return .78;
  return h.kind === 'node' ? 1.2 : h.kind === 'volume-rotate' ? 1.3 : h.kind === 'object-move' ? 1.5 : 1;
}

/**
 * A grip in front of another wins a direct hit. Only use the wider aiming
 * tolerance when the pointer misses every grip. Use resting sizes so hover
 * animation cannot capture the pointer. Centers are in world meters.
 */
export function pickHandle(
  ray: Ray3,
  handles: readonly Handle[],
  centers: readonly { position: Ray3['origin'] }[],
): Handle | null {
  const { origin, dir } = ray;
  let direct: Handle | null = null, assisted: Handle | null = null;
  let depth = Infinity, directMiss = Infinity, closest = Infinity, assistedDepth = Infinity;
  for (let i = 0; i < handles.length; i++) {
    const p = centers[i].position;
    const x = p.x - origin.x, y = p.y - origin.y, z = p.z - origin.z;
    const t = x * dir.x + y * dir.y + z * dir.z;
    if (t <= 0) continue;
    const dx = x - dir.x * t, dy = y - dir.y * t, dz = z - dir.z * t;
    const miss = dx * dx + dy * dy + dz * dz;
    const reach = HANDLE_R_M * 1.6 + t * 0.02;
    if (miss >= reach * reach) continue;
    const h = handles[i];
    const radius = HANDLE_R_M * handleScale(h);
    if (miss <= radius * radius) {
      if (t < depth || (t === depth && miss < directMiss)) {
        direct = h;
        depth = t;
        directMiss = miss;
      }
    } else if (miss < closest || (miss === closest && t < assistedDepth)) {
      assisted = h;
      closest = miss;
      assistedDepth = t;
    }
  }
  return direct ?? assisted;
}

export function handleHint(h: Handle): string {
  switch (h.kind) {
    case 'node':
    case 'cutout-vertex': return 'Move corner';
    case 'wall': return 'Slide wall';
    case 'door': return 'Slide door';
    case 'volume-rotate': return 'Rotate';
    case 'object-move': return h.target === 'pin' ? 'Move pin' : 'Move';
    case 'volume-resize':
      if (h.top) return 'Height';
      return h.sx && h.sy ? 'Width and depth' : h.sx ? 'Width' : 'Depth';
    case 'aperture':
      if (h.edge === 'move') return h.cutout ? 'Move cutout' : 'Move opening';
      if (h.edge === 'left' || h.edge === 'right') return 'Width';
      if (h.edge === 'top') return 'Height';
      return h.edge === 'bottom' ? 'Move bottom edge' : 'Resize corner';
  }
}

/**
 * The grab handles for a selection (plan inches, z = height): a selected wall
 * gets one at each end (move that corner) and one in the middle (slide the
 * wall); a selected door gets one at its center (slide it along the wall).
 * Nothing else can be dragged, so a stray pinch never moves the plan.
 */
export function handlesFor(plan: Plan, kind: string, id: string, faceSide: 1 | -1 = 1): Handle[] {
  if (kind === 'fixture') {
    const f = plan.fixtures.find((x) => x.id === id);
    if (f && !f.locked && f.shape === 'point')
      return [{ kind: 'object-move', target: 'pin', id, x: f.x, y: f.y, z: f.z }];
    if (f && !f.locked && f.shape === 'rect') {
      const poly = fixtureFootprint(plan, f);
      if (!poly.length) return [];
      const c = poly.reduce((s, p) => ({ x: s.x + p.x / poly.length, y: s.y + p.y / poly.length }), { x: 0, y: 0 });
      return [{ kind: 'object-move', target: 'fixture', id, ...c, z: f.z + f.height / 2 }];
    }
  }
  if (kind === 'fixture' || kind === 'hidden-region') {
    const region = kind === 'hidden-region';
    const volume = volumeBounds(plan, id, region);
    if (!volume) return [];
    const move: MoveHandle = {
      kind: 'object-move',
      target: region ? 'region' : 'fixture',
      id,
      x: volume.x,
      y: volume.y,
      z: volume.z + volume.height / 2,
    };
    const result: VolumeHandle[] = [];
    for (const sx of [-1, 0, 1] as const)
      for (const sy of [-1, 0, 1] as const) {
        // Sides resize one way, corners both (no controller needed for either).
        if (sx !== 0 || sy !== 0)
          result.push({
            kind: 'volume-resize',
            id,
            region,
            sx,
            sy,
            top: false,
            ...volumeHandlePoint(volume, { sx, sy, top: false }),
          });
      }
    result.push({
      kind: 'volume-resize',
      id,
      region,
      sx: 0,
      sy: 0,
      top: true,
      ...volumeHandlePoint(volume, { sx: 0, sy: 0, top: true }),
    });
    return [move, ...result, { kind: 'volume-rotate', id, region, ...volumeRotatePoint(volume) }];
  }
  if (kind === 'wall') {
    const w = plan.walls.find((x) => x.id === id);
    if (!w || w.locked) return [];
    const { a, b } = wallEnds(plan, w);
    const z = Math.min(HANDLE_HEIGHT_IN, w.height - 6);
    return [
      { kind: 'node', nodeId: w.a, x: a.x, y: a.y, z },
      { kind: 'node', nodeId: w.b, x: b.x, y: b.y, z },
      { kind: 'wall', wallId: w.id, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z },
    ];
  }
  if (kind === 'door' || kind === 'cutout') {
    const o = kind === 'door' ? plan.openings.find((x) => x.id === id) : undefined;
    const c = kind === 'cutout' ? plan.cutouts.find((x) => x.id === id) : undefined;
    const w = plan.walls.find((x) => x.id === (o?.wallId ?? c?.wallId));
    if (!w || w.locked || o?.locked || c?.locked || (!o && !c)) return [];
    const fp = wallFootprints(plan).get(w.id);
    if (!fp) return [];
    const side = c ? faceSide : 0;
    const bounds = c
      ? cutoutBounds(c)
      : { u: o!.offset - o!.width / 2, v: o!.sill, width: o!.width, height: o!.height };
    const at = (u: number, z: number, edge: string): Handle => ({
      kind: 'aperture',
      id,
      wallId: w.id,
      cutout: !!c,
      edge,
      faceSide: c ? faceSide : undefined,
      ...holeFaceVertex(fp, { u, v: z }, side).p,
      z,
    });
    const { u, v, width, height } = bounds;
    const rectangle =
      c?.points.length === 4 &&
      c.points.every((p, i, points) => {
        const next = points[(i + 1) % points.length]!;
        return (
          (p.u === u || p.u === u + width) && (p.v === v || p.v === v + height) && (p.u === next.u) !== (p.v === next.v)
        );
      });
    if (c && !rectangle)
      return [
        at(u + width / 2, v + height / 2, 'move'),
        ...c.points.map((p, vertexIndex): Handle => ({
          kind: 'cutout-vertex',
          id,
          wallId: w.id,
          vertexIndex,
          faceSide,
          ...holeFaceVertex(fp, p, side).p,
          z: p.v,
        })),
      ];
    const result = [
      at(u, v + height / 2, 'left'),
      at(u + width, v + height / 2, 'right'),
      at(u + width / 2, v + height, 'top'),
    ];
    if (c || o?.type !== 'door') result.push(at(u + width / 2, v, 'bottom'));
    if (c)
      result.push(
        at(u, v, 'left-bottom'),
        at(u + width, v, 'right-bottom'),
        at(u, v + height, 'left-top'),
        at(u + width, v + height, 'right-top'),
      );
    result.unshift(at(u + width / 2, v + height / 2, 'move'));
    return result;
  }
  return [];
}

/** Distance between the door's edges and the ends of its wall, inches. */
export function doorClearances(plan: Plan, openingId: string): { fromA: number; fromB: number } | null {
  const o = plan.openings.find((x) => x.id === openingId);
  const w = o && plan.walls.find((x) => x.id === o.wallId);
  if (!o || !w) return null;
  const { a, b } = wallEnds(plan, w);
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  return { fromA: o.offset - o.width / 2, fromB: len - o.offset - o.width / 2 };
}

/** Rectangular bounds shared by rendering and face-center handles. */
export function volumeBounds(plan: Plan, id: string, region: boolean): VolumeBounds | undefined {
  if (region) {
    const r = plan.hiddenRegions.find((x) => x.id === id);
    return r && !r.locked ? r : undefined;
  }
  const f = plan.fixtures.find((x) => x.id === id);
  return f?.shape === 'box' && !f.locked ? { ...f, height: fixtureTop(plan, f) - f.z } : undefined;
}
export function volumeHandlePoint(v: VolumeBounds, h: ResizeAxes): { x: number; y: number; z: number } {
  const c = Math.cos(v.yaw),
    s = Math.sin(v.yaw),
    u = (h.sx * v.width) / 2,
    w = (h.sy * v.depth) / 2;
  return { x: v.x + c * u - s * w, y: v.y + s * u + c * w, z: v.z + v.height * (h.top ? 1 : 0.5) };
}
/** How far the turn handle stands out past the box's back edge, inches. */
export const ROTATE_HANDLE_OFFSET_IN = 10;

/** The turn handle: level with the top, out past the middle of the box's +depth side. */
export function volumeRotatePoint(v: VolumeBounds): { x: number; y: number; z: number } {
  const w = v.depth / 2 + ROTATE_HANDLE_OFFSET_IN;
  return { x: v.x - Math.sin(v.yaw) * w, y: v.y + Math.cos(v.yaw) * w, z: v.z + v.height };
}

/** Angle of a plan point around a center, radians. */
export function angleAround(center: { x: number; y: number }, p: { x: number; y: number }): number {
  return Math.atan2(p.y - center.y, p.x - center.x);
}

/**
 * The box's yaw after the turn handle moved from `startAngle` to `angle`
 * around its center (both from angleAround), the change wrapped to the
 * shortest way round so crossing +-180 degrees doesn't spin it.
 */
export function rotatedYaw(startYaw: number, startAngle: number, angle: number): number {
  let d = angle - startAngle;
  d = Math.atan2(Math.sin(d), Math.cos(d));
  return startYaw + d;
}

/** Local-axis resize: the opposite side and the bottom remain fixed. */
export function resizeVolume(
  v: VolumeBounds,
  h: ResizeAxes,
  dx: number,
  dy: number,
  dz: number,
  region: boolean,
): VolumeBounds {
  const c = Math.cos(v.yaw),
    s = Math.sin(v.yaw),
    min = region ? 6 : 0.25,
    max = region ? 240 : 2400;
  const clamp = (n: number) => Math.max(min, Math.min(max, Math.round(n * 4) / 4));
  const width = h.sx ? clamp(v.width + h.sx * (dx * c + dy * s)) : v.width;
  const depth = h.sy ? clamp(v.depth + h.sy * (-dx * s + dy * c)) : v.depth;
  const height = h.top ? clamp(v.height + dz) : v.height;
  const u = (h.sx * (width - v.width)) / 2,
    w = (h.sy * (depth - v.depth)) / 2;
  return { ...v, x: v.x + c * u - s * w, y: v.y + s * u + c * w, width, depth, height };
}
