import type { ProposalReview } from './proposal.js';
import type { SpatialMark } from './marks.js';
import type { AISelection } from './aiContext.js';
import { fixtureTop } from './fixtures.js';
import { wallLength } from './ops.js';
import type { Plan } from './plan.js';
import { formatLength } from './units.js';

type Subject = { kind: 'wall' | 'door' | 'fixture'; id: string };
type Dimension = 'length' | 'height' | 'thickness' | 'width' | 'depth';

export function validSubject(plan: Plan, item?: AISelection | null): Subject | null {
  if (!item) return null;
  const {kind,id} = item;
  if (kind === 'wall' && plan.walls.some(w => w.id === id && !w.demolish)) return {kind,id};
  if (kind === 'door') {
    const opening = plan.openings.find(o => o.id === id);
    if (opening && plan.walls.some(w => w.id === opening.wallId && !w.demolish)) return {kind,id};
  }
  if (kind === 'fixture' && plan.fixtures.some(f => f.id === id && f.shape !== 'point' &&
      (f.shape !== 'rect' || plan.walls.some(w=>w.id===f.attachment.wallId && !w.demolish))) &&
      !plan.hiddenRegions.some(r => r.fixtureId === id)) return {kind,id};
  return null;
}

function clean(text: string) {
  return text.toLowerCase().trim().replace(/[?!.]+$/, '').replace(/\s+/g, ' ')
    .replace(/^(?:(?:can|could|would) you (?:please )?tell me |please )/, '');
}

// Only carry a single unambiguous subject into an explicit follow-up.
// A new selection, point, drawing or attachment always takes precedence.
export function followUpSubject(plan: Plan, prompt: string, last: AISelection | null) {
  const text = clean(prompt);
  if (previewCommand(text)?.kind!=='nudge' && !/\b(?:it|its|that one|the same one)\b/.test(text) &&
      !/^(?:and |what about |how about )?(?:the )?(?:height|width|depth|length|thickness)$/.test(text)) return null;
  return validSubject(plan,last);
}

const dimensions: Record<string,Dimension> = {
  long:'length', tall:'height', high:'height', thick:'thickness', wide:'width', deep:'depth',
};

