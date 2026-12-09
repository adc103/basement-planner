import { parsePlan, type Plan } from '../core/plan.js';

export const VARIANT_LIMIT = 20;

export type Variant = { id: string; name: string; plan: Plan | null };
export type Variants = { active: string; list: Variant[] };

export function readLayoutVariants(raw: string | null): Variants {
  const initial = { active: 'original', list: [{ id: 'original', name: 'Original', plan: null }] };
  try {
    const saved = JSON.parse(raw ?? 'null') as Variants | null;
    if (!saved || !Array.isArray(saved.list) || saved.list.length > VARIANT_LIMIT) return initial;
    const list = saved.list
      .filter((entry) => typeof entry?.id === 'string' && typeof entry.name === 'string')
      // The active plan lives in bp:plan:v2. Older variant records may carry a stale copy.
      .map((entry) => ({ id: entry.id, name: variantName(entry.name), plan: entry.id === saved.active ? null : parsePlan(entry.plan) }));
    if (new Set(list.map((item) => item.id)).size !== list.length) return initial;
    return list.some((item) => item.id === saved.active) ? { active: saved.active, list } : initial;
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
