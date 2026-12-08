import { AI_CONFIG_KEY } from '../ai/config.js';
import { createEmptyPlan, parsePlan, type Plan } from './plan.js';

const KEY = 'bp:plan:v2';
export const VARIANTS_KEY = 'bp:plan-variants:v1';
const PREVIOUS_PLAN_KEY = 'bp:plan:v1';

/**
 * The app's own storage keys (localStorage). Anything else under `bp:` was left
 * by an older version of the app and is removed at startup (dropOldStorage).
 */
const CURRENT_KEYS = [AI_CONFIG_KEY, KEY, PREVIOUS_PLAN_KEY, 'bp:capture:v1', 'bp:plan-anchor:', 'bp:plan-roomfit:', 'bp:dev', 'bp:ai-workspace', 'bp:plan-variants:', 'bp:show'];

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

export function loadSavedPlan(storage: KV | null = defaultStorage()): { plan: Plan; restored: boolean } {
  try {
    const raw = storage?.getItem(KEY) ?? storage?.getItem(PREVIOUS_PLAN_KEY);
    if (raw) return { plan: parsePlan(JSON.parse(raw)), restored: true };
  } catch (e) {
    console.warn('[planner] saved plan unreadable, starting fresh', e);
  }
  return { plan: createEmptyPlan(), restored: false };
}

export function savePlan(plan: Plan, storage: KV | null = defaultStorage()): boolean {
  try {
    storage?.setItem(KEY, JSON.stringify(plan));
    return !!storage;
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
