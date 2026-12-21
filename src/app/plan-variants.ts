import { z } from 'zod';
import { parsePlan, type Plan } from '../core/plan.js';

export const VARIANT_LIMIT = 20;

const layout = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1),
  plan: z.unknown(),
});

/** File imports must reject a broken sibling instead of silently dropping it. */
export function parseLayoutSet(input: unknown): Variants {
  const { active, list } = z.object({
    active: z.string().min(1),
    list: z.array(layout).min(1).max(VARIANT_LIMIT),
  }).parse(input);
  if (new Set(list.map(item => item.id)).size !== list.length ||
      !list.some(item => item.id === active && item.plan === null)) {
    throw Error('Invalid layout IDs or active layout.');
  }
  return { active, list: list.map(item => ({
    id: item.id, name: variantName(item.name), plan: item.id === active ? null : parsePlan(item.plan),
  })) };
}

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

/** One read-only browse session. The active plan stays in its store, with its undo stack. */
export class LayoutComparison {
  private readonly saved: Variant[];
  private index = 0;
  private original = false;
  readonly currentName: string;

  constructor(state: Variants) {
    this.saved = state.list.filter(v => v.id !== state.active && v.plan);
    if (!this.saved.length) throw Error('Save a variant first to compare layouts.');
    this.currentName = state.list.find(v => v.id === state.active)?.name ?? 'Current';
  }

  get count(): number { return this.saved.length; }
  get number(): number { return this.index + 1; }
  get choice(): Variant | null { return this.original ? null : this.saved[this.index]; }
  compare(): void { this.original = !this.original; }
  step(direction: -1 | 1): void {
    this.index = (this.index + direction + this.count) % this.count;
    this.original = false;
  }
}