// Exact questions only. A request with an edit, comparison or condition
// belongs to the normal reasoning and proposal validation path.
export function measureSubject(plan: Plan, item: AISelection | null, prompt: string) {
  const target = validSubject(plan,item);
  if (!target) return;
  const text = clean(prompt);
  const question = /^how (long|tall|high|thick|wide|deep) is (?:it|this|that|that one|(?:this|that|the|the selected) (wall|door|window|opening|fixture|object))$/.exec(text);
  const noun = /^(?:(?:what is|what's|whats|and|what about|how about) )?(?:its |the )?(height|width|depth|length|thickness)(?: of (?:this|that|the) (wall|door|window|opening|fixture|object))?$/.exec(text);
  if (!question && !noun) return;
  const dimension = question ? dimensions[question[1]] : noun![1] as Dimension;
  const requested = question?.[2] ?? noun?.[2];
  let name: string, value: number;
  if (target.kind === 'wall') {
    const wall = plan.walls.find(w => w.id === target.id)!;
    if (requested && requested !== 'wall') return;
    if (dimension === 'length') value = wallLength(plan,wall);
    else if (dimension === 'height' || dimension === 'thickness') value = wall[dimension];
    else return;
    name = wall.kind === 'existing' ? 'existing wall' : 'planned wall';
  } else if (target.kind === 'door') {
    const opening = plan.openings.find(o => o.id === target.id)!;
    if (requested && requested !== opening.type && requested !== 'opening') return;
    if (dimension !== 'height' && dimension !== 'width') return;
    value = opening[dimension];
    name = opening.type === 'opening' ? 'opening' : opening.type + ' opening';
  } else {
    const f = plan.fixtures.find(f => f.id === target.id)!;
    if (requested && requested !== 'fixture' && requested !== 'object') return;
    if (dimension === 'height') value = fixtureTop(plan,f) - f.z;
    else if (dimension === 'width' || dimension === 'depth') value = f[dimension];
    else return;
    name = 'selected object';
  }
  if (!Number.isFinite(value) || value <= 0) return;
  const size = formatLength(value,8);
  const unit = { height:'tall', length:'long along its centerline', thickness:'thick', width:'wide', depth:'deep' };
  return { reply: 'In the plan, the ' + name + ' is ' + size + ' ' + unit[dimension] + '.',
    focus: [{...target, label: size, guide: dimension}] };
}

// An AI turn may create one object without returning a focus callout.
// Use the actual preview diff, including IDs allocated by the plan engine.
export function singlePreviewSubject(plan: Plan, review: ProposalReview) {
  if (review.previewPlan !== plan || review.changedRooms.size || review.changedCutouts.size ||
      review.changedHiddenRegions.size || review.changedDefaultFloor ||
      review.changedFixtures.size + review.changedWalls.size + review.changedOpenings.size !== 1) return null;
  for (const id of review.changedFixtures) return validSubject(plan,{kind:'fixture',id});
  for (const id of review.changedWalls) return validSubject(plan,{kind:'wall',id});
  for (const id of review.changedOpenings) return validSubject(plan,{kind:'door',id});
  return null;
}

// Distinguish the thing being discussed from a newly pointed destination.
// Never infer a move from a generic pronoun or an old saved mark.
export function pointedFollowUp(plan: Plan, prompt: string, last: AISelection | null,
  pointed: AISelection | null, mark: SpatialMark) {
  if (mark.kind !== 'point') return null;
  const subject = followUpSubject(plan,prompt,last);
  if (!subject) return null;
  const text = clean(prompt).replace(/^(?:(?:can|could|would|will) you )?(?:please )?/, '');
  if (subject.kind === 'fixture' &&
      /^(?:move|put|place|slide|shift) (?:it|that one|the same one) (?:over |right )?(?:here|there|at this spot|to this spot)$/.test(text) &&
      plan.fixtures.some(f => f.id === subject.id && f.kind === 'new' && f.shape === 'box' &&
        f.attachment.kind === 'floor' && !f.locked) && mark.surface === 'floor' && Math.abs(mark.z) < 3 && !pointed) {
    return { subject, destination: mark.id };
  }
  // A floor hit is incidental for a dimension follow-up. A different
  // targeted item always wins and an area drawing is never implicit.
  if (!pointed && mark.surface === 'floor' && measureSubject(plan, subject, prompt))
    return { subject, destination: undefined };
  return null;
}

// Exact, single-step commands only. Compound requests and measurements
// with unsupported units stay on the normal AI path.
export function previewNudge(prompt: string) {
  const text = clean(prompt).replace(/^(?:can|could|would) you (?:please )?/, '');
  const match = /^(?:(?:move|shift|slide|nudge) (?:it|that|that one|this|this one) |(?:move|shift|slide|nudge) |(?=another |a (?:little|bit) ))(?:(?:a little(?: bit)?|a bit|slightly) |(?:another )?(\d+(?:\.\d+)?)\s*(inches|inch|in|"|feet|foot|ft|') )?(?:(?:farther|further|more) )?(?:to (?:the |my )?)?(left|right|forward|back|backward|backwards)$/.exec(text);
  if (!match) return;
  const distance = match[1] ? Number(match[1]) * (/^(feet|foot|ft|')$/.test(match[2]) ? 12 : 1) : 6;
  if (distance < .125 || distance > 120) return;
  const direction = match[3].startsWith('back') ? 'back' : match[3];
  return {kind:'nudge' as const, direction, distance};
}

export function previewCommand(prompt: string) {
  const text = clean(prompt).replace(/^actually,?\s+/, '');
  if (/^(?:try|use|show|switch to|go back to) (?:me )?the (?:other|previous|last) (?:color|colour|swatch)$/.test(text))
    return {kind:'color' as const};
  if (/^(?:keep|restore|bring back|go back to) (?:the |my )?original door$/.test(text))
    return {kind:'door' as const};
  return previewNudge(text);
}
