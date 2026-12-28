import { ROOM_COLOR } from '../ui/room-colors.js';
import { RENDER_ORDER } from './surface-style.js';
import { isScriptModel } from '../core/proceduralModel.js';
import { preparedCommands, preparedModelRevision } from './model-sandbox.js';
import type { Plan } from '../core/plan.js';
import { resolveFixtureModel } from '../core/builtinModels.js';
import { fixtureWallItems } from '../core/fixtures.js';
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
 * Pictures Space Setup recognised on real walls (fixtureWallItems(plan)): a pale
 * outline on the wall face, in AR, so you can see what the scan found (and
 * plan around it).
 */
export class WallItemsViewSystem extends createSystem({
  app: { required: [AppState] },
}) {
  private root = new Group();
  private fixtures?: Plan['fixtures'];
  private walls?: Plan['walls'];
  private nodes?: Plan['nodes'];
  private models?: Plan['models'];
  private revision = -1;
  private count = 0;
  private mat = new LineBasicMaterial({ color: ROOM_COLOR.neutral, transparent: true, opacity: 0.6 });

  init(): void {
    this.root.name = 'WallItems';
    this.root.renderOrder=RENDER_ORDER.wallItem;
    planSpace.add(this.root);
    this.cleanupFuncs.push(() => {
      this.clearOutlines();
      this.root.removeFromParent();
      this.mat.dispose();
    });
  }

  update(): void {
    const app = this.queries.app.entities.values().next().value;
    if (!app) return;
    const { session } = appContext();
    const t = PLAN_SPACE; // built in plan space; planSpace adds the room pose
    const plan = session.displayPlan;
    this.root.visible = this.world.visibilityState.peek() !== VisibilityState.NonImmersive && layerShown(app, 'pictures');
    if (this.fixtures === plan.fixtures && this.walls === plan.walls && this.nodes === plan.nodes && this.models === plan.models && this.revision === preparedModelRevision) {
      reportDrawn('pictures', this.root.visible && this.count ? 1 : 0);
      return;
    }
    this.fixtures = plan.fixtures;
    this.walls = plan.walls;
    this.nodes = plan.nodes;
    this.models = plan.models;
    this.revision = preparedModelRevision;
    const items = fixtureWallItems(plan);
    this.count = items.length;
    reportDrawn('pictures', this.root.visible && this.count ? 1 : 0);
    app.setValue(AppState, 'wallItems', this.count);
    app.setValue(AppState, 'wallItemsInfo', items.map((i) => `${i.wallId}:${Math.round(i.u0)}-${Math.round(i.u1)}`).sort().join('|'));
    this.clearOutlines();
    const modeledIds = new Set(plan.fixtures.filter((f) => f.shape === 'rect' && f.assetId && (() => { const m = resolveFixtureModel(plan.models, f.assetId); return m && (!isScriptModel(m) || preparedCommands(m)); })()).map((f) => f.id));
    const pts: number[] = [];
    for (const item of items) {
      if (modeledIds.has(item.id)) continue;
      const w = plan.walls.find((x) => x.id === item.wallId);
      if (!w || w.demolish) continue;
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

  private clearOutlines(): void {
    for (const child of this.root.children) (child as LineSegments).geometry.dispose();
    this.root.clear();
  }
}
