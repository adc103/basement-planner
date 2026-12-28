import { ROOM_COLOR } from './room-colors.js';
import { RENDER_ORDER } from '../plan/surface-style.js';
import {
  BufferGeometry,
  DoubleSide,
  Group,
  LineDashedMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  RingGeometry,
  SphereGeometry,
  Vector3,
  type World,
} from '@iwsdk/core';
import { RibbonStroke } from './ribbon-stroke.js';
import { planToWorld } from '../core/alignment.js';
import { add, norm, scale, sub, type Vec2 } from '../core/geom2d.js';
import type { SnapKind, SnapResult } from '../core/snapping.js';
import { INCH_M } from '../core/units.js';
import { appContext } from '../app/context.js';
import { setPositions, reservePositions, updateDashDistances } from './dynamic-geometry.js';

/** Snapped to anything is one color: it lined up. Until then the dot is the pointing color, which shows on light and dark floors. */
export const SNAP_COLOR: Record<SnapKind, number> = {
  endpoint: ROOM_COLOR.aligned,
  midpoint: ROOM_COLOR.aligned,
  intersection: ROOM_COLOR.aligned,
  edge: ROOM_COLOR.aligned,
  follow: ROOM_COLOR.aligned,
  angle: ROOM_COLOR.aligned,
  perpendicular: ROOM_COLOR.aligned,
  extension: ROOM_COLOR.aligned,
  grid: ROOM_COLOR.pick,
  free: ROOM_COLOR.pick,
} as Record<SnapKind, number>;

/** How far a guide line runs past the snapped point, meters. */
const GUIDE_REACH_M = 0.6;

/** Segments in the curved pointer. */
export const CURVE_SEGMENTS = 16;

export function writePointerCurve(positions: Float32Array, from: Vector3, to: Vector3, dir?: Vector3): void {
  const segments = positions.length / 6;
  const reach = from.distanceTo(to) * 0.5;
  const cx = dir ? from.x + dir.x * reach : (from.x + to.x) / 2;
  const cy = dir ? from.y + dir.y * reach : (from.y + to.y) / 2;
  const cz = dir ? from.z + dir.z * reach : (from.z + to.z) / 2;
  let x = from.x, y = from.y, z = from.z;
  for (let i = 0; i < segments; i++) {
    const k = i * 6;
    positions[k] = x;
    positions[k + 1] = y;
    positions[k + 2] = z;
    const t = (i + 1) / segments;
    const u = 1 - t;
    x = u * u * from.x + 2 * u * t * cx + t * t * to.x;
    y = u * u * from.y + 2 * u * t * cy + t * t * to.y;
    z = u * u * from.z + 2 * u * t * cz + t * t * to.z;
    positions[k + 3] = x;
    positions[k + 4] = y;
    positions[k + 5] = z;
  }
}

/** Guides for a floor snap and the curved pointer from the hand to a held item. */
export class SnapVisuals {
  readonly root = new Group();
  private guides: LineSegments;
  private cursor: Mesh;
  private cursorMat: MeshBasicMaterial;
  private held: Mesh;
  private readonly ribbon = new RibbonStroke(CURVE_SEGMENTS + 1);
  private readonly points = Array.from({ length: CURVE_SEGMENTS + 1 }, () => new Vector3());
  private heldDot: Mesh;
  private guidePts: number[] = [];
  private buf = new Float32Array(CURVE_SEGMENTS * 6);

