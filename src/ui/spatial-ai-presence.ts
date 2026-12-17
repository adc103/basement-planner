import { buildGuide, ruler } from '../core/ai-guides.js';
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
import { MotionBudget } from '../core/contact-motion.js';
import { reviewBadges, decisionBadge, type ReviewBadge, type ReviewTarget } from '../core/review-badges.js';
import type { Plan } from '../core/plan.js';
import type { PlanTransform } from '../core/alignment.js';
import type { ProposalReview } from '../core/proposal.js';
import type { AIFocus } from '../ai/service.js';
import { INCH_M } from '../core/units.js';

type Badge = { anchor: Anchor; label: string; guide?: boolean; warning?: boolean };
export { floorDiffLabel } from '../core/review-badges.js';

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
  private readonly focus: (AIFocus|null)[] = [];
  private focusBadges: (Badge | undefined)[] = [];
  private focusPlan?: Plan;
  private focusAt = -1;
  private diffPlan?: Plan;
  private diffs: ReviewBadge[] = [];
  private decision?: ReturnType<typeof decisionBadge>;
  private decisionAt = 0;
  private side?: 'before' | 'after';
  private entered = 0;
  private readonly budget = new MotionBudget();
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
  showSpan(a:Anchor,b:Anchor,plan:Plan){
    this.clearFocus();
    const guide=ruler(a,b);
    this.focus.push(null);
    this.focusPlan=plan;
    this.visuals[0].prepareGuide(guide);
    this.focusBadges[0]={anchor:guide.anchor,label:'≈ '+guide.label,guide:true};
  }
  setFocus(focus: readonly AIFocus[], plan: Plan): void {
    this.clearFocus();
    const items = this.focus;
    items.push(...focus.slice(0,4));
    this.focusPlan = plan;
    for (let i=0;i<items.length;i++) {
      const f=items[i]!;
      const wallId = f.kind==='wall' ? f.id : f.kind==='door' ? plan.openings.find(x=>x.id===f.id)?.wallId :
        f.kind==='cutout' ? plan.cutouts.find(x=>x.id===f.id)?.wallId : undefined;
      if ((wallId && plan.walls.some(w=>w.id===wallId && w.demolish)) ||
          (f.kind==='fixture' && plan.hiddenRegions.some(r=>r.fixtureId===f.id))) continue;
      const guide=buildGuide(plan,f);
      if (guide) {
        this.visuals[i].prepareGuide(guide);
        this.focusBadges[i]={anchor:guide.anchor,label:guide.label,guide:true};
        const hit=guide.blocker;
        if (hit && items.length<4 && !items.some(x=>x?.kind===hit.kind && x.id===hit.id))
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
  syncReview(base: Plan, review: ProposalReview): void {
    const next = review.isCurrent(base) ? review.previewPlan : null;
    if (this.diffPlan === (next ?? undefined)) return;
    this.diffPlan = next ?? undefined;
    this.decision = undefined;
    if (!next) {
      this.diffs.length = 0;
      this.side = undefined;
    } else this.diffs = reviewBadges(base,next,review);
  }

  showDecision(base: Plan, previous: Plan, next: Plan, target: ReviewTarget, kept: boolean, now: number): void {
    if (next !== this.diffPlan) return;
    this.decision = decisionBadge(previous,next,base,target,kept);
    this.decisionAt = now;
    this.entered = now;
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
    delta = 0,
    hz = 90,
  ): void {
    this.root.visible = visible;
    if (!visible) {
      this.clearFocus();
      this.decision = undefined;
      this.side = undefined;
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
      if (b && (f || b.guide)) {
        const visual = this.visuals[i];
        if (b.guide) visual.showGuide(t, Math.min(1, age/260));
        else if(f) visual.show(shown,t,f.kind,f.id,b.warning ? SELECTION_COLOR.grabbed : SELECTION_COLOR.snapped);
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
    const active = this.diffPlan && this.diffPlan === review.previewPlan && review.isCurrent(base);
    const side = review.previewCompareMode;
    if (!active || dragging || side==='before' || now-this.decisionAt >= 1800) this.decision = undefined;
    if (active && this.side !== side) {
      this.entered = now;
      this.side = side;
    }
    const motion = active && this.budget.step(delta,hz) && review.comparisonFade === null;
    if (!motion || dragging) this.entered = now-250;
    const decision = this.decision;
    let slot = 0;
    if (active && !dragging) {
      if (decision) {
        const fade = motion ? Math.min(1,(1800-now+this.decisionAt)/200) : 1;
        this.drawBadge(t,slot++,decision,now,this.decisionAt,fade,!!motion);
      }
      for (let i=0;i<this.diffs.length && slot<4;i++) {
        const pair=this.diffs[i];
        if (decision && pair.kind===decision.kind && pair.id===decision.id) continue;
        this.drawBadge(t,slot++,pair[side],now,this.entered,1,!!motion);
      }
    }
    while (slot<4) this.hud.hide(5+slot++);
    if (head) this.hud.updateScale(head);
  }
  private drawBadge(transform: PlanTransform, slot: number, badge: Badge, now: number, start: number, opacity: number, motion: boolean): void {
    const t = motion ? Math.min(1,Math.max(0,(now-start-slot*24)/170)) : 1;
    const ease = 1-(1-t)**3;
    const p = badge.anchor;
    this.hud.setOpacity(5+slot,opacity*(.35+.65*ease));
    this.hud.show(5+slot,badge.label,this.world(transform,p,p.z*INCH_M+.22-.035*(1-ease)));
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
