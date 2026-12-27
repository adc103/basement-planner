import {FIT_FALLBACK,framingHint,geometryHint} from '../core/photo-quality.js';
import {fitPhoto} from './landmarks.js';
import {CODE_API,codeData,codeProgram,photoPixels,sandbox,type Sandbox} from './code-runner.js';
import {recordAttempt} from '../capture/photo-diagnostics.js';
import {renderPhotoView,viewBox,type PhotoViewSpec} from '../capture/photo-view.js';
import {measurementPath,type Measurement} from '../core/measurement.js';
import {measureFace} from '../core/photo-face.js';
import {depthText,FULL_H,FULL_W,geometry,lens,photoDepth} from '../core/photo-grid.js';
import {photoCamera} from '../core/photo-path.js';
import {standOnFloor} from '../core/photo-floor.js';
import {measureRectFace} from '../core/photo-rect-face.js';
import {measureSurface} from '../core/photo-surface.js';
import {measurePath} from '../core/photo-path.js';
import { questTable } from '../core/quest-photo.js';
import { measureTop } from '../core/photo-rectangle.js';
import { inspectTop } from '../core/photo-top.js';
import { combine, describeRegion, distance, probe, project, reconstruct, region, span, type Frame, type UV } from '../core/photo-measure.js';
import type { Anchor } from '../core/aiSpatial.js';
import { z } from 'zod';
import { elementAnchor } from '../core/aiSpatial.js';
import { INCH_M } from '../core/units.js';
import { inspectSpace, locateSpatialReference } from '../core/ai-neighborhood.js';
import { findPlacements } from '../core/placements.js';
import { buildGuide } from '../core/ai-guides.js';
import { validSubject } from '../core/ai-followup.js';
import { regionForFixture } from '../core/hidden-regions.js';
import { proposalProblems } from '../core/proposal-check.js';
import { applyProposal, ProposalReview, type Proposal } from '../core/proposal.js';
import { resolveSpatialSurface, materialProposal, SurfaceMaterialSchema, SurfaceTargetSchema, type SurfaceAction } from '../core/spatialUI.js';
import { newId, type Plan } from '../core/plan.js';
import type { AIFocus, AIRequest, AIResult } from './service.js';
import type { CallBatch, FunctionCall } from './client.js';

