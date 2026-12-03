import type { Plan } from '../core/plan.js';
import { loadSavedPlan, planFromJson, planToJson, savePlan, type KV } from '../core/persistence.js';
import { PlanStore } from '../core/store.js';

export interface PlanSession {
  readonly store: PlanStore;
  /** True when the plan came from a previous visit. */
  readonly restored: boolean;
  /** Write any pending change right away (page hide, before export). */
  flush(): void;
  /** Pretty JSON of the current plan, for a backup file. */
  exportJson(): string;
  /** Replace the plan with one read from a file. Throws a readable error on bad input. */
  importJson(text: string): Plan;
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

  const write = () => {
    pending = null;
    if (storage === undefined) savePlan(store.plan);
    else savePlan(store.plan, storage);
  };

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
      store.load(plan);
      flush();
      return plan;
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
