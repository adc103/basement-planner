import { BufferAttribute, BufferGeometry, createSystem, Group, LineBasicMaterial, LineSegments, VisibilityState } from '@iwsdk/core';
import { appContext } from '../app/context.js';
import { AppState } from '../app-state-component.js';
import { planToWorld } from '../core/alignment.js';
import { PLAN_SPACE, planSpace } from '../app/plan-space.js';
import { wallEnds } from '../core/ops.js';
import { INCH_M } from '../core/units.js';
import { layerShown, reportDrawn } from '../app/show-layers.js';

/** Drawn this far off the wall face, so it sits on the picture, not inside the wall, meters. */
const OFF_FACE_M = 0.01;

/**
 * Pictures Space Setup recognised on real walls (plan.wallItems): a yellow
 * outline on the wall face, in AR, so you can see what the scan found (and
 * plan around it).
 */
export class WallItemsViewSystem extends createSystem({
  app: { required: [AppState] },
}) {
  private root = new Group();
  private key = '';
  private mat = new LineBasicMaterial({ color: 0xffd400, transparent: true, opacity: 0.85 });

  init(): void {
    this.root.name = 'WallItems';
    planSpace.add(this.root);
  }

  update(): void {
    const app = this.queries.app.entities.values().next().value;
    if (!app) return;
    const { session } = appContext();
    const t = PLAN_SPACE; // built in plan space; planSpace adds the room pose
    const plan = session.store.plan;
    this.root.visible = this.world.visibilityState.peek() !== VisibilityState.NonImmersive && layerShown(app, 'pictures');
    reportDrawn('pictures', this.root.visible && plan.wallItems.length ? 1 : 0);
    const key = plan.updatedAt;
    if (key === this.key) return;
    this.key = key;
    app.setValue(AppState, 'wallItems', plan.wallItems.length);
    app.setValue(AppState, 'wallItemsInfo', plan.wallItems.map((i) => `${i.wallId}:${Math.round(i.u0)}-${Math.round(i.u1)}`).sort().join('|'));
    for (const c of [...this.root.children]) {
      c.removeFromParent();
      (c as LineSegments).geometry.dispose();
    }
    const pts: number[] = [];
    for (const item of plan.wallItems) {
      const w = plan.walls.find((x) => x.id === item.wallId);
      if (!w) continue;
      let ends;
      try {
        ends = wallEnds(plan, w);
      } catch {
        continue;
      }
      const len = Math.hypot(ends.b.x - ends.a.x, ends.b.y - ends.a.y);
      if (len < 1) continue;
      const dx = (ends.b.x - ends.a.x) / len;
      const dy = (ends.b.y - ends.a.y) / len;
      // Left normal (-dy, dx); the face is half the thickness out, plus a little.
      const off = item.side * (w.thickness / 2 + OFF_FACE_M / INCH_M);
      const at = (u: number) => planToWorld(t, { x: ends.a.x + dx * u - dy * off, y: ends.a.y + dy * u + dx * off });
      const p0 = at(item.u0);
      const p1 = at(item.u1);
      const y0 = item.v0 * INCH_M;
      const y1 = item.v1 * INCH_M;
      const c = [[p0.x, y0, p0.z], [p1.x, y0, p1.z], [p1.x, y1, p1.z], [p0.x, y1, p0.z]];
      for (let i = 0; i < 4; i++) pts.push(...c[i]!, ...c[(i + 1) % 4]!);
    }
    if (!pts.length) return;
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(pts), 3));
    const lines = new LineSegments(g, this.mat);
    lines.name = 'WallItemOutlines';
    lines.frustumCulled = false;
    this.root.add(lines);
  }
}
