import { z } from 'zod';
import { elementAnchor } from '../core/aiSpatial.js';
import { inspectSpace } from '../core/ai-neighborhood.js';
import { buildGuide } from '../core/ai-guides.js';
import { validSubject } from '../core/ai-followup.js';
import { proposalProblems } from '../core/proposal-check.js';
import { applyProposal, ProposalReview, type Proposal } from '../core/proposal.js';
import { resolveSpatialSurface, materialProposal, SurfaceMaterialSchema, SurfaceTargetSchema, type SurfaceAction } from '../core/spatialUI.js';
import type { Plan } from '../core/plan.js';
import type { AIFocus, AIRequest, AIResult } from './service.js';
import type { CallBatch, FunctionCall } from './client.js';

const id=z.string().min(1).max(160);
const element=z.enum(['wall','door','fixture','cutout','room']);
const dimension=z.enum(['width','height','depth','length','thickness']);
const number=z.number().finite();
const reference=z.strictObject({kind:z.enum(['viewer','gaze','mark','wall','fixture','door','room','cutout']),id:id.optional()});
const schemas={
  inspectSpace:z.strictObject({from:reference,to:reference.optional(),heightIn:number.min(0).max(1200).optional()}),
  inspectPlan:z.strictObject({kind:element.optional(),id:id.optional()}),
  measure:z.strictObject({kind:element,id,dimension}),
  checkClearances:z.strictObject({kind:z.enum(['fixture','door']).optional(),id:id.optional()}),
  highlight:z.strictObject({kind:element,id,label:z.string().trim().min(1).max(48)}),
  moveObject:z.strictObject({id,direction:z.enum(['left','right','forward','back','toward','away','point']),
    inches:number.positive().max(1200).optional(),targetKind:element.optional(),targetId:id.optional(),markId:id.optional()}),
  modifyElement:z.strictObject({kind:element,id,patch:z.strictObject({
    width:number.optional(),height:number.optional(),depth:number.optional(),length:number.optional(),
    thickness:number.optional(),offset:number.optional(),sill:number.optional(),yaw:number.optional(),
    flip:z.literal(true).optional(),paint:z.string().optional(),color:z.string().optional(),
    name:z.string().optional(),finish:z.string().optional(),ceilingType:z.string().optional(),ceilingHeight:number.optional()
  })}),
  previewMaterial:z.strictObject({target:SurfaceTargetSchema,material:SurfaceMaterialSchema}),
  revertChange:z.strictObject({index:z.number().int().min(0).max(49)}),
};
export type ToolName=keyof typeof schemas;
type Name=ToolName;
const descriptions:Record<Name,string>={
  inspectSpace:'Find nearest plan edges and physical scan centers from viewer, plan gaze, point mark or element. Supply id except for viewer/gaze. Optional to gives anchor span and plan intersections at heightIn (default 30 inches).',
  inspectPlan:'Read a staged element by kind and id, or list review changes and recent edits. Door includes windows.',
  measure:'Measure a dimension in inches and show its ruler. Walls use length, height or thickness.',
  checkClearances:'Check staged edits for conflicts. With kind and id check door swing or nearest fixture gap at mid-height.',
  highlight:'Identify an element in the room, using its actual geometry.',
  moveObject:'Move planned floor furniture by inches relative to viewer, toward/away from targetKind and targetId, or to a floor point using markId.',
  modifyElement:'Patch only the named element. Dimensions in inches, yaw in radians. Use flip:true to flip a door.',
  previewMaterial:'Try a swatch on a specific surface. Copy exact previous swatch data for color comparisons.',
  revertChange:'Drop one included operation by original zero-based review index. Dependent operations may drop too.',
};
export const plannerDefinitions: CallBatch['definitions']=(Object.keys(schemas) as Name[]).map(name=>{
  const parameters=z.toJSONSchema(schemas[name],{target:'draft-7',io:'input'});
  delete parameters.$schema;
  return {type:'function',function:{name,description:descriptions[name],parameters}};
});
type Color = Extract<SurfaceAction,{kind:'previewMaterial'}>;
type Choices = {current:Color;other?:Color};
type Context = Pick<AIRequest,'plan'|'marks'|'detectedObjects'> & {viewer?:Parameters<typeof inspectSpace>[1]['viewer']};

function getItem(p:Plan, kind:AIFocus['kind'], key:string) {
  const item=(kind==='wall'?p.walls:kind==='door'?p.openings:kind==='room'?p.rooms:
    kind==='cutout'?p.cutouts:p.fixtures).find(x=>x.id===key);
  if (!item) throw Error('Unknown element ID.');
  return item;
}

function changes(draft:ProposalReview) {
  return draft.activeProposal?.changes.map((c,index)=>({
    index,operation:c.kind,kept:draft.includesChange(index),target:draft.changeTarget(index)
  }));
}

