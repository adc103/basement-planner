import { createEmptyPlan, parsePlan, type Plan } from './plan.js';

// The lean rebuild shares an origin with the original app, so it keeps its own key.
const KEY = 'bp:plan:v2';

/** Minimal storage interface so tests can pass a fake. */
export interface KV {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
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
    const raw = storage?.getItem(KEY);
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

/**
 * Keep a copy of a plan that is about to be replaced (import, start over)
 * under its own key, so it can be recovered even after Undo is gone.
 */
export function saveBackup(plan: Plan, why: string, storage: KV | null = defaultStorage()): boolean {
  try {
    storage?.setItem(`${KEY}:before-${why}`, JSON.stringify(plan));
    return !!storage;
  } catch {
    return false;
  }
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
