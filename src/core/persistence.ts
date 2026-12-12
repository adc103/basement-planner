import { AI_CONFIG_KEY } from '../ai/config.js';
import { createEmptyPlan, parsePlan, PlanSchema, type Plan } from './plan.js';

const KEY = 'bp:plan:v2';
export const VARIANTS_KEY = 'bp:plan-variants:v1';
const PREVIOUS_PLAN_KEY = 'bp:plan:v1';

/**
 * The app's own storage keys (localStorage). Anything else under `bp:` was left
 * by an older version of the app and is removed at startup (dropOldStorage).
 */
const CURRENT_KEYS = [AI_CONFIG_KEY, KEY, PREVIOUS_PLAN_KEY, 'bp:capture:v1', 'bp:plan-anchor:', 'bp:plan-roomfit:', 'bp:dev', 'bp:ai-workspace', 'bp:plan-variants:', 'bp:show', 'bp:sound-effects', 'bp:haptics', 'bp:depth-occlusion', 'bp:sharp-text-layers', 'bp:scene-brightness'];

/** Remove what older versions of the app left in localStorage. */
export function dropOldStorage(storage: (KV & { length: number; key(i: number): string | null; removeItem(key: string): void }) | null = defaultStorage() as never): string[] {
  const dropped: string[] = [];
  try {
    if (!storage) return dropped;
    for (let i = storage.length - 1; i >= 0; i--) {
      const k = storage.key(i);
      if (k?.startsWith('bp:') && !CURRENT_KEYS.some((c) => k.startsWith(c))) dropped.push(k);
    }
    for (const k of dropped) storage.removeItem(k);
  } catch {
    // Storage blocked: nothing to tidy.
  }
  return dropped;
}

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

/** Keep the exact bytes, including data from newer app versions. Never replace a different backup. */
function backupUnreadable(storage: KV, key: string, raw: string): string {
  const prefix = key + ':unreadable';
  for (let i = 0; ; i++) {
    const backup = i ? prefix + ':' + i : prefix;
    const existing = storage.getItem(backup);
    if (existing === raw) return backup;
    if (existing === null) {
      storage.setItem(backup, raw);
      return backup;
    }
  }
}

export function loadSavedPlan(storage: KV | null = defaultStorage()): { plan: Plan; restored: boolean; warning?: string } {
  if (!storage) return { plan: createEmptyPlan(), restored: false };
  let key = KEY;
  let raw: string | null;
  try {
    raw = storage.getItem(key);
    if (raw === null) {
      key = PREVIOUS_PLAN_KEY;
      raw = storage.getItem(key);
    }
  } catch {
    return { plan: createEmptyPlan(), restored: false, warning: 'Browser storage could not be read. Your saved plan could not be opened.' };
  }
  if (raw === null) return { plan: createEmptyPlan(), restored: false };
  try {
    return { plan: planFromJson(raw), restored: true };
  } catch {
    let warning: string;
    try {
      const backup = backupUnreadable(storage, key, raw);
      warning = `The saved plan is unreadable. A raw backup was kept in browser storage (${backup}). A temporary empty plan is open.`;
    } catch {
      warning = 'The saved plan is unreadable and could not be backed up. It will be kept in place until a backup can be saved.';
    }
    return { plan: createEmptyPlan(), restored: false, warning };
  }
}

export function savePlan(plan: Plan, storage: KV | null = defaultStorage()): boolean {
  if (!storage) return false;
  try {
    const serialized = JSON.stringify(PlanSchema.parse(plan));
    const current = storage.getItem(KEY);
    if (current !== null) {
      try { planFromJson(current); }
      catch { backupUnreadable(storage, KEY, current); }
    }
    storage.setItem(KEY, serialized);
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
    storage?.setItem(`${KEY}:before-${why}`, JSON.stringify({ savedAt: now.toISOString(), plan }));
    return !!storage;
  } catch {
    return false;
  }
}

/** A stored backup, read and checked like an imported file. `error` when it cannot be used. */
export type Backup = { source: BackupSource; savedAt: string | null; plan: Plan | null; error: string | null };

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
      const data = JSON.parse(raw) as { savedAt?: string; plan?: unknown };
      savedAt = typeof data?.savedAt === 'string' ? data.savedAt : null;
      out.push({ source, savedAt, plan: planFromJson(JSON.stringify(data.plan)), error: null });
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