/** One detached, bounded transaction. Only the workspace can publish it. */
export class PlannerTurn {
  private draft: ProposalReview;
  private readonly existing:boolean;
  private readonly before:boolean;
  private dirty=false;
  private failure?:{name:string;detail:string;round:number};
  private publishable=false;
  private readonly focus:AIFocus[]=[];
  private readonly ids=new Set<string>();
  private rounds=0;
  private count=0;
  private colors?:Choices;
  readonly context;
  constructor(private input:Context, live:ProposalReview, history:unknown, colors?:Choices) {
    this.existing=live.isCurrent(input.plan);
    this.before=this.existing && live.previewCompareMode==='before';
    this.draft=live.forkPreview(input.plan);
    this.colors=colors;
    this.context={view:this.before?'before':this.existing?'after':'committed',changes:changes(this.draft),
      recentEdits:history,swatches:colors};
  }
  get plan() {return this.before ? this.input.plan : this.draft.previewPlan ?? this.input.plan;}
  get proposal() {return this.draft.activeProposal;}
  get edited() {return this.dirty;}
  get used() {return this.count>0;}
  get pending() {return this.publishable && this.existing && this.dirty ? this.draft : undefined;}
  get swatches() {return this.colors;}
  batch(calls:FunctionCall[]) {
    if (++this.rounds>5 || (this.count+=calls.length)>12) throw Error('AI tool limit reached. Try a smaller request.');
    for (const c of calls) {
      if (this.ids.has(c.id)) throw Error('Duplicate AI tool call. Nothing was applied.');
      this.ids.add(c.id);
    }
  }
  private point(f:AIFocus) {
    const previous=this.focus.findIndex(x=>x.id===f.id && x.kind===f.kind);
    if (previous>=0) this.focus.splice(previous,1);
    this.focus.unshift(f);
    this.focus.length=Math.min(this.focus.length,4);
  }
  private write(proposal:Proposal, material?:Color) {
    if (this.before) throw Error('Switch to After to edit the preview.');
    const base=this.input.plan, current=this.plan;
    const next=this.draft.forkPreview(base);
    if (!this.existing) {
      next.propose(base,{summary:proposal.summary,changes:[...(this.proposal?.changes ?? []),...proposal.changes]});
    } else if (!next.keptCount) throw Error('No changes are currently kept.');
    else if (material) next.previewMaterial(base,material.target,material.material);
    else {
      const changed=applyProposal(current,proposal);
      if (changed===current || !next.editPreview(base,d=>{Object.assign(d,changed);}))
        throw Error('That change could not be previewed.');
    }
    const problems=proposalProblems(current,next.previewPlan!,this.input.detectedObjects);
    if (problems.length) throw Error(problems[0].text+' The step was rejected. Try another position.');
    this.draft=next;
    this.dirty=true;
    this.failure=undefined;
  }
  execute(call:FunctionCall, progress:(name:Name)=>void): unknown {
    const name=call.function.name as Name;
    this.publishable=false;
    const readOnly=['inspectSpace','inspectPlan','measure','checkClearances','highlight'].includes(name);
    // Do not let another call in a parallel batch silently clear a failed
    // edit. The model must first see its error, then correct that operation.
    if (this.failure && !readOnly && (this.failure.round===this.rounds || this.failure.name!==name))
      return {error:'Previous operation failed. Correct it before making any other edit.'};
    try {
      if (!Object.hasOwn(schemas,name)) throw Error('Unknown planner tool.');
      progress(name);
      const args=JSON.parse(call.function.arguments);
      const plan=this.plan;
      switch(name) {
        case 'inspectSpace': return inspectSpace(plan,this.input,schemas.inspectSpace.parse(args));
        case 'inspectPlan': {
          const {kind,id}=schemas.inspectPlan.parse(args);
          if (!kind && !id) return {...this.context,changes:changes(this.draft),swatches:this.colors};
          if (!kind || !id) throw Error('Specify both kind and id.');
          return {item:getItem(plan,kind,id),anchor:elementAnchor(plan,kind,id)};
        }
        case 'measure':
        case 'checkClearances': {
          const a=schemas[name].parse(args);
          if (!a.kind && !a.id) return {problems:proposalProblems(this.input.plan,plan,this.input.detectedObjects)};
          if (!a.kind || !a.id) throw Error('Specify both kind and id.');
          const guide='dimension' in a?a.dimension:a.kind==='door'?'swing':'clearance';
          const target={kind:a.kind,id:a.id,guide} as const;
          const g=buildGuide(plan,target);
          if (!g) throw Error('No supported measurement for this visible element.');
          this.point({...target,label:g.label});
          const [p,q]=g.lines[0];
          return {label:g.label,description:g.reply,blocked:g.warning,blocker:g.blocker?.id,
            inches:Math.hypot(p.x-q.x,p.y-q.y,p.z-q.z)};
        }
        case 'highlight': {
          const f=schemas.highlight.parse(args);
          getItem(plan,f.kind,f.id);
          this.point(f);
          return {anchor:elementAnchor(plan,f.kind,f.id)};
        }
        case 'moveObject': {
          const a=schemas.moveObject.parse(args);
          const f=plan.fixtures.find(x=>x.id===a.id);
          if (!f || f.locked || f.kind!=='new' || f.shape!=='box' || f.attachment.kind!=='floor' ||
              !validSubject(plan,{kind:'fixture',id:f.id})) throw Error('Choose unlocked planned floor furniture.');
          let x=f.x,y=f.y;
          if (a.direction==='point') {
            const mark=this.input.marks.find(m=>m.id===a.markId);
            if (!mark || mark.kind!=='point' || mark.surface!=='floor' || Math.abs(mark.z)>=3)
              throw Error('Choose a current floor mark.');
            x=mark.x; y=mark.y;
          } else {
            if (!a.inches) throw Error('Specify the movement distance in inches.');
            let axis:number[]|undefined;
            if (a.direction==='toward'||a.direction==='away') {
              const p=a.targetKind && a.targetId && elementAnchor(plan,a.targetKind,a.targetId);
              if (!p) throw Error('Choose a target element.');
              axis=[p.x-x,p.y-y];
            } else axis=a.direction==='left'||a.direction==='right'?this.input.viewer?.right:this.input.viewer?.forward;
            if (!axis || !Math.hypot(...axis)) throw Error('The direction is unavailable.');
            const amount=a.inches*(a.direction==='left'||a.direction==='back'||a.direction==='away'?-1:1)/Math.hypot(...axis);
            x+=axis[0]*amount; y+=axis[1]*amount;
          }
          this.write({summary:'Move '+(f.label||f.category),changes:[{kind:'patchFixture',id:f.id,patch:{x,y}}]});
          this.point({kind:'fixture',id:f.id,label:'Moved'});
          return getItem(this.plan,'fixture',f.id);
        }
        case 'modifyElement': {
          const a=schemas.modifyElement.parse(args);
          const op={wall:'patchWall',door:'patchOpening',room:'patchRoom',fixture:'patchFixture',cutout:'patchCutout'}[a.kind];
          if (a.kind==='fixture' && !validSubject(plan,a)) throw Error('Choose a visible fixture.');
          const change={kind:op,id:a.id,patch:a.patch};
          // applyProposal validates the concrete operation against its strict patch schema.
          this.write({summary:'Adjust '+a.kind,changes:[change as Proposal['changes'][number]]});
          this.point({kind:a.kind,id:a.id,label:'Updated'});
          return getItem(this.plan,a.kind,a.id);
        }
        case 'previewMaterial': {
          const a=schemas.previewMaterial.parse(args);
          const current:Color={kind:'previewMaterial',...a};
          resolveSpatialSurface({id:'tool',title:'Preview',anchor:{kind:'viewer'},
            blocks:[{kind:'actions',items:[{label:'Preview',variant:'primary',action:current}]}]},plan);
          this.write(materialProposal(plan,a.target,a.material),current);
          const old=this.colors?.current;
          if (!old || JSON.stringify(old.material)!==JSON.stringify(current.material) ||
              JSON.stringify(old.target)!==JSON.stringify(current.target))
            this.colors={current,other:old && JSON.stringify(old.target)===JSON.stringify(current.target)?old:undefined};
          return {previewed:a.material.label};
        }
        case 'revertChange': {
          const {index}=schemas.revertChange.parse(args);
          if (this.before || !this.existing || !this.draft.includesChange(index)) throw Error('Choose a kept change in After.');
          const candidate=this.draft.forkPreview(this.input.plan);
          candidate.toggleChange(this.input.plan,index,false);
          if (candidate.includesChange(index)) throw Error('Change is still required.');
          this.draft=candidate;
          this.dirty=true;
          this.failure=undefined;
          this.focus.length=0;
          return {changes:changes(candidate),kept:candidate.keptCount};
        }
      }
    } catch(error) {
      const detail=error instanceof z.ZodError ? 'Invalid parameters for this tool. Check the target and supplied fields.' :
        error instanceof Error ? error.message.slice(0,480) : 'Invalid arguments.';
      if (!readOnly) this.failure={name,detail,round:this.rounds};
      return {error:detail};
    }
  }
  finish(result:AIResult):AIResult {
    if (this.failure) {
      this.dirty=false;
      return {reply:'I left the preview unchanged. '+this.failure.detail};
    }
    if (this.dirty && result.proposal) throw Error('Return a reply without a second proposal after tool edits.');
    if (this.dirty && !this.existing) result.proposal=this.proposal!;
    if (!result.proposal || this.dirty) {
      for (const f of result.focus ?? []) if (!this.focus.some(x=>x.id===f.id && x.kind===f.kind)) this.point(f);
      if (this.focus.length) result.focus=this.focus.slice();
    }
    if (this.dirty) {
      const problems=proposalProblems(this.input.plan,this.plan,this.input.detectedObjects);
      if (problems.length) {
        result.warnings=problems.map(p=>p.text);
        result.warningFixtures=[...new Set(problems.map(p=>p.fixtureId).filter(Boolean))];
      }
      this.publishable=true;
    }
    return result;
  }
}
