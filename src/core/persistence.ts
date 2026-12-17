import { AI_CONFIG_KEY } from '../ai/config.js';
import { createEmptyPlan, parsePlan, PlanSchema, type Plan } from './plan.js';

const KEY = 'bp:plan:v2';
export const VARIANTS_KEY = 'bp:plan-variants:v1';

/** Minimal storage interface so tests can pass a fake. */
export interface KV {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

function defaultStorage(): KV | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadSavedPlan(storage: KV | null = defaultStorage()): { plan: Plan; restored: boolean; warning?: string } {
  if (!storage) return { plan: createEmptyPlan(), restored: false };
  let raw: string | null;
  try {
    raw = storage.getItem(KEY);
  } catch {
    return { plan: createEmptyPlan(), restored: false, warning: 'Browser storage could not be read. Your saved plan could not be opened.' };
  }
  if (raw === null) return { plan: createEmptyPlan(), restored: false };
  try {
    return { plan: planFromJson(raw), restored: true };
  } catch {
    return { plan: createEmptyPlan(), restored: false, warning: 'The saved plan could not be read, so a new plan is open. It replaces the old one on the next change.' };
  }
}

export function savePlan(plan: Plan, storage: KV | null = defaultStorage()): boolean {
  if (!storage) return false;
  try {
    storage.setItem(KEY, JSON.stringify(PlanSchema.parse(plan)));
    return true;
  } catch (e) {
    console.warn('[planner] could not save plan', e);
    return false;
  }
}

/** Where a backup came from: the plan replaced by an import, a Start over, or a restore. */
export const BACKUP_SOURCES = ['import', 'start-over', 'restore'] as const;
export type BackupSource = (typeof BACKUP_SOURCES)[number];

/**
 * Keep a copy of a plan that is about to be replaced (import, start over,
 * restore) under its own key, so it can be recovered after a reload, when
 * Undo is gone. Returns false when the browser refused to store it.
 */
export function saveBackup(plan: Plan, why: BackupSource, storage: KV | null = defaultStorage(), now = new Date()): boolean {
  try {
    storage?.setItem(`${KEY}:before-${why}`, JSON.stringify({
      savedAt: now.toISOString(), plan,
      variants: storage.getItem(VARIANTS_KEY) ?? 'null',
    }));
    return !!storage;
  } catch {
    return false;
  }
}

/** A stored backup, read and checked like an imported file. `error` when it cannot be used. */
export type Backup = { variants?: string; source: BackupSource; savedAt: string | null; plan: Plan | null; error: string | null };

/** The backups in storage, newest first. */
export function readBackups(storage: KV | null = defaultStorage()): Backup[] {
  const out: Backup[] = [];
  for (const source of BACKUP_SOURCES) {
    let raw: string | null = null;
    try {
      raw = storage?.getItem(`${KEY}:before-${source}`) ?? null;
    } catch {
      raw = null;
    }
    if (!raw) continue;
    let savedAt: string | null = null;
    try {
      const data = JSON.parse(raw) as { savedAt?: string; variants?: string; plan?: unknown };
      savedAt = typeof data?.savedAt === 'string' ? data.savedAt : null;
      out.push({ source, savedAt, variants: data.variants, plan: planFromJson(JSON.stringify(data.plan)), error: null });
    } catch (e) {
      out.push({ source, savedAt, plan: null, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return out.sort((a, b) => (b.savedAt ?? '').localeCompare(a.savedAt ?? ''));
}

export function planToJson(plan: Plan): string {
  return JSON.stringify(plan, null, 2);
}

export function planFromJson(text: string): Plan {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('That file is not JSON.');
  }
  return parsePlan(data);
}
