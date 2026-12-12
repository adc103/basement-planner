import { z } from 'zod';
import { FINISHES } from './plan.js';

const id = z.string().trim().min(1).max(120);
const label = z.string().trim().min(1).max(48);
const value = z.string().trim().min(1).max(100);
const coordinate = z.number().finite().min(-24000).max(24000);
export const SurfaceTargetSchema = z.discriminatedUnion('kind', [
  z.strictObject({kind:z.literal('default-floor')}),
  ...(['wall','room-floor','room-ceiling','fixture'] as const).map(kind=>z.strictObject({kind:z.literal(kind),id})),
] as [z.ZodDiscriminatedUnionOption<'kind'>, ...z.ZodDiscriminatedUnionOption<'kind'>[]]);
export const SurfaceMaterialSchema = z.strictObject({label,hex:z.string().regex(/^#[0-9a-fA-F]{6}$/),materialId:id.optional(),finish:z.enum(FINISHES).optional()});
export const SurfaceBindSchema = z.union([
  z.strictObject({kind:z.literal('fixture'),id,property:z.enum(['width','depth','height','yaw'])}),
  z.strictObject({kind:z.literal('hidden-region'),id,property:z.literal('brightness')}),
  z.strictObject({kind:z.literal('proposal'),property:z.literal('fade')}),
]);
export const SurfaceActionSchema = z.discriminatedUnion('kind', [
  z.strictObject({kind:z.literal('previewMaterial'),target:SurfaceTargetSchema,material:SurfaceMaterialSchema}),
  z.strictObject({kind:z.literal('setParam'),bind:SurfaceBindSchema,value:z.number().finite()}),
  z.strictObject({kind:z.literal('toggleProposalChange'),changeIndex:z.number().int().min(0).max(199),checked:z.boolean()}),
  z.strictObject({kind:z.literal('applyProposal')}),
  z.strictObject({kind:z.literal('discardProposal')}),
  z.strictObject({kind:z.literal('openCamera')}),
  z.strictObject({kind:z.literal('dismiss')}),
  z.strictObject({kind:z.literal('sendPrompt'),prompt:z.string().trim().min(1).max(1200)}),
]);
export const SpatialSurfaceSchema = z.strictObject({
  id,title:label,
  anchor:z.discriminatedUnion('kind',[
    z.strictObject({kind:z.literal('element'),targetKind:z.enum(['wall','door','cutout','fixture','room']),id}),
    z.strictObject({kind:z.literal('point'),x:coordinate,y:coordinate,z:coordinate.min(0)}),
    z.strictObject({kind:z.literal('viewer')}),
  ]),
  blocks:z.array(z.discriminatedUnion('kind',[
    z.strictObject({kind:z.literal('stats'),items:z.array(z.strictObject({label,value})).min(1).max(3)}),
    z.strictObject({kind:z.literal('swatches'),label:label.optional(),target:SurfaceTargetSchema,items:z.array(SurfaceMaterialSchema).min(3).max(6)}),
    z.strictObject({kind:z.literal('choices'),prompt:value.optional(),items:z.array(z.strictObject({label,subtitle:value.optional(),action:SurfaceActionSchema})).min(2).max(5)}),
    z.strictObject({kind:z.literal('slider'),label,min:z.number().finite(),max:z.number().finite(),step:z.number().positive().finite(),unit:z.string().max(12),value:z.number().finite(),bind:SurfaceBindSchema}),
    z.strictObject({kind:z.literal('checklist'),items:z.array(z.strictObject({label,changeIndex:z.number().int().min(0).max(199),checked:z.boolean()})).min(1).max(20)}),
    z.strictObject({kind:z.literal('actions'),items:z.array(z.strictObject({label,variant:z.enum(['primary','secondary']),action:SurfaceActionSchema})).min(1).max(3)}),
  ])).min(1).max(4),
}).superRefine((surface,ctx)=>{
  for(const [i,b] of surface.blocks.entries())if(b.kind==='slider'&&(b.min>=b.max||b.value<b.min||b.value>b.max||b.step>b.max-b.min))ctx.addIssue({code:z.ZodIssueCode.custom,path:['blocks',i],message:'Invalid slider range'});
});
export type SpatialSurface=z.infer<typeof SpatialSurfaceSchema>;
export type SurfaceAction=z.infer<typeof SurfaceActionSchema>;
export type SurfaceTarget=z.infer<typeof SurfaceTargetSchema>;
export type SurfaceMaterial=z.infer<typeof SurfaceMaterialSchema>;
