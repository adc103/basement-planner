import { ROOM_COLOR } from './room-colors.js';
import { settle } from '../core/edit-motion.js';
import type { Guide } from '../core/ai-guides.js';
import { faceAt, findRoomFaces } from '../core/rooms.js';
import { RENDER_ORDER } from '../plan/surface-style.js';
import { DoubleSide, Mesh, MeshBasicMaterial, Vector3 } from '@iwsdk/core';
import { RibbonStroke } from './ribbon-stroke.js';
import { fixtureFootprint, fixtureTop } from '../core/fixtures.js';
import { footprintPoly, wallFootprints } from '../core/wallGeometry.js';
import { holeOutlineSegments } from '../core/wallHoles.js';
import type { Plan } from '../core/plan.js';
import type { PlanTransform } from '../core/alignment.js';
import { INCH_M } from '../core/units.js';

export const SELECTION_COLOR = {
  hover: ROOM_COLOR.pick,
  selected: ROOM_COLOR.selected,
  grabbed: ROOM_COLOR.held,
  snapped: ROOM_COLOR.aligned,
  delete: ROOM_COLOR.remove,
} as const;

/** Reuses a single ribbon buffer and two scratch vertices for all selection shapes. */
export class SelectionVisuals {
  private readonly ribbon = new RibbonStroke(1024);
  readonly mesh = new Mesh(
    this.ribbon.geometry,
    new MeshBasicMaterial({ color: SELECTION_COLOR.hover, side: DoubleSide, depthTest: false, depthWrite: false }),
  );
  private readonly edge = [new Vector3(), new Vector3()];
  private last?: Plan;
  private kind = '';
  private hoverAge = 0;
  private id = '';
  private readonly pose = new Vector3(Infinity, Infinity, Infinity);
  private segments = 0;
  private guideVertices = 0;

