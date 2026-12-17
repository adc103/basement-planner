import { it, expect } from 'vitest';
import { createEmptyPlan, WallSchema, CutoutSchema } from '../src/core/plan';
import { ProposalReview } from '../src/core/proposal';
import { reviewBadges, decisionBadge } from '../src/core/review-badges';
import { proposalHighlightPositions } from '../src/plan/plan-view';

function setup() {
  const base = createEmptyPlan();
  base.nodes.push({id:'a',x:0,y:0},{id:'b',x:120,y:0});
  base.walls.push(WallSchema.parse({id:'w',a:'a',b:'b',height:96,thickness:4,kind:'existing'}));
  return {base,review:new ProposalReview()};
}

it('pairs the actual wall heights and anchors, leaving slider and committed geometry alone',()=>{
  const {base,review}=setup();
  review.propose(base,{summary:'Raise',changes:[{kind:'patchWall',id:'w',patch:{height:108}}]});
  const after=review.previewPlan!;
  const [pair]=reviewBadges(base,after,review);
  expect(pair.before.label).toContain("8'");
  expect(pair.after.label).toContain("9'");
  expect(pair.before.anchor.z).toBe(48);
  expect(pair.after.anchor.z).toBe(54);
  expect(proposalHighlightPositions(base,review,after)).toHaveLength(0);
  expect(proposalHighlightPositions(base,review,after,true).length).toBeGreaterThan(0);
  review.setComparisonFade(.75);
  expect(review.effectivePlan(base)).toBe(after);
  review.setComparisonFade(0);
  expect(review.effectivePlan(base)).toBe(base);
  expect(base.walls[0].height).toBe(96);
});

it('locates the original dropped wall after dependent operations disappear, then restores the same target',()=>{
  const {base,review}=setup();
  review.propose(base,{summary:'Partition',changes:[
    {kind:'addWall',ref:'divider',a:{x:0,y:100},b:{x:200,y:100}},
    {kind:'addOpening',opening:{wallId:'divider',width:32,height:80,offset:80,type:'door'}}
  ]});
  const after=review.previewPlan!, target=review.changeTarget(0)!;
  expect(target.id).toBe(after.walls[1].id);
  expect(review.changeTarget(1)?.id).toBe(after.openings[0].id);
  review.toggleChange(base,0,false);
  expect(review.keptCount).toBe(0);
  expect(review.changeTarget(0)).toBeUndefined();
  expect(decisionBadge(after,review.previewPlan!,base,target,false)).toMatchObject({
    anchor:{x:100,y:100},label:'Dropped · wall change'
  });
  review.toggleChange(base,0,true);
  expect(review.changeTarget(0)).toEqual(target);
  expect(review.keptCount).toBe(2);
});

it('marks the removed cutout at its old position without adding editing wires or demolished walls',()=>{
  const {base,review}=setup();
  base.cutouts.push(CutoutSchema.parse({id:'c',wallId:'w',points:[{u:10,v:10},{u:40,v:10},{u:24,v:36}]}));
  review.propose(base,{summary:'Remove cutout',changes:[{kind:'deleteCutout',id:'c'}]});
  expect(proposalHighlightPositions(base,review,review.previewPlan!)).toHaveLength(0);
  expect(reviewBadges(base,review.previewPlan!,review)[0].after).toMatchObject({
    label:'After · Removed cutout',anchor:{x:25,y:0,z:36}
  });
  review.propose(base,{summary:'Demolition',changes:[{kind:'patchWall',id:'w',patch:{demolish:true}}]});
  expect(proposalHighlightPositions(review.previewPlan!,review)).toHaveLength(0);
  expect(proposalHighlightPositions(base,review,review.previewPlan!)).toHaveLength(0);
  expect(reviewBadges(base,review.previewPlan!,review)[0].after.label).toContain('marked for removal');
});
