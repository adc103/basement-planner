import { ROOM_COLOR } from './room-colors.js';
import { BoxGeometry, EdgesGeometry, Group, MeshStandardMaterial, LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial } from '@iwsdk/core';
import { resolveFixtureModel } from '../core/builtinModels.js';
import { isScriptModel, type ProceduralModel } from '../core/proceduralModel.js';
import { preparedCommands } from '../plan/model-sandbox.js';
import { compileFixtureModel } from '../plan/fixture-models.js';
import { settle } from '../core/edit-motion.js';
import { reducedMotion } from './motion-preference.js';
import type { PlanTransform } from '../core/alignment.js';
import type { FloorPlacement } from '../core/placement.js';
import { formatLength, INCH_M } from '../core/units.js';
import { RENDER_ORDER } from '../plan/surface-style.js';
import type { DimensionHUD } from './dimension-hud.js';
import { SELECTION_COLOR } from './selection-visuals.js';

/** Non-interactive, full-size preview. The box remains the visual for unmodeled volumes. */
export class FloorPreview {
  readonly mesh = new Mesh(new BoxGeometry(1, 1, 1),
    new MeshBasicMaterial({ transparent: true, opacity: .16, depthWrite: false }));
  readonly guide = new Mesh(new BoxGeometry(1, 1, 1),
    new MeshBasicMaterial({ transparent: true, opacity: .95, depthWrite: false, toneMapped: false }));
  private readonly outline = new LineSegments(new EdgesGeometry(this.mesh.geometry),
    new LineBasicMaterial({ transparent: true, opacity: .95, depthWrite: false }));
  private readonly label = this.mesh.position.clone();
  private readonly models = new Map<ProceduralModel, Group>();
  private readonly ghost = new MeshStandardMaterial({
    vertexColors: true, transparent: true, depthWrite: false, roughness: .8,
  });
  private active?: Group;
  private age = 0;
  private dimensions = '';
  private last?: FloorPlacement;

  constructor() {
    this.guide.name = 'FloorWallGuide';
    this.guide.pointerEvents = 'none';
    this.guide.visible = false;
    this.guide.renderOrder = RENDER_ORDER.selection;
    this.mesh.name = 'FloorPlacementPreview';
    this.mesh.visible = false;
    this.mesh.renderOrder = RENDER_ORDER.doorPreview;
    this.outline.renderOrder = RENDER_ORDER.selection;
    this.mesh.add(this.outline);
  }

  /** The model of what is being placed, made the first time it is picked, in a centered unit box. */
  private model(p: FloorPlacement): Group | undefined {
    const id = p.preset.assetId, model = id ? resolveFixtureModel(p.plan.models, id) : undefined;
    if (!id || !model) return undefined;
    const kept = this.models.get(model);
    if (kept) return kept;
    const commands = isScriptModel(model) ? preparedCommands(model) : undefined;
    if (isScriptModel(model) && !commands) return undefined;
    const group = new Group();
    group.name = 'Preview:' + id;
    group.position.y = -.5;
    group.scale.set(1 / model.bounds[0], 1 / model.bounds[2], 1 / model.bounds[1]);
    for (const { geometry } of compileFixtureModel(model, commands).values()) {
      const part = new Mesh(geometry, this.ghost);
      part.renderOrder = RENDER_ORDER.doorPreview;
      group.add(part);
    }
    this.models.set(model, group);
    return group;
  }

  show(p: FloorPlacement, t: PlanTransform, hud: DimensionHUD, dt: number): void {
    const { pose, size } = p;
    if (p !== this.last) {
      this.last = p;
      this.age = 0;
      this.active?.removeFromParent();
      this.active = this.model(p);
      if (this.active) this.mesh.add(this.active);
      this.mesh.material.visible = !this.active;
      // A thin floor outline shows the exact footprint without a cage around the model.
      this.outline.scale.y = this.active ? .002 : 1;
      this.outline.position.y = this.active ? -.498 : 0;
      this.dimensions = [size.width, size.depth, size.height].map(n => formatLength(n)).join(' x ');
      this.mesh.scale.set(size.width * INCH_M, size.height * INCH_M, size.depth * INCH_M);
    }
    const c = Math.cos(t.theta), s = Math.sin(t.theta);
    this.mesh.position.set((c * pose.x - s * pose.y) * INCH_M + t.tx, size.height * INCH_M / 2,
      (s * pose.x + c * pose.y) * INCH_M + t.tz);
    this.mesh.rotation.y = -t.theta - pose.yaw;
    const color = p.warning ? ROOM_COLOR.warn : p.snapped || p.fit.guides.label ? SELECTION_COLOR.snapped : SELECTION_COLOR.selected;
    this.age = reducedMotion() || dt <= 0 ? .14 : Math.min(.14, this.age + dt);
    const reveal = settle(this.age, .14);
    this.ghost.opacity = .32 + .38 * reveal;
    this.ghost.emissive.setHex(color).multiplyScalar(p.warning ? .62 : p.snapped ? .32 : .12);
    this.mesh.material.opacity = .08 + .08 * reveal;
    this.mesh.material.color.setHex(color);
    this.outline.material.color.setHex(color);
    this.guide.visible = p.snapped;
    if (p.snapped) {
      const g = p.guide;
      this.guide.position.set((c * g.x - s * g.y) * INCH_M + t.tx, .009, (s * g.x + c * g.y) * INCH_M + t.tz);
      this.guide.rotation.y = -t.theta - g.angle;
      this.guide.scale.set(g.width * INCH_M, .012, .025);
      this.guide.material.color.setHex(color);
    }
    this.mesh.visible = true;
    this.label.copy(this.mesh.position);
    this.label.y = (size.height + 6) * INCH_M;
    hud.show(0, p.warning || p.fit.guides.label || p.heading || (p.snapped ? 'Flush against wall' : this.dimensions), this.label);
    hud.clearFrom(1);
  }

  hide(hud: DimensionHUD): void {
    if (this.mesh.visible) hud.clearFrom(0);
    this.mesh.visible = false;
    this.guide.visible = false;
    this.last = undefined;
  }

  dispose(): void {
    this.guide.removeFromParent();
    this.guide.geometry.dispose();
    this.guide.material.dispose();
    this.mesh.removeFromParent();
    for (const group of this.models.values()) {
      for (const child of group.children) if (child instanceof Mesh) child.geometry.dispose();
    }
    this.models.clear();
    this.ghost.dispose();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.outline.geometry.dispose();
    this.outline.material.dispose();
  }
}
