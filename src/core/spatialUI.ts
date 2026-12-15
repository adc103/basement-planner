import { z } from 'zod';
import { FINISHES, type Plan } from './plan.js';
import { MaterialIdSchema, CustomMaterialSchema } from './materials.js';
import { elementAnchor } from './aiSpatial.js';
import type { Proposal, ProposalTarget } from './proposal.js';

const id = z.string().trim().min(1).max(120);
const label = z.string().trim().min(1).max(48);
const value = z.string().trim().min(1).max(100);
const coordinate = z.number().finite().min(-24000).max(24000);
export const SurfaceTargetSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('default-floor') }),
  z.strictObject({ kind: z.literal('wall'), id }),
  z.strictObject({ kind: z.literal('room-floor'), id }),
  z.strictObject({ kind: z.literal('room-ceiling'), id }),
  z.strictObject({ kind: z.literal('fixture'), id }),
]);
export const SurfaceMaterialSchema = z.strictObject({
  label,
  hex: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  materialId: MaterialIdSchema.optional(),
  finish: z.enum(FINISHES).optional(),
});
export const SurfaceBindSchema = z.union([
  z.strictObject({ kind: z.literal('fixture'), id, property: z.enum(['width', 'depth', 'height', 'yaw']) }),
  z.strictObject({ kind: z.literal('hidden-region'), id, property: z.literal('brightness') }),
  z.strictObject({ kind: z.literal('proposal'), property: z.literal('fade') }),
]);
export const SurfaceActionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('previewMaterial'), target: SurfaceTargetSchema, material: SurfaceMaterialSchema }),
  z.strictObject({ kind: z.literal('setParam'), bind: SurfaceBindSchema, value: z.number().finite() }),
  z.strictObject({
    kind: z.literal('toggleProposalChange'),
    changeIndex: z.number().int().min(0).max(49),
    checked: z.boolean(),
  }),
  z.strictObject({ kind: z.literal('applyProposal') }),
  z.strictObject({ kind: z.literal('discardProposal') }),
  z.strictObject({ kind: z.literal('openCamera') }),
  /** Open the chat panel (the full reply and history). */
  z.strictObject({ kind: z.literal('openChat') }),
  z.strictObject({ kind: z.literal('dismiss') }),
  z.strictObject({ kind: z.literal('sendPrompt'), prompt: z.string().trim().min(1).max(1200) }),
]);
export const SpatialSurfaceSchema = z
  .strictObject({
    id,
    title: label,
    anchor: z.discriminatedUnion('kind', [
      z.strictObject({
        kind: z.literal('element'),
        targetKind: z.enum(['wall', 'door', 'cutout', 'fixture', 'room']),
        id,
      }),
      z.strictObject({ kind: z.literal('point'), x: coordinate, y: coordinate, z: coordinate.min(0) }),
      z.strictObject({ kind: z.literal('viewer') }),
    ]),
    blocks: z
      .array(
        z.discriminatedUnion('kind', [
          z.strictObject({ kind: z.literal('stats'), items: z.array(z.strictObject({ label, value })).min(1).max(3) }),
          z.strictObject({
            kind: z.literal('swatches'),
            label: label.optional(),
            target: SurfaceTargetSchema,
            items: z.array(SurfaceMaterialSchema).min(3).max(6),
          }),
          z.strictObject({
            kind: z.literal('choices'),
            prompt: value.optional(),
            items: z
              .array(z.strictObject({ label, subtitle: value.optional(), action: SurfaceActionSchema }))
              .min(2)
              .max(5),
          }),
          z.strictObject({
            kind: z.literal('slider'),
            label,
            min: z.number().finite(),
            max: z.number().finite(),
            step: z.number().positive().finite(),
            unit: z.string().max(12),
            value: z.number().finite(),
            bind: SurfaceBindSchema,
          }),
          z.strictObject({
            kind: z.literal('checklist'),
            items: z
              .array(z.strictObject({ label, changeIndex: z.number().int().min(0).max(49), checked: z.boolean() }))
              .min(1)
              .max(20),
          }),
          z.strictObject({
            kind: z.literal('actions'),
            items: z
              .array(z.strictObject({ label, variant: z.enum(['primary', 'secondary']), action: SurfaceActionSchema }))
              .min(1)
              .max(3),
          }),
        ]),
      )
      .min(1)
      .max(4),
  })
  .superRefine((surface, ctx) => {
    for (const [i, b] of surface.blocks.entries())
      if (b.kind === 'slider' && (b.min >= b.max || b.value < b.min || b.value > b.max || b.step > b.max - b.min))
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['blocks', i], message: 'Invalid slider range' });
  });
