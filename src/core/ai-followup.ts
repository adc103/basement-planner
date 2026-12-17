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
  if (kind === 'fixture' && plan.fixtures.some(f => f.id === id && f.shape !== 'point') &&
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
  if (!/\b(?:it|its|that one|the same one)\b/.test(text) &&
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
    focus: [{...target, label: size}] };
}