const id=z.string().min(1).max(160);
const element=z.enum(['wall','door','fixture','cutout','room']);
const dimension=z.enum(['width','height','depth','length','thickness']);
const number=z.number().finite();
const reference=z.strictObject({kind:z.enum(['viewer','gaze','scan','mark','wall','fixture','door','room','cutout']),id:id.optional()});
const unit=number.min(0).max(1);
const uv=z.tuple([unit,unit]);
const index=z.number().int().min(0).max(3);
const sample=z.strictObject({photoIndex:index,at:uv.optional(),pointer:z.boolean().optional()});
const endpoint=z.union([sample,z.strictObject({markId:id}),z.strictObject({measureId:id,end:z.enum(['a','b'])})]);
const furnitureSize = number.min(2).max(240);
const placementPoint = z.union([reference, z.strictObject({x:number,y:number})]);
const schemas={
  viewPhoto:z.strictObject({photoIndex:index,view:z.enum(['photo','depth-guide']).optional(),
    box:z.tuple([unit,unit,unit,unit]).optional(),outline:z.array(uv).min(1).max(16).optional()}),
  measurePhoto:z.strictObject({photoIndex:index,start:uv,end:uv}),
  probeSurface:sample,
  measureLandmarks:z.strictObject({photoIndex:index,subject:z.string().trim().min(1).max(28),
    kind:z.enum(['top','face','square','rail']),points:z.array(uv).min(4).max(10),dimensionsOnly:z.boolean()}),
  runCode:z.strictObject({photoIndex:index,code:z.string().min(1).max(12000)}),
  inspectPhotoRegion:z.strictObject({photoIndex:index,subject:z.string().trim().min(1).max(28).optional(),at:uv.optional(),pointer:z.boolean().optional(),box:z.tuple([unit,unit,unit,unit]).optional(),
    face:z.boolean().optional(),outline:z.array(uv).min(3).max(16).optional(),support:uv.optional(),
    points:z.array(uv).min(1).max(16).optional(),corners:z.tuple([uv,uv,uv,uv]).optional(),view:z.enum(['photo','depth-guide']).optional()}),
  inspectObject:z.strictObject({views:z.array(sample).min(1).max(4),yaw:number.min(-6.29).max(6.29)}),
  measureBetween:z.strictObject({from:endpoint,to:endpoint}),
  inspectSpace:z.strictObject({from:reference,to:reference.optional(),heightIn:number.min(0).max(1200).optional()}),
  findPlacements:z.strictObject({
    item:z.union([z.strictObject({fixtureId:id}),z.strictObject({width:furnitureSize,depth:furnitureSize,height:furnitureSize})]),
    roomId:id.optional(), near:placementPoint.optional(), at:placementPoint.optional(),
    yaw:number.min(-6.29).max(6.29).optional(), clearanceIn:number.min(0).max(120).optional(),
    clearanceSide:z.enum(['any','all','front','right','back','left']).optional(),
  }),
  inspectPlan:z.strictObject({kind:element.optional(),id:id.optional()}),
  measure:z.strictObject({kind:element,id,dimension}),
  checkClearances:z.strictObject({kind:z.enum(['fixture','door']).optional(),id:id.optional()}),
  highlight:z.strictObject({kind:element,id,label:z.string().trim().min(1).max(48)}),
  moveObject:z.strictObject({id,direction:z.enum(['left','right','forward','back','toward','away','point','position']),
    x:number.optional(), y:number.optional(), inches:number.positive().max(1200).optional(),targetKind:element.optional(),targetId:id.optional(),markId:id.optional()}),
  setObjectHidden:z.strictObject({hidden:z.boolean(),target:z.strictObject({kind:z.enum(['fixture','hidden-region']),id})}),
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
  measureLandmarks:'First choice for photo sizing. Give normalized [x,y] landmarks on the original photo from top left [0,0] to bottom right [1,1]. For top (level rectangular top), face (vertical or tilted rectangle), or square (open square wall shelf) give four outer corners in perimeter order, no repeat. For rail (one freestanding inverted U bar) give exactly 10 points in order: left and right upright bases at floor, left foot far then near ends, right foot far then near ends, upper tube top then underside at center, left then right outer upright edges at equal height. Set dimensionsOnly true ONLY for a simple request for all dimensions in inches of one object with no further question or action. This draws the outline and returns estimates and quality flags.',
  runCode:'For other shapes, custom investigations or failed fits. Run your own JavaScript on a photo\'s headset data to find, size and draw things. You decide the method. Answer what was asked, from this data first, in few runs.\n'+CODE_API,
  viewPhoto:'Look closer at an attached photo. The next message holds an enlarged image of box [left,top,right,bottom] in normalized photo coordinates, with optional outline points drawn on it and a scale in whole-photo coordinates. Omit box to frame the outline.',
  measurePhoto:'Measure a line between normalized [x,y] image points on one xr-view photo. Top left is [0,0].',
  probeSurface:'Get a physical 3D point and local normal. Omit at to use the shutter target. Explicit coordinates require xr-view.',
  inspectPhotoRegion:'Name the object with subject (up to 28 characters). For any flat vertical or tilted surface use view + outline and face:true without support. For a level top use view + outline (3–16 perimeter points, no repeated first point) and optional support [x,y] just outside the base on the supporting surface for object height. For any shape supply view and points alone (1-16 normalized [x,y] landmarks in order) for position and consecutive 3D spans. Use photo when xr-view or questPhotoPoints, otherwise depth-guide if attached. Omit at for shutter target or use pointer:true for the indicated point. Optional [left,top,right,bottom] crop for xr-view only. For rectangular tops give corners in perimeter order, normalized [x,y] from top left, with view (photo for xr-view or questTableCorners, or depth-guide for the paired guide only), without at/box/pointer.',
  inspectObject:'Combine overlapping physical patches of the same subject. Supply width axis yaw in plan radians. Observed spans only.',
  measureBetween:'3D distance between two point marks, saved ruler endpoints or photo samples. Use pointer:true without at for tracked pointerHit endpoints, including without a depth map.',
  inspectSpace:'Find nearest plan edges and physical scan centers from viewer, plan gaze, point mark, scan top center or element. Supply id except for viewer/gaze. Optional to gives anchor span and plan intersections at heightIn (default 30 inches).',
  findPlacements:'Find floor placements in a modeled room, or check one exact spot with at. Give an existing floor fixture ID or the new item width, depth and height in inches. Specify roomId or near a point or reference. Optional yaw fixes the orientation in radians. Walking clearance defaults to 36 inches along any one full side. Use all or a named side when requested. Returns checked coordinates, walking gaps, and named blockers including door swings. Read-only.',
  inspectPlan:'Read a staged element by kind and id, or list review changes and recent edits. Door includes windows.',
  measure:'Measure a dimension in inches and show its ruler. Walls use length, height or thickness.',
  checkClearances:'Check staged edits for conflicts. With kind and id check door swing or nearest fixture gap at mid-height.',
  highlight:'Identify an element in the room, using its actual geometry.',
  moveObject:'Preview a move of the selected real or planned floor furniture. Use a floor mark, a direction and inches, or direction position with the checked x and y from findPlacements. A real object stays in place physically and gets a movable planned copy.',
  setObjectHidden:'Preview Hide this or Show real object using the actual bounds and ID of the selected real fixture. To show it again, also accepts the ID of the hidden region. Only Apply keeps the change.',
  modifyElement:'Patch only the named element. Dimensions in inches, yaw in radians. Use flip:true to flip a door.',
  previewMaterial:'Try a swatch on a specific surface. Copy exact previous swatch data for color comparisons.',
  revertChange:'Drop one included operation by original zero-based review index. Dependent operations may drop too.',
};
export const plannerDefinitions: CallBatch['definitions']=(Object.keys(schemas) as Name[]).map(name=>{
  const parameters=z.toJSONSchema(schemas[name],{target:'draft-7',io:'input'});
  delete parameters.$schema;
  return {type:'function',function:{name,description:descriptions[name],parameters}};
});
const TOOL_ROUNDS=12,TOOL_CALLS=24;
const shownSchema=z.object({subject:z.string().trim().max(28).optional(),
  points:z.array(z.tuple([number,number,number])).min(2).max(32),
  edges:z.array(z.tuple([z.number().int().min(0).max(31),z.number().int().min(0).max(31)])).min(1).max(32).optional()});