export type SpatialSurface = z.infer<typeof SpatialSurfaceSchema>;
export type SurfaceAction = z.infer<typeof SurfaceActionSchema>;
export type SurfaceTarget = z.infer<typeof SurfaceTargetSchema>;
export type SurfaceMaterial = z.infer<typeof SurfaceMaterialSchema>;
export type SurfaceBind = z.infer<typeof SurfaceBindSchema>;

// Validate against the effective plan without replacing the original ref IDs
// in the AI response: proposals generate fresh IDs each time they are replayed.
export function resolveSpatialSurface(
  surface: SpatialSurface,
  plan: Plan,
  resolve: (kind: ProposalTarget, id: string) => string = (kind, id) => id,
  changeCount = 0,
  allowMissingReviewTargets = false,
): SpatialSurface {
  const next = structuredClone(surface);
  const anchor = next.anchor;
  if (anchor.kind === 'element') {
    anchor.id = resolve(anchor.targetKind, anchor.id);
    if (!elementAnchor(plan, anchor.targetKind, anchor.id)) {
      if (allowMissingReviewTargets) next.anchor = { kind: 'viewer' };
      else throw Error('Spatial surface anchor no longer exists.');
    }
  }
  const target = (t: SurfaceTarget) => {
    if (t.kind === 'default-floor') return;
    const kind = t.kind === 'room-floor' || t.kind === 'room-ceiling' ? 'room' : t.kind;
    t.id = resolve(kind, t.id);
    const item =
      kind === 'wall'
        ? plan.walls.find((w) => w.id === t.id && !w.demolish)
        : kind === 'fixture'
          ? plan.fixtures.find((f) => f.id === t.id)
          : plan.rooms.find((r) => r.id === t.id);
    if (!item && allowMissingReviewTargets) return;
    if (!item || item.locked) throw Error('Choose an existing unlocked material target.');
  };
  const material = (t: SurfaceTarget, m: SurfaceMaterial) => {
    if (m.materialId && !Object.hasOwn(plan.materials, m.materialId) && !allowMissingReviewTargets)
      throw Error('Choose a defined material.');
    if (m.finish && t.kind !== 'room-floor' && t.kind !== 'default-floor')
      throw Error('Built-in finishes are for floors only.');
    if (m.materialId && m.finish) throw Error('Choose either a material or a built-in finish.');
  };
  const checkIndex = (index: number) => {
    if (!Number.isInteger(index) || index < 0 || index >= changeCount)
      throw Error('Choose a change in the active proposal.');
  };
  const bind = (b: SurfaceBind) => {
    if (b.kind === 'proposal') {
      if (!changeCount) throw Error('A comparison needs an active proposal.');
      return;
    }
    if (b.kind === 'fixture') {
      b.id = resolve('fixture', b.id);
      const f = plan.fixtures.find((f) => f.id === b.id);
      if (!f && allowMissingReviewTargets) return;
      if (!f || f.locked || f.shape === 'point' || (b.property === 'yaw' && f.shape !== 'box'))
        throw Error('Choose an unlocked fixture with that property.');
    } else {
      const region = plan.hiddenRegions.find((r) => r.id === b.id);
      if (!region && allowMissingReviewTargets) return;
      if (!region || region.locked) throw Error('Choose an unlocked hidden region.');
    }
  };
  const action = (a: SurfaceAction) => {
    if (a.kind === 'previewMaterial') {
      target(a.target);
      material(a.target, a.material);
    }
    if (a.kind === 'setParam') {
      bind(a.bind);
      validateParam(a.bind, a.value);
    }
    if (a.kind === 'toggleProposalChange') checkIndex(a.changeIndex);
  };
  for (const b of next.blocks) {
    if (b.kind === 'swatches') {
      target(b.target);
      for (const m of b.items) material(b.target, m);
    }
    if (b.kind === 'choices' || b.kind === 'actions') for (const item of b.items) action(item.action);
    if (b.kind === 'slider') {
      bind(b.bind);
      validateParam(b.bind, b.min);
      validateParam(b.bind, b.max);
      validateParam(b.bind, b.value);
    }
    if (b.kind === 'checklist') {
      const seen = new Set<number>();
      for (const item of b.items) {
        checkIndex(item.changeIndex);
        if (seen.has(item.changeIndex)) throw Error('Duplicate checklist change.');
        seen.add(item.changeIndex);
      }
    }
  }
  return next;
}

