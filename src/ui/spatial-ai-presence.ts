import { buildGuide } from '../core/ai-guides.js';
import {
  Group,
  Mesh,
  MeshBasicMaterial,
  RingGeometry,
  CylinderGeometry,
  DoubleSide,
  Vector3,
  type Object3D,
} from '@iwsdk/core';
import { DimensionHUD } from './dimension-hud.js';
import { SelectionVisuals, SELECTION_COLOR } from './selection-visuals.js';
import { elementAnchor, type Anchor } from '../core/aiSpatial.js';
import type { Plan, Finish } from '../core/plan.js';
import type { PlanTransform } from '../core/alignment.js';
import type { ProposalReview } from '../core/proposal.js';
import type { AIFocus } from '../ai/service.js';
import { INCH_M, formatLength } from '../core/units.js';

type Badge = { anchor: Anchor; label: string; guide?: boolean; warning?: boolean };
const FLOOR_DIFF: Record<Finish, string> = {
  none: 'Unfinished floor',
  lvp: 'LVP floor',
  tile: 'Tile floor',
  carpet: 'Carpet floor',
  concrete: 'Concrete floor',
  epoxy: 'Epoxy floor',
};
export function floorDiffLabel(finish: Finish): string {
  return FLOOR_DIFF[finish];
}

/** All meshes, ribbons and HUD textures are allocated once, outside update. */
export class SpatialAIPresence {
  readonly root = new Group();
  readonly ring = new Mesh(
    new RingGeometry(0.12, 0.14, 48),
    new MeshBasicMaterial({ color: 0x46e2bc, transparent: true, opacity: 0.7, side: DoubleSide, depthWrite: false }),
  );
  readonly ripple = new Mesh(
    new RingGeometry(0.13, 0.145, 48),
    new MeshBasicMaterial({ color: 0x46e2bc, transparent: true, opacity: 0, side: DoubleSide, depthWrite: false }),
  );
  readonly stem = new Mesh(
    new CylinderGeometry(0.003, 0.003, 1, 8),
    new MeshBasicMaterial({ color: 0x46e2bc, transparent: true, opacity: 0, depthWrite: false }),
  );
  private readonly hud: DimensionHUD;
  private beaconAlpha = 0;
  private fadeFrom = 0;
  private fadeTarget = 0;
  private fadeAt = 0;
  private pulseAt = 0;
  private beaconStage = '';