  // AI rulers and arcs replace an outline in its existing draw slot.
  prepareGuide(guide: Guide): void {
    this.last = undefined;
    this.ribbon.reset();
    this.guideSegments = 0;
    for (const [a,b] of guide.lines) {
      if (a.x===b.x && a.y===b.y && a.z===b.z) continue;
      this.guideSegments++;
      this.edge[0].set(a.x,a.z,a.y).multiplyScalar(INCH_M);
      this.edge[1].set(b.x,b.z,b.y).multiplyScalar(INCH_M);
      this.ribbon.append(this.edge, .006);
    }
    this.ribbon.finish();
    this.guideVertices = this.ribbon.geometry.drawRange.count;
    this.mesh.material.color.setHex(guide.warning ? SELECTION_COLOR.grabbed : SELECTION_COLOR.snapped);
  }
  showGuide(t: PlanTransform, progress: number): void {
    this.mesh.position.set(t.tx,0,t.tz);
    this.mesh.rotation.y = -t.theta;
    // Reveal complete segments, without touching vertex data.
    const count = this.guideVertices;
    const segment = count / Math.max(1,this.guideSegments);
    this.ribbon.geometry.setDrawRange(0, Math.round(segment * Math.ceil(progress*this.guideSegments)));
    this.mesh.visible = count > 0;
  }
  private guideSegments = 1;
  constructor(name: string) {
    this.mesh.name = name;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = RENDER_ORDER.selection;
    this.mesh.visible = false;
  }
  /** A short brightness rise on acquiring a target. A release, deletion,
   * drag or clearance warning must take effect on the very first frame. */
  updateHover(dt: number, animate: boolean): void {
    if (!animate || !this.mesh.visible) {
      this.hoverAge = 0;
      return;
    }
    this.hoverAge = dt > 0 ? Math.min(.11, this.hoverAge + dt) : .11;
    // show() restores the semantic colour each frame before this modulation.
    this.mesh.material.color.multiplyScalar(.45 + .55 * settle(this.hoverAge, .11));
  }
  hide(): void {
    this.hoverAge = 0;
    this.mesh.visible = false;
  }
  dispose(): void {
    this.ribbon.dispose();
    this.mesh.material.dispose();
    this.mesh.removeFromParent();
  }
  show(plan: Plan, t: PlanTransform, kind: string, id: string, color: number): void {
    if (!id) {
      this.hide();
      return;
    }
    if (this.id !== id || this.kind !== kind) this.hoverAge = 0;
    if (
      this.last !== plan ||
      this.kind !== kind ||
      this.id !== id ||
      this.pose.x !== t.theta ||
      this.pose.y !== t.tx ||
      this.pose.z !== t.tz
    ) {
      if (this.guideVertices) {
        this.mesh.position.set(0,0,0);
        this.mesh.rotation.y = 0;
        this.guideVertices = 0;
      }
      this.last = plan;
      this.kind = kind;
      this.id = id;
      this.pose.set(t.theta, t.tx, t.tz);
      this.ribbon.reset();
      this.segments = 0;
      this.draw(plan, t, kind, id);
      this.ribbon.finish();
    }
    this.mesh.material.color.setHex(color);
    this.mesh.visible = this.ribbon.geometry.drawRange.count > 0;
  }
  private line(t: PlanTransform, ax: number, ay: number, az: number, bx: number, by: number, bz: number): void {
    if (this.segments++ >= 500) return;
    const c = Math.cos(t.theta),
      s = Math.sin(t.theta);
    this.edge[0]!.set((ax * c - ay * s) * INCH_M + t.tx, az * INCH_M, (ax * s + ay * c) * INCH_M + t.tz);
    this.edge[1]!.set((bx * c - by * s) * INCH_M + t.tx, bz * INCH_M, (bx * s + by * c) * INCH_M + t.tz);
    this.ribbon.append(this.edge, 0.006);
  }
  private prism(t: PlanTransform, poly: readonly { x: number; y: number }[], lo: number, hi: number): void {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!,
        b = poly[(i + 1) % poly.length]!;
      this.line(t, a.x, a.y, lo, b.x, b.y, lo);
      this.line(t, a.x, a.y, hi, b.x, b.y, hi);
      this.line(t, a.x, a.y, lo, a.x, a.y, hi);
    }
  }
  private draw(plan: Plan, t: PlanTransform, kind: string, id: string): void {
    if (kind === 'room') {
      const room = plan.rooms.find((r) => r.id === id),
        face = room && faceAt(findRoomFaces(plan), room.seed);
      if (face) this.prism(t, face.inner, 0.2, 0.5);
      return;
    }
    if (kind === 'measure') {
      const m = plan.measures.find((x) => x.id === id);
      if (m) this.line(t, m.a.x, m.a.y, m.a.z, m.b.x, m.b.y, m.b.z);
      return;
    }
    if (kind === 'fixture') {
      const f = plan.fixtures.find((x) => x.id === id);
      if (!f) return;
      if (f.shape === 'point') {
        const r = 2;
        this.prism(
          t,
          [
            { x: f.x - r, y: f.y - r },
            { x: f.x + r, y: f.y - r },
            { x: f.x + r, y: f.y + r },
            { x: f.x - r, y: f.y + r },
          ],
          f.z - r,
          f.z + r,
        );
      } else this.prism(t, fixtureFootprint(plan, f), f.z, fixtureTop(plan, f));
      return;
    }
    if (kind === 'hidden-region') {
      const r = plan.hiddenRegions.find((x) => x.id === id);
      if (!r) return;
      const c = Math.cos(r.yaw),
        s = Math.sin(r.yaw);
      const poly = [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ].map(([u, v]) => ({
        x: r.x + (c * u * r.width) / 2 - (s * v * r.depth) / 2,
        y: r.y + (s * u * r.width) / 2 + (c * v * r.depth) / 2,
      }));
      this.prism(t, poly, r.z, r.z + r.height);
      return;
    }
    const opening = kind === 'door' ? plan.openings.find((x) => x.id === id) : undefined;
    const cut = kind === 'cutout' ? plan.cutouts.find((x) => x.id === id) : undefined;
    const wall = plan.walls.find((x) => x.id === (opening?.wallId ?? cut?.wallId ?? id));
    if (!wall) return;
    const fp = wallFootprints(plan).get(wall.id);
    if (!fp) return;
    if (cut) {
      for (const [a, b] of holeOutlineSegments(fp, cut.points, true))
        this.line(t, a.p.x, a.p.y, a.h, b.p.x, b.p.y, b.h);
      return;
    }
    const u = opening ? opening.offset - opening.width / 2 : 0,
      v = opening ? opening.offset + opening.width / 2 : fp.length;
    this.prism(t, footprintPoly(fp, u, v), opening?.sill ?? 0, opening ? opening.sill + opening.height : wall.height);
  }
}