type Color = Extract<SurfaceAction,{kind:'previewMaterial'}>;
type Choices = {current:Color;other?:Color};
type Context = Pick<AIRequest,'plan'|'marks'|'detectedObjects'> & {
  photos?:readonly {blob?:Blob;frame?:Frame;guide?:Blob;context?:import('../core/aiContext.js').AIPhotoContext}[];
  epoch?:number;
  sandbox?:Sandbox;
  viewer?:Parameters<typeof inspectSpace>[1]['viewer']};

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
  readonly regionChecks:string[]=[];
  answeredBy?:string;
  /** The model's readable thinking, one entry per request, for the private ZIP. */
  readonly thinking:string[]=[];
  private readonly kept=new Map<number,Record<string,unknown>>();
  /** Every tool call this turn, including the looks that measure nothing. */
  readonly calls:{name:string;arguments:string;error?:string}[]=[];
  private views:{photo:Blob;spec:PhotoViewSpec;label:string}[]=[];
  private viewCount=0;
  preview?:Measurement;
  previewFrame?:Frame;
  /** Shows a code drawing as soon as it exists, before the answer is finished. */
  onDraft?:(preview:Measurement,frame:Frame)=>void;

  private sample(s:z.infer<typeof sample>,explicit=false){
    const photo=this.input.photos?.[s.photoIndex],f=photo?.frame;
    if(!f||!photo?.context?.depthView)throw Error('No depth snapshot. Use point marks or confirmed dimensions.');
    if(f.epoch!==this.input.epoch)throw Error('Room alignment changed. Retake the photo.');
    if((s.at||explicit)&&(!f.registered||photo.context.registration!=='xr-view'))
      throw Error('Image is not registered. Omit coordinates to inspect the physical shutter target.');
    if(s.pointer){
      const at=photo.context.depthView.pointer;
      if(!at||s.at)throw Error('A verified pointer target is required, without at.');
      return {f,at};
    }
    return {f,at:s.at??photo.context.depthView.target};
  }
  private endpoint(e:z.infer<typeof endpoint>):Anchor{
    if('photoIndex' in e){
      const hit=this.input.photos?.[e.photoIndex]?.context?.pointerHit;
      if(e.pointer&&hit&&!e.at){
        if(hit.epoch!==this.input.epoch)throw Error('Room alignment changed. Retake both photos.');
        const [x,y,z]=hit.point;
        return {x,y,z};
      }
      const {f,at}=this.sample(e);
      return probe(f,at).point;
    }
    if('markId' in e){
      const mark=this.input.marks.find(m=>m.id===e.markId);
      if(mark?.kind==='point')return {x:mark.x,y:mark.y,z:mark.z};
    }else{
      const measure=this.plan.measures.find(m=>m.id===e.measureId);
      if(measure)return measure[e.end];
    }
    throw Error('Use a point mark or an existing measure endpoint.');
  }
  private line(a:Anchor,b:Anchor,source:string){
    const result=span(a,b);
    if(result.distanceIn<.01)throw Error('Select distinct endpoints.');
    this.previewFrame=undefined;
    this.preview=measurementPath([a,b]);
    return {...result,source};
  }
  private draft: ProposalReview;
  private readonly existing:boolean;
  private readonly before:boolean;
  private dirty=false;
  private failure?:{name:string;detail:string;round:number};
  private publishable=false;
  private readonly focus:AIFocus[]=[];
  private readonly ids=new Set<string>();
  private rounds=0;
  /** True when the model has at most one more round of tools, so should answer. */
  get wrappingUp(){return this.rounds>=TOOL_ROUNDS-1||this.count>=TOOL_CALLS-2;}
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
  private hasPhotoView(entry:{frame?:Frame;context?:import('../core/aiContext.js').AIPhotoContext}){
    return !!(entry.frame?.registered?entry.context?.registration==='xr-view':entry.context?.questPhotoPoints&&entry.frame?.quest);
  }
  /** For a model that cannot call tools, so cannot run code: the depth as text. */
  depthNotes(){
    const notes=(this.input.photos??[]).flatMap((entry,index)=>{
      const f=entry.frame,grid=f&&this.codeable(entry)?photoDepth(f):undefined;
      return f&&grid?['Depth readings for photo '+index+'.\n'+lens(grid)+' The floor is at height '+(f.floorIn??0)+' in.\n'+
        geometry(grid)+'\n'+depthText(grid,0,0,1,1,FULL_W*FULL_H)]:[];
    });
    return notes.length?['You cannot run code or call tools here. These are the headset\'s own depth readings of the photos. Answer any size question from them: use many readings, ignore background and outliers, and say what you assumed.',...notes].join('\n\n'):'';
  }
  /** The photos code can measure: current depth that lines up with the picture. */
  private codeable(entry:{frame?:Frame;context?:import('../core/aiContext.js').AIPhotoContext}){
    return !!entry.frame&&entry.frame.epoch===this.input.epoch&&this.hasPhotoView(entry);
  }
  /** One normalized set of landmarks in, one local measurement and editable preview out. */
  async measureLandmarks(call:FunctionCall,progress:(name:Name)=>void,signal?:AbortSignal){
    this.publishable=false;
    progress('measureLandmarks');
    let args:z.infer<typeof schemas.measureLandmarks>|undefined;
    let f:Frame|undefined;
    const log=<T extends object>(result:T,error?:string)=>{
      this.calls.push({name:'measureLandmarks',arguments:call.function.arguments.slice(0,2000),error});
      if(args&&f)recordAttempt(f,{name:'measureLandmarks',args,result});
      return result;
    };
    try{
      args=schemas.measureLandmarks.parse(JSON.parse(call.function.arguments));
      const {photoIndex,kind,points,subject,dimensionsOnly}=args;
      const entry=this.input.photos?.[photoIndex];
      if(!entry?.frame||!entry.blob||!this.codeable(entry))throw Error('Need a current calibrated photo with depth.');
      f=entry.frame;
      const framing=framingHint(args);
      if(framing)return log({error:framing,next:FIT_FALLBACK},framing);
      const start=performance.now();
      const {preview,dimensionsIn,flags,validation}=await fitPhoto(f,entry.blob,{kind,points,subject},signal);
      signal?.throwIfAborted();
      if(entry.context?.depthView?.unchecked)flags.push('unconfirmed depth');
      const elapsedMs=Math.round(performance.now()-start);
      const hint=geometryHint(flags,validation.absolute);
      // Code would read the same unconfirmed depth, so only that needs a new photo.
      if(hint)return log({error:hint,...(flags.includes('unconfirmed depth')?{retake:true}:{next:FIT_FALLBACK}),flags,validation,elapsedMs},hint);
      this.preview=preview;
      this.previewFrame=f;
      this.regionChecks.push('photo '+photoIndex+' local '+kind+' (in) '+Object.values(dimensionsIn).join('/'));
      this.onDraft?.(preview,f);
      const result={dimensionsIn,flags,validation,elapsedMs,points:preview.points,edges:preview.edges};
      log(result);
      return {...result,dimensionsOnly};
    }catch(error){
      signal?.throwIfAborted();
      const detail=(error instanceof Error?error.message:'Invalid landmarks').slice(0,400);
      return log({error:detail,next:FIT_FALLBACK},detail);
    }
  }
  async runCode(call:FunctionCall,progress:(name:Name)=>void,signal?:AbortSignal):Promise<unknown>{
    this.publishable=false;
    const record=<T extends object>(result:T&{error?:unknown})=>{
      this.calls.push({name:'runCode',arguments:call.function.arguments.slice(0,12000),...(typeof result.error==='string'?{error:result.error}:{})});
      return result;
    };
    try{
      progress('runCode');
      const {photoIndex,code}=schemas.runCode.parse(JSON.parse(call.function.arguments));
      const entry=this.input.photos?.[photoIndex],f=entry?.frame;
      if(!entry||!f||!this.codeable(entry))throw Error('That photo has no depth data that lines up with it.');
      const camera=f.registered?f:photoCamera(f);
      if(!camera)throw Error('No usable photo projection.');
      const data=codeData(f,camera,entry.blob&&await photoPixels(entry.blob).catch(()=>undefined));
      data.keep=this.kept.get(photoIndex);
      const run=await(this.input.sandbox??sandbox)(codeProgram(code),data,signal);
      if(run.keep)this.kept.set(photoIndex,run.keep);
      const done=(extra:object)=>{
        const result={logs:run.logs??[],...extra};
        recordAttempt(f,{name:'runCode',args:{photoIndex,code},result});
        return record(result);
      };
      if(run.error)return done({error:run.error});
      const show=(run.value as {show?:unknown}|null|undefined)?.show;
      if(show===undefined)return done({result:run.value});
      const shown=shownSchema.safeParse(show);
      if(!shown.success)return done({result:run.value,error:'show was not drawn: '+shown.error.issues[0]!.message});
      const points=shown.data.points.map(([x,y,z])=>({x,y,z}));
      const edges=shown.data.edges??points.slice(1).map((_,i):[number,number]=>[i,i+1]);
      if(edges.some(([a,b])=>a===b||a>=points.length||b>=points.length))
        return done({result:run.value,error:'show was not drawn: each edge joins two different points by index.'});
      this.preview={subject:shown.data.subject,points,edges,evidence:points.map(()=>'fitted')};
      this.previewFrame=f;
      const drawnIn=edges.map(([a,b])=>span(points[a]!,points[b]!).distanceIn);
      this.regionChecks.push('photo '+photoIndex+' code spans (in) '+drawnIn.join('/'));
      this.onDraft?.(this.preview,f);
      // Show the model where its drawing lands on the photo.
      const marks:UV[]=points.map(p=>project(camera,p)??[0,0]);
      this.queueView(photoIndex,'photo',{points:marks,edges},'Your drawing');
      return done({result:run.value,drawnIn});
    }catch(error){
      signal?.throwIfAborted();
      return record({error:(error instanceof Error?error.message:String(error)).slice(0,600)});
    }
  }
  get definitions(){
    const frames=this.input.photos;
    const codeable=!!frames?.some(p=>this.codeable(p));
    const hasDepth=frames?.some(p=>p.frame&&p.frame.epoch===this.input.epoch);
    const aligned=hasDepth&&frames?.some(p=>p.frame?.registered&&p.context?.registration==='xr-view'&&p.frame.epoch===this.input.epoch);
    return plannerDefinitions.filter(d=>{
      if(d.type!=='function')return true;
      const name=d.function.name;
      if(name==='measureLandmarks')return !!frames?.some(p=>p.blob&&this.codeable(p));
      if(name==='runCode')return codeable;
      if(codeable&&['inspectPhotoRegion','measurePhoto','probeSurface','inspectObject'].includes(name))return false;
      if(name==='measurePhoto')return aligned;
      if(name==='viewPhoto')return !!frames?.some(p=>p.blob);
      return hasDepth||!['probeSurface','inspectObject','inspectPhotoRegion'].includes(name);
    });
  }
  get plan() {return this.before ? this.input.plan : this.draft.previewPlan ?? this.input.plan;}
  get proposal() {return this.draft.activeProposal;}
  get edited() {return this.dirty;}
  /** A photo code could measure, that no code has looked at this turn. */
  get codeUntried() {return !this.calls.some(c=>c.name==='runCode')&&!!this.input.photos?.some(p=>this.codeable(p));}
  get used() {return this.count>0;}
  get pending() {return this.publishable && this.existing && this.dirty ? this.draft : undefined;}
  get swatches() {return this.colors;}
  batch(calls:FunctionCall[]) {
    if (++this.rounds>TOOL_ROUNDS || (this.count+=calls.length)>TOOL_CALLS) throw Error('AI tool limit reached. Try a smaller request.');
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
  /** At most eight images a turn, so a confused model cannot keep looking. */
  private queueView(photoIndex:number,view:'photo'|'depth-guide',spec:PhotoViewSpec,why:string){
    const entry=this.input.photos?.[photoIndex];
    const photo=view==='depth-guide'?entry?.guide:entry?.blob;
    if(!photo||this.views.length>=4||this.viewCount>=8)return false;
    this.viewCount++;
    this.views.push({photo,spec,label:why+', photo '+photoIndex+' '+view+', showing box '+
      JSON.stringify(viewBox(spec).map(v=>Math.round(v*1000)/1000))});
    return true;
  }
  /** Draws the queued images. One that cannot be drawn is left out. */
  async renderViews(){
    const out:{label:string;image:Blob}[]=[];
    for(const v of this.views.splice(0)){
      try{out.push({label:v.label,image:await renderPhotoView(v.photo,v.spec)});}
      catch{ /* The measurement itself still stands. */ }
    }
    return out;
  }
  execute(call:FunctionCall, progress:(name:Name)=>void): unknown {
    const trace:unknown[]=[];
    const result=this.run(call,progress,trace);
    const name=call.function.name;
    const error=(result as {error?:string}|undefined)?.error;
    this.calls.push({name,arguments:call.function.arguments.slice(0,2000),...(error?{error}:{})});
    // Only schema-validated measurement arguments enter the private replay.
    if(name==='inspectPhotoRegion'||name==='probeSurface'||name==='measurePhoto'){
      try{
        const args=schemas[name].parse(JSON.parse(call.function.arguments));
        recordAttempt(this.input.photos?.[args.photoIndex]?.frame,{name,args,result,trace});
        if(name==='inspectPhotoRegion'){
          // Show the model where its marks landed, even when the fit failed.
          const q=schemas.inspectPhotoRegion.parse(args),marks=q.outline??q.corners??q.points;
          if(q.view&&marks)this.queueView(q.photoIndex,q.view,{points:marks,closed:!q.points},'Your marked points');
        }
      }catch{ /* Invalid arguments never enter the archive. */ }
    }
    return result;
  }
  private run(call:FunctionCall,progress:(name:Name)=>void,trace:unknown[]):unknown{
    const name=call.function.name as Name;
    this.publishable=false;
    const readOnly=['measureLandmarks','runCode','viewPhoto','measurePhoto','measureBetween','inspectPhotoRegion','inspectObject','probeSurface','inspectSpace','findPlacements','inspectPlan','measure','checkClearances','highlight'].includes(name);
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
        case 'measureLandmarks': throw Error('Landmarks run asynchronously.');
        case 'runCode': throw Error('runCode runs on its own.');
        case 'measurePhoto': {
          const {photoIndex,start,end}=schemas.measurePhoto.parse(args);
          const {f}=this.sample({photoIndex},true);
          const a=probe(f,start),b=probe(f,end);
          return {...this.line(a.point,b.point,'estimated XR depth'),samples:[a,b]};
        }
        case 'measureBetween': {
          const {from,to}=schemas.measureBetween.parse(args);
          return this.line(this.endpoint(from),this.endpoint(to),
            'photoIndex' in from||'photoIndex' in to?'includes physical hit-test or depth estimate':'plan or marked endpoint span');
        }
        case 'probeSurface': {
          const {f,at}=this.sample(schemas.probeSurface.parse(args));
          return {...probe(f,at),source:'estimated XR depth'};
        }
        case 'viewPhoto': {
          const a=schemas.viewPhoto.parse(args);
          if(!this.queueView(a.photoIndex,a.view??'photo',{box:a.box,points:a.outline,closed:true},'Requested view'))
            throw Error('No image available, or the image limit for this request is reached.');
          return {attached:'The image follows.'};
        }
        case 'inspectPhotoRegion': {
          const query=schemas.inspectPhotoRegion.parse(args);
          const display=(shape?:Measurement)=>{
            if(shape)shape.subject=query.subject;
            this.preview=shape;
            this.previewFrame=shape?this.input.photos?.[query.photoIndex]?.frame:undefined;
          };
          if(query.face&&(!query.outline||query.support))throw Error('Use face with an outline and no support point.');
          if(query.support&&!query.outline)throw Error('Support requires a level outline.');
          if(query.points||query.outline){
            if(query.points&&query.outline)throw Error('Choose points or outline.');
            if(!query.view||query.corners||query.at||query.pointer||query.box)throw Error('Use points or outline with a view.');
            const entry=this.input.photos?.[query.photoIndex];
            const {f}=this.sample({photoIndex:query.photoIndex});
            if(query.view==='depth-guide'&&(!entry?.guide||f.registered))throw Error('No paired depth guide.');
            if(query.view==='photo'&&!(f.registered?entry?.context?.registration==='xr-view':entry?.context?.questPhotoPoints&&f.quest))
              throw Error('No usable photo projection. Try the paired depth guide.');
            if(query.outline){
              const outline=query.outline,view=query.view;
              const flat=(fit:()=>ReturnType<typeof measureRectFace>|ReturnType<typeof measureFace>)=>{
                let {points,...face}=fit();
                const stood=standOnFloor(f,view,points);
                if(stood){
                  points=stood;
                  face={...face,sideSpansIn:stood.map((p,i)=>Math.round(distance(p,stood[(i+1)%stood.length]!)*10)/10),
                    scope:face.scope+' Bottom edge set on the scanned floor.'};
                }
                display(measurementPath(points,true,'fitted'));
                this.regionChecks.push('photo '+query.photoIndex+' flat face (in) '+face.sideSpansIn.join('/'));
                return face;
              };
              // Four corners can still be sized when depth is too noisy for a plane fit.
              const orRectangle=<T>(fit:()=>T)=>{
                try{return fit();}
                catch(error){
                  if(outline.length!==4)throw error;
                  try{return flat(()=>measureRectFace(f,outline,view,trace));}
                  catch{throw error;}
                }
              };
              if(query.face)return orRectangle(()=>flat(()=>measureFace(f,outline,view,trace)));
              let level:ReturnType<typeof measureSurface>;
              try{level=measureSurface(f,outline,view,query.support,trace);}
              catch(error){return orRectangle(()=>{throw error;});}
              const {points,...measured}=level;
              let nearest=0,best=Infinity;
              if(query.support)query.outline.forEach(([x,y],i)=>{
                const d=Math.hypot(x-query.support![0],y-query.support![1]);
                if(d<best){best=d;nearest=i;}
              });
              display(measurementPath(points,true,'fitted',measured.supportElevationIn??undefined,nearest));
              this.regionChecks.push('photo '+query.photoIndex+' sides (in) '+measured.sideSpansIn.join('/')+
                ', top '+measured.topElevationIn+', support '+(measured.supportElevationIn??'?')+', height '+(measured.objectHeightIn??'?'));
              return measured;
            }
            const path=measurePath(f,query.points!,query.view,trace,(points,accepted)=>{
              const shape=measurementPath(points,false,f.quest?'fitted':'depth',undefined,0,accepted);
              if(shape&&(!this.preview||shape.edges.length>=this.preview.edges.length))display(shape);
            });
            this.regionChecks.push('photo '+query.photoIndex+' '+query.view+' spans (in) '+path.segments.map(v=>v?.distanceIn??'?').join('/'));
            return path;
          }
          if(query.corners){
            if(!query.view||query.at||query.pointer||query.box)throw Error('Use corners with view alone.');
            const entry=this.input.photos?.[query.photoIndex];
            const quest=query.view==='photo'&&entry?.context?.questTableCorners&&entry.frame?.quest;
            const {f}=this.sample({photoIndex:query.photoIndex},query.view==='photo'&&!quest);
            if(query.view==='depth-guide'&&(!this.input.photos?.[query.photoIndex]?.guide||f.registered))
              throw Error('No depth guide for this photo.');
            let top:ReturnType<typeof measureTop>;
            try{top=quest?questTable(f,query.corners,trace):measureTop(f,query.corners);}
            catch(error){
              // No clear depth edge under some side (clutter, an occluder). The marked
              // corners are still good: fit them to the flat top, or size the rectangle.
              let fitted;
              for(const fit of [()=>measureSurface(f,query.corners!,query.view!,undefined,trace),
                  ()=>measureRectFace(f,query.corners!,query.view!,trace)]){
                try{fitted=fit();break;}catch{ /* Try the next method. */ }
              }
              if(!fitted)throw error;
              const {points,...measured}=fitted;
              display(measurementPath(points,true,'fitted'));
              this.regionChecks.push('photo '+query.photoIndex+' '+query.view+' corners fitted (in) '+measured.sideSpansIn.join('/'));
              return measured;
            }
            display(measurementPath(top.corners,true,'fitted'));
            this.regionChecks.push('photo '+query.photoIndex+' '+query.view+' corners '+top.longSideIn+'x'+top.shortSideIn+' in, edges '+top.edgeSupportOfNine.join('/'));
            return {horizontalTop:top,scope:'Approximate tabletop only. Corners in plan inches. Elevation relative to virtual zero. Base and height unknown.'};
          }
          if(query.view)throw Error('view requires four corners.');
          const {f,at}=this.sample(query,!!query.box);
          const source=query.pointer?'pointer':query.at?'image':'aim';
          const top=query.box?{reason:'explicit crop',estimate:undefined}:inspectTop(f,at);
          const size=top.estimate;
          const check='photo '+query.photoIndex+' '+source+' '+top.reason;
          if(size){
            this.regionChecks.push(check+' '+size.longSideIn+'x'+size.shortSideIn+' in');
            return {horizontalTop:size,scope:'Approximate level rectangular surface with four measured drops. Confirm subject identity. Elevation is above floor.'};
          }
          // Never substitute the hand target for an explicit image query.
          // Keep a pointer-only estimate separate from the gaze patch.
          const pointer=this.input.photos?.[query.photoIndex]?.context?.depthView?.pointer;
          let pointerTop:ReturnType<typeof inspectTop>['estimate'];
          if(pointer&&!query.pointer&&!query.at&&!query.box&&Math.hypot(at[0]-pointer[0],at[1]-pointer[1])>.01){
            try{
              const other=inspectTop(f,pointer);
              pointerTop=other.estimate;
              this.regionChecks.push('photo '+query.photoIndex+' pointer '+other.reason+
                (pointerTop?' '+pointerTop.longSideIn+'x'+pointerTop.shortSideIn+' in':''));
            }catch{this.regionChecks.push('pointer depth unavailable');}
          }
          const observed=describeRegion(f,region(f,at,query.box));
          this.regionChecks.push(check+', patch samples='+observed.samples+', clipped='+observed.clipped+
            ', acrossIn='+(observed.across?.distanceIn??'unknown')+', verticalIn='+(observed.vertical?.distanceIn??'unknown'));
          if(!this.preview&&!observed.clipped&&observed.across?.distanceIn)
            display(measurementPath([observed.across.a,observed.across.b]));
          return {...observed,topCheck:top.reason,pointerTop};
        }
        case 'inspectObject': {
          const {views,yaw}=schemas.inspectObject.parse(args);
          if(new Set(views.map(v=>v.photoIndex)).size!==views.length)throw Error('Use distinct captures.');
          return combine(views.map(v=>{
            const {f,at}=this.sample(v);
            return {f,r:region(f,at)};
          }),yaw);
        }
        case 'inspectSpace': return inspectSpace(plan,this.input,schemas.inspectSpace.parse(args));
        case 'findPlacements': {
          const {at,near,...query}=schemas.findPlacements.parse(args);
          const resolve = (p: z.infer<typeof placementPoint>) =>
            'kind' in p ? locateSpatialReference(plan, this.input, p) : p;
          const viewer = this.input.viewer;
          const eye = viewer?.position;
          const result = findPlacements(plan, this.input.detectedObjects ?? [], {
            ...query,
            at: at && resolve(at),
            near: near ? resolve(near) : !query.roomId && eye ? {x:eye[0],y:eye[1]} : undefined,
          });
          if (!result.fitting.length) {
            for (const {blocker,reason} of result.rejected[0]?.blockedBy ?? []) {
              const {kind,id,name}=blocker;
              if (kind!=='scan' && id && validSubject(plan,{kind,id}))
                this.point({kind,id,label:name.slice(0,48),...(reason==='doorSwing' && {guide:'swing'})});
            }
          }
          if (!eye || !viewer) return result;
          const describe = (option: typeof result.fitting[number]) => {
            const relative = (axis: number[]) => Math.round((option.x-eye[0])*axis[0]!+(option.y-eye[1])*axis[1]!);
            return { ...option, fromViewer: { rightIn: relative(viewer.right), forwardIn: relative(viewer.forward) } };
          };
          return { ...result, fitting: result.fitting.map(describe), rejected: result.rejected.map(describe) };
        }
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
          if (!f || f.locked || f.category==='soffit' || f.shape!=='box' || f.attachment.kind!=='floor' ||
              !validSubject(plan,{kind:'fixture',id:f.id})) throw Error('Choose unlocked visible floor furniture.');
          let x=f.x,y=f.y;
          if (a.direction==='point') {
            const mark=this.input.marks.find(m=>m.id===a.markId);
            if (!mark || mark.kind!=='point' || mark.surface!=='floor' || Math.abs(mark.z)>=3)
              throw Error('Choose a current floor mark.');
            x=mark.x; y=mark.y;
          } else if (a.direction==='position') {
            if (a.x===undefined || a.y===undefined) throw Error('Specify both plan coordinates.');
            x=a.x; y=a.y;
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
          if (Math.hypot(x-f.x,y-f.y)<.01) throw Error('Choose a different spot.');
          const resultId = f.kind==='real' ? newId('fx') : f.id;
          const change: Proposal['changes'][number] = f.kind==='real'
            ? {kind:'relocateFixture',id:f.id,resultId,regionId:newId('hide'),x,y}
            : {kind:'patchFixture',id:f.id,patch:{x,y}};
          this.write({summary:'Move '+(f.label||f.category),changes:[change]});
          this.point({kind:'fixture',id:resultId,label:'Proposed location'});
          return getItem(this.plan,'fixture',resultId);
        }
        case 'setObjectHidden': {
          const {hidden, target} = schemas.setObjectHidden.parse(args);
          if (hidden) {
            const fixture = target.kind === 'fixture' && plan.fixtures.find(f => f.id === target.id);
            const region = fixture && regionForFixture(plan, fixture);
            if (!region) throw Error('Choose a real furniture box to hide.');
            if (!plan.hiddenRegions.some(r => r.id === region.id))
              this.write({summary: 'Hide ' + region.label, changes: [{kind: 'hideRealRegion', region}]});
            return {hidden: true, id: region.id, fixtureId: region.fixtureId, name: region.label};
          }
          const region = plan.hiddenRegions.find(r => target.kind === 'fixture' ? r.fixtureId === target.id : r.id === target.id);
          if (!region) throw Error('Choose a hidden object to show.');
          this.write({summary: 'Show ' + region.label, changes: [{kind: 'restoreRealRegion', id: region.id}]});
          if (region.fixtureId) this.point({kind: 'fixture', id: region.fixtureId, label: region.label.slice(0,48)});
          return {hidden: false, id: region.id, fixtureId: region.fixtureId, name: region.label};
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
      if(name==='inspectPhotoRegion')this.regionChecks.push('region error: '+(error instanceof SyntaxError?'invalid JSON':detail));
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