  private readonly visuals = Array.from({ length: 4 }, (_, i) => new SelectionVisuals('AI focus ' + i));
  private readonly pos = new Vector3();
  private target?: Anchor;
  private readonly focus: AIFocus[] = [];
  private focusBadges: (Badge | undefined)[] = [];
  private focusPlan?: Plan;
  private focusAt = -1;
  private diffPlan?: Plan;
  private diffs: Badge[] = [];
  private readonly transform = new Vector3(Infinity, Infinity, Infinity);
  constructor(doc: Document = document) {
    this.hud = new DimensionHUD(9, doc);
    this.root.name = 'AI spatial presence';
    this.ring.name = 'AI thinking anchor';
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.visible = false;
    this.ripple.name = 'AI thinking ripple';
    this.ripple.rotation.x = -Math.PI / 2;
    this.ripple.visible = false;
    this.stem.name = 'AI thinking tether';
    this.stem.visible = false;
    this.root.add(this.hud.root, this.ring, this.ripple, this.stem);
    for (const v of this.visuals) {
      v.mesh.material.transparent = true;
      this.root.add(v.mesh);
    }
  }
  get hasTarget(): boolean {
    return !!this.target;
  }
  think(anchor: Anchor): void {
    this.target = anchor;
  }
  clearFocus(): void {
    if (!this.focus.length) return;
    this.focus.length = 0;
    this.focusBadges.length = 0;
    this.focusAt = -1;
    this.focusPlan = undefined;
    for (let i = 0; i < 4; i++) {
      this.visuals[i]!.hide();
      this.hud.hide(i + 1);
    }
  }
  setFocus(focus: readonly AIFocus[], plan: Plan): void {
    this.clearFocus();
    const items = this.focus;
    items.push(...focus.slice(0,4));
    this.focusPlan = plan;
    for (let i=0;i<items.length;i++) {
      const f=items[i];
      const wallId = f.kind==='wall' ? f.id : f.kind==='door' ? plan.openings.find(x=>x.id===f.id)?.wallId :
        f.kind==='cutout' ? plan.cutouts.find(x=>x.id===f.id)?.wallId : undefined;
      if ((wallId && plan.walls.some(w=>w.id===wallId && w.demolish)) ||
          (f.kind==='fixture' && plan.hiddenRegions.some(r=>r.fixtureId===f.id))) continue;
      const guide=buildGuide(plan,f);
      if (guide) {
        this.visuals[i].prepareGuide(guide);
        this.focusBadges[i]={anchor:guide.anchor,label:guide.label,guide:true};
        const hit=guide.blocker;
        if (hit && items.length<4 && !items.some(x=>x.kind===hit.kind && x.id===hit.id))
          items.push({kind:hit.kind,id:hit.id,label:'Obstruction'});
      } else {
        const anchor=elementAnchor(plan,f.kind,f.id);
        if (anchor) this.focusBadges[i]={anchor,label:f.guide ? f.kind : f.label || f.kind,
          warning:f.label==='Check' || f.label==='Obstruction'};
      }
    }
  }
  private world(t: PlanTransform, p: Anchor, height: number): Vector3 {
    const c = Math.cos(t.theta),
      s = Math.sin(t.theta);
    return this.pos.set(t.tx + (p.x * c - p.y * s) * INCH_M, height, t.tz + (p.x * s + p.y * c) * INCH_M);
  }
  private rebuildDiffs(base: Plan, review: ProposalReview, after: Plan): void {
    this.diffs = [];
    const add = (
      kind: string,
      ids: Set<string>,
      before: readonly { id: string }[],
      next: readonly { id: string }[],
    ) => {
      for (const id of ids) {
        if (this.diffs.length >= 4) return;
        const old = before.find((x) => x.id === id),
          item = next.find((x) => x.id === id);
        const anchor = elementAnchor(item ? after : base, kind, id);
        if (!anchor) continue;
        let label = (old ? (item ? 'Changed ' : 'Removed ') : 'New ') + kind;
        if (kind === 'hidden-region') {
          const r = (item ? after : base).hiddenRegions.find((r) => r.id === id);
          if (r) label = (item ? 'Hide: ' : 'Restore: ') + r.label;
        }
        if (kind === 'fixture') {
          const f = after.fixtures.find((x) => x.id === id);
          if (f) label = (old ? 'Updated ' : 'New ') + (f.label || f.category);
        }
        if (kind === 'wall' && old && item) {
          const a = base.walls.find((x) => x.id === id)!,
            b = after.walls.find((x) => x.id === id)!;
          if (a.height !== b.height)
            label = 'Wall ' + (b.height > a.height ? '+' : '−') + formatLength(Math.abs(b.height - a.height));
        }
        if (kind === 'room' && item) {
          const r = after.rooms.find((x) => x.id === id)!;
          label = floorDiffLabel(r.finish);
        }
        this.diffs.push({ anchor, label: label.slice(0, 48) });
      }
    };
    add('hidden-region', review.changedHiddenRegions, base.hiddenRegions, after.hiddenRegions);
    add('fixture', review.changedFixtures, base.fixtures, after.fixtures);
    add('wall', review.changedWalls, base.walls, after.walls);
    add('door', review.changedOpenings, base.openings, after.openings);
    add('cutout', review.changedCutouts, base.cutouts, after.cutouts);
    add('room', review.changedRooms, base.rooms, after.rooms);
    if (review.changedDefaultFloor && this.diffs.length < 4) {
      const n = after.nodes[0];
      if (n)
        this.diffs.push({ anchor: { x: n.x, y: n.y, z: 0 }, label: floorDiffLabel(after.settings.defaultFloorFinish) });
    }
  }
  update(
    base: Plan,
    review: ProposalReview,
    t: PlanTransform,
    visible: boolean,
    stage: string,
    dragging: boolean,
    now: number,
    head?: Object3D,
  ): void {
    this.root.visible = visible;
    if (!visible) {
      this.clearFocus();
      this.beaconAlpha = this.fadeTarget = this.fadeFrom = 0;
      this.fadeAt = now;
      this.beaconStage = '';
      this.hideBeacon();
      return;
    }
    const moved = this.transform.x !== t.theta || this.transform.y !== t.tx || this.transform.z !== t.tz;
    if (moved) this.transform.set(t.theta, t.tx, t.tz);
    this.updateBeacon(t, stage, now);
    // Callouts point at what is shown: new items exist only in the preview.
    const shown = review.effectivePlan(base);
    if (this.focus.length && (this.focusPlan !== shown || dragging)) this.clearFocus();
    if (this.focus.length && this.focusAt < 0) this.focusAt = now;
    const age = now - this.focusAt;
    if (this.focus.length && age >= 12000) this.clearFocus();
    for (let i = 0; i < this.focus.length; i++) {
      const f = this.focus[i],
        b = this.focusBadges[i];
      if (f && b) {
        const visual = this.visuals[i];
        if (b.guide) visual.showGuide(t, Math.min(1, age/260));
        else visual.show(shown,t,f.kind,f.id,b.warning ? SELECTION_COLOR.grabbed : SELECTION_COLOR.snapped);
        const opacity = Math.min(1,(12000-age)/350);
        visual.mesh.material.opacity = opacity;
        this.hud.setOpacity(i+1,opacity);
        this.hud.show(
          i + 1,
          b.label,
          this.world(t, b.anchor, b.anchor.z * INCH_M + 0.12 + 0.008 * Math.sin(now * 0.003 + i * 1.1)),
        );
      } else {
        this.visuals[i]!.hide();
        this.hud.hide(i + 1);
      }
    }
    const after = review.activeProposal && review.previewCompareMode === 'after' ? review.previewPlan : null;
    if (after && after !== this.diffPlan) {
      this.diffPlan = after;
      this.rebuildDiffs(base, review, after);
    }
    if (!after) {
      this.diffPlan = undefined;
    }
    for (let i = 0; i < 4; i++) {
      const b = this.diffs[i];
      if (after && !dragging && b) this.hud.show(i + 5, b.label, this.world(t, b.anchor, b.anchor.z * INCH_M + 0.22));
      else this.hud.hide(i + 5);
    }
    if (head) this.hud.updateScale(head);
  }
  private hideBeacon(): void {
    this.ring.visible = this.ripple.visible = this.stem.visible = false;
    this.hud.hide(0);
  }
  private updateBeacon(t: PlanTransform, stage: string, now: number): void {
    const active = !!stage && !!this.target,
      target = active ? 1 : 0;
    if (active) this.beaconStage = stage;
    if (target !== this.fadeTarget) {
      this.fadeFrom = this.beaconAlpha;
      this.fadeTarget = target;
      this.fadeAt = now;
      if (active) this.pulseAt = now;
    }
    const fraction = Math.max(0, Math.min(1, (now - this.fadeAt) / (target ? 200 : 250)));
    const eased = fraction * fraction * (3 - 2 * fraction);
    this.beaconAlpha = this.fadeFrom + (target - this.fadeFrom) * eased;
    if (!this.target || (!active && this.beaconAlpha <= 0)) {
      this.hideBeacon();
      return;
    }
    const age = Math.max(0, now - this.pulseAt),
      pulse = Math.sin((age * Math.PI) / 900);
    this.ring.visible = this.ripple.visible = this.stem.visible = true;
    this.ring.position.copy(this.world(t, this.target, 0.012));
    this.ring.scale.setScalar(1 + 0.1 * pulse);
    this.ring.material.opacity = (0.6 + 0.12 * pulse) * this.beaconAlpha;
    const phase = (age % 1800) / 1800;
    this.ripple.position.copy(this.ring.position);
    this.ripple.position.y += 0.002;
    this.ripple.scale.setScalar(1 + 0.9 * phase);
    this.ripple.material.opacity = 0.55 * (1 - phase) * this.beaconAlpha;
    const y = Math.max(0.22, this.target.z * INCH_M + 0.15) + 0.015 * Math.sin((age * Math.PI) / 1000);
    this.stem.position.copy(this.ring.position);
    this.stem.position.y = (this.ring.position.y + y) / 2;
    this.stem.scale.set(1, y - this.ring.position.y, 1);
    this.stem.material.opacity = 0.2 * this.beaconAlpha;
    this.hud.show(0, this.beaconStage, this.world(t, this.target, y));
    this.hud.setOpacity(0, this.beaconAlpha);
  }
  dispose(): void {
    this.ring.geometry.dispose();
    this.ring.material.dispose();
    this.ripple.geometry.dispose();
    this.ripple.material.dispose();
    this.stem.geometry.dispose();
    this.stem.material.dispose();
    this.hud.dispose();
    for (const v of this.visuals) v.dispose();
    this.root.removeFromParent();
  }
}
