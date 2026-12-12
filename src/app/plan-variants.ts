import { parsePlan, type Plan } from '../core/plan.js';

export const VARIANT_LIMIT = 20;

export type Variant = { id: string; name: string; plan: Plan | null };
export type Variants = { active: string; list: Variant[] };

export function readLayoutVariants(raw: string | null): Variants {
  const initial = { active: 'original', list: [{ id: 'original', name: 'Original', plan: null }] };
  try {
    const saved = JSON.parse(raw ?? 'null') as Variants | null;
    if (!saved || !Array.isArray(saved.list)) return initial;
    const list: Variant[] = [];
    const ids = new Set<string>();
    for (const entry of saved.list) {
      if (typeof entry?.id !== 'string' || !entry.id || typeof entry.name !== 'string' || ids.has(entry.id)) continue;
      try {
        // The active layout always lives in the main plan slot.
        const plan = entry.id === saved.active ? null : parsePlan(entry.plan);
        list.push({ id: entry.id, name: variantName(entry.name), plan });
        ids.add(entry.id);
      } catch {
        // A bad layout must not hide intact siblings.
      }
    }
    if (ids.has(saved.active)) return { active: saved.active, list };
    const active = typeof saved.active === 'string' && saved.active ? saved.active : 'original';
    // Without trusted metadata, keep the main plan slot active and retain readable variants.
    const index = list.findIndex(entry => entry.id === active);
    if (index >= 0) list[index] = { ...list[index]!, plan: null };
    else list.unshift({ id: active, name: active === 'original' ? 'Original' : 'Current layout', plan: null });
    return { active, list };
  } catch {
    return initial;
  }
}

/** Snapshot the latest saved plan only when parking the active layout. */
export function parkActiveVariant(state: Variants, plan: Plan): Variant[] {
  return state.list.map((item) => item.id === state.active ? { ...item, plan } : item);
}

const nameSegments = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export function variantName(name: string, limit = 40): string {
  return Array.from(nameSegments.segment(name.trim()), ({ segment }) => segment).slice(0, limit).join('').trimEnd();
}

export function nextVariantName(state: Variants, name: string): string {
  const base = variantName(name) || 'AI layout';
  const names = new Set(state.list.map((variant) => variant.name.toLowerCase()));
  let next = base;
  for (let i = 2; names.has(next.toLowerCase()); i++) {
    const suffix = ` (${i})`;
    next = variantName(base, 40 - suffix.length) + suffix;
  }
  return next;
}
