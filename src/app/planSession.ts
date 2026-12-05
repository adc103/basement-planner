import type { Plan } from '../core/plan.js';
import { createEmptyPlan } from '../core/plan.js';
import { loadSavedPlan, planFromJson, planToJson, savePlan, saveBackup, type KV } from '../core/persistence.js';
import { PlanStore } from '../core/store.js';

export interface PlanSession {
  readonly store: PlanStore;
  /** True when the plan came from a previous visit. */
  readonly restored: boolean;
  /** Write any pending change right away (page hide, before export). */
  flush(): void;
  /** Pretty JSON of the current plan, for a backup file. */
  exportJson(): string;
  /**
   * Replace the plan with one read from a file, as an undoable step; the
   * previous plan is also kept in storage. Throws a readable error on bad
   * input. `saved` is false when the browser refused to store it.
   */
  importJson(text: string): { plan: Plan; saved: boolean };
  /** Empty the plan (undoable, previous plan kept in storage). */
  startOver(): { saved: boolean };
  /** True while the last autosave failed (storage full or blocked). */
  readonly saveFailed: boolean;
  /** Called when saving starts failing or works again. */
  onSaveChange(fn: (failed: boolean) => void): () => void;
  dispose(): void;
}

export interface PlanSessionOptions {
  storage?: KV | null;
  /** Delay before an edit is written, so a drag doesn't save every frame. */
  debounceMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/**
 * Owns the plan for the whole app: loads the last saved plan, autosaves after
 * every change, and handles backup export/import. No DOM or three.js here.
 */
export function createPlanSession(options: PlanSessionOptions = {}): PlanSession {
  const storage = options.storage;
  const debounceMs = options.debounceMs ?? 300;
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));

  const loaded = storage === undefined ? loadSavedPlan() : loadSavedPlan(storage);
  const store = new PlanStore(loaded.plan);
  let pending: unknown = null;

  let saveFailed = false;
  const saveListeners = new Set<(failed: boolean) => void>();
  const write = () => {
    pending = null;
    const ok = storage === undefined ? savePlan(store.plan) : savePlan(store.plan, storage);
    if (ok === saveFailed) {
      saveFailed = !ok;
      for (const fn of saveListeners) fn(saveFailed);
    }
  };
  /** Keep the plan about to be replaced, in case the replacement was a mistake. */
  const backup = (why: string) => (storage === undefined ? saveBackup(store.plan, why) : saveBackup(store.plan, why, storage));

  const flush = () => {
    if (pending === null) return;
    clearTimer(pending);
    write();
  };

  const unsubscribe = store.subscribe(() => {
    if (pending !== null) clearTimer(pending);
    pending = setTimer(write, debounceMs);
  });

  return {
    store,
    restored: loaded.restored,
    flush,
    exportJson() {
      flush();
      return planToJson(store.plan);
    },
    importJson(text) {
      const plan = planFromJson(text);
      backup('import');
      store.replace('Import plan', plan);
      flush();
      return { plan, saved: !saveFailed };
    },
    startOver() {
      backup('start-over');
      store.replace('Start over', createEmptyPlan());
      flush();
      return { saved: !saveFailed };
    },
    get saveFailed() {
      return saveFailed;
    },
    onSaveChange(fn) {
      saveListeners.add(fn);
      return () => saveListeners.delete(fn);
    },
    dispose() {
      flush();
      unsubscribe();
    },
  };
}

/** Ask the browser not to evict our storage. Safe to call when unsupported. */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}
