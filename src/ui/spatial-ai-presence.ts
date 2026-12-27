import { buildGuide, ruler } from '../core/ai-guides.js';
import {
  Group,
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
  private readonly hud: DimensionHUD;
  private readonly visuals = Array.from({ length: 4 }, (_, i) => new SelectionVisuals('AI focus ' + i));
  private readonly pos = new Vector3();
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
    this.root.add(this.hud.root);
    for (const v of this.visuals) {
      v.mesh.material.transparent = true;
      this.root.add(v.mesh);
    }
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
      return;
    }
    const moved = this.transform.x !== t.theta || this.transform.y !== t.tx || this.transform.z !== t.tz;
    if (moved) this.transform.set(t.theta, t.tx, t.tz);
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
          this.world(t, b.anchor, b.anchor.z * INCH_M + 0.12),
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
  dispose(): void {
    this.hud.dispose();
    for (const v of this.visuals) v.dispose();
    this.root.removeFromParent();
  }
}