  constructor(world: World, name: string) {
    this.root.name = name;
    this.guides = new LineSegments(
      new BufferGeometry(),
      new LineDashedMaterial({ color: ROOM_COLOR.neutral, dashSize: 0.05, gapSize: 0.03, depthTest: false, transparent: true }),
    );
    reservePositions(this.guides,128,true);
    this.guides.renderOrder = RENDER_ORDER.snapGuides;
    this.guides.frustumCulled = false;
    this.cursorMat = new MeshBasicMaterial({ color: ROOM_COLOR.neutral, depthTest: false, transparent: true });
    this.cursor = new Mesh(new RingGeometry(0.03, 0.045, 32), this.cursorMat);
    this.cursor.rotation.x = -Math.PI / 2;
    this.cursor.renderOrder = RENDER_ORDER.snapCursor;
    this.held = new Mesh(this.ribbon.geometry, new MeshBasicMaterial({ color: ROOM_COLOR.neutral, side: DoubleSide, depthTest: false, depthWrite: false }));
    this.held.renderOrder = RENDER_ORDER.heldRibbon;
    this.held.frustumCulled = false;
    this.heldDot = new Mesh(new SphereGeometry(0.012, 12, 8), new MeshBasicMaterial({ color: ROOM_COLOR.neutral, depthTest: false, transparent: true }));
    this.heldDot.name = name + 'SurfaceDot';
    this.heldDot.renderOrder = RENDER_ORDER.heldDot;
    this.root.add(this.guides, this.cursor, this.held, this.heldDot);
    this.hide();
    world.createTransformEntity(this.root);
  }

  /** Guides and the ring for a floor snap. */
  showSnap(r: SnapResult): void {
    const { transform } = appContext();
    const w = planToWorld(transform, r.point);
    this.cursor.position.set(w.x, 0.002, w.z);
    this.cursor.visible = true;
    this.cursorMat.color.setHex(SNAP_COLOR[r.kind] ?? ROOM_COLOR.neutral);
    this.showGuides(r.point, r.guides.map((g) => ({ origin: g.origin, d: g.line.d })));
  }

  /** Just the ring, at a world spot on the floor (tools without snapping). */
  showRing(x: number, z: number, color: number = ROOM_COLOR.neutral): void {
    this.cursor.position.set(x, 0.002, z);
    this.cursorMat.color.setHex(color);
    this.cursor.visible = true;
    this.guides.visible = false;
  }

  /** Dashed lines through the point, from where each guide starts. */
  showGuides(point: Vec2, guides: { origin: Vec2; d: Vec2 }[]): void {
    const { transform } = appContext();
    const reach = GUIDE_REACH_M / INCH_M;
    const pts = this.guidePts; pts.length = 0;
    for (const g of guides) {
      const d = norm(g.d);
      if (!Number.isFinite(d.x) || !Number.isFinite(d.y)) continue;
      const toward = sub(point, g.origin);
      const sign = d.x * toward.x + d.y * toward.y >= 0 ? 1 : -1;
      const end = add(point, scale(d, sign * reach));
      const a = planToWorld(transform, g.origin);
      const b = planToWorld(transform, end);
      pts.push(a.x, 0.003, a.z, b.x, 0.003, b.z);
    }
    if (!pts.length) {
      this.guides.visible = false;
      return;
    }
    setPositions(this.guides, pts);
    updateDashDistances(this.guides);
    this.guides.visible = true;
  }

  /** The pointer while dragging: hand to the held point. */
  /**
   * The pointer from the hand to `to`. Given the ray's direction, it leaves
   * the hand along the ray and bends onto `to` (a curve, like a fishing line),
   * so it lands on the held thing even when that isn't straight down the ray.
   */
  showHeld(from: Vector3, to: Vector3, dir?: Vector3): void {
    writePointerCurve(this.buf, from, to, dir);
    this.points[0]!.copy(from);
    for (let i = 1; i <= CURVE_SEGMENTS; i++) this.points[i]!.fromArray(this.buf, i * 6 - 3);
    this.ribbon.reset();
    this.ribbon.append(this.points, 0.003);
    this.ribbon.finish();
    this.held.visible = true;
    this.heldDot.position.copy(to);
    this.heldDot.visible = true;
  }

  dispose(): void {
    this.root.removeFromParent();
    this.ribbon.dispose();
    this.guides.geometry.dispose();
    (this.guides.material as LineDashedMaterial).dispose();
    this.cursor.geometry.dispose();
    this.cursorMat.dispose();
    (this.held.material as MeshBasicMaterial).dispose();
    this.heldDot.geometry.dispose();
    (this.heldDot.material as MeshBasicMaterial).dispose();
  }

  hideHeld(): void {
    this.held.visible = false;
    this.heldDot.visible = false;
  }

  hideSnap(): void {
    this.guides.visible = false;
    this.cursor.visible = false;
  }

  hide(): void {
    this.hideSnap();
    this.held.visible = false;
    this.heldDot.visible = false;
  }
}