/** Use normal proposal operations, never raw model-supplied code or geometry. */
export function materialProposal(plan: Plan, target: SurfaceTarget, material: SurfaceMaterial): Proposal {
  const summary = 'Preview ' + material.label;
  if (material.finish) {
    if (target.kind === 'default-floor')
      return {
        summary,
        changes: [{ kind: 'patchSettings', patch: { defaultFloorFinish: material.finish, applyToRooms: false } }],
      };
    if (target.kind === 'room-floor')
      return { summary, changes: [{ kind: 'patchRoom', id: target.id, patch: { finish: material.finish } }] };
    throw Error('Choose a floor for this finish.');
  }
  const changes: Proposal['changes'] = [];
  let materialId = material.materialId;
  if (!materialId) {
    const hex = material.hex.toLowerCase();
    const prefix = 'swatch-' + hex.slice(1);
    materialId = prefix;
    // Never change a shared or locked material definition.
    let i = 1;
    while (
      Object.hasOwn(plan.materials, materialId) &&
      (plan.materials[materialId].baseColor !== hex || plan.materials[materialId].pattern !== 'solid')
    )
      materialId = prefix + '-' + i++;
    if (!Object.hasOwn(plan.materials, materialId))
      changes.push({
        kind: 'defineMaterial',
        id: materialId,
        material: CustomMaterialSchema.parse({
          name: material.label,
          pattern: 'solid',
          baseColor: hex,
          bumpStrength: 0,
        }),
      });
  }
  changes.push({
    kind: 'setSurfaceMaterial',
    target: target.kind,
    id: target.kind === 'default-floor' ? undefined : target.id,
    materialId,
  });
  return { summary, changes };
}

// Bounds are application-owned even when the provider supplies a slider range.
export function validateParam(bind: SurfaceBind, value: number): void {
  const min =
    bind.kind === 'proposal' ? 0 : bind.kind === 'hidden-region' ? 0.2 : bind.property === 'yaw' ? -Math.PI * 2 : 0.5;
  const max =
    bind.kind === 'proposal' ? 1 : bind.kind === 'hidden-region' ? 1.8 : bind.property === 'yaw' ? Math.PI * 2 : 24000;
  if (!Number.isFinite(value) || value < min || value > max)
    throw Error('The slider value is outside its allowed range.');
}
export function readSurfaceParam(plan: Plan, bind: SurfaceBind, fade: number): number | undefined {
  if (bind.kind === 'proposal') return fade;
  if (bind.kind === 'hidden-region') return plan.hiddenRegions.find((r) => r.id === bind.id && !r.locked)?.brightness;
  const f = plan.fixtures.find((f) => f.id === bind.id && !f.locked);
  if (!f || f.shape === 'point') return undefined;
  return bind.property === 'yaw' ? (f.shape === 'box' ? f.yaw : undefined) : f[bind.property];
}
