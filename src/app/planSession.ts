import type { Plan } from '../core/plan.js';
import { createEmptyPlan, parsePlan } from '../core/plan.js';
import { loadSavedPlan, planFromJson, planToJson, readBackups, savePlan, saveBackup, VARIANTS_KEY, type Backup, type BackupSource, type KV } from '../core/persistence.js';
import { ProposalReview } from '../core/proposal.js';
import { LayoutComparison, parseLayoutSet, nextVariantName, parkActiveVariant, readLayoutVariants, VARIANT_LIMIT, type Variant, type Variants } from './plan-variants.js';
import { PlanStore } from '../core/store.js';

export interface PlanSession {
  readonly store: PlanStore;
  readonly review: ProposalReview;
  /** Only renderers read this. Editing, export, AI and autosave keep their own source. */
  readonly displayPlan: Plan;
  readonly comparison: LayoutComparison | null;
  compareLayouts(): LayoutComparison;
  saveCurrentCopy(): Variant;
  stopComparing(): void;
  /** True when the plan came from a previous visit. */
  readonly restored: boolean;
  readonly loadWarning?: string;
  aiRequestPending: boolean;
  /** Write any pending change right away (page hide, before export). */
  flush(): void;
  /** Pretty JSON of the current plan, for a backup file. */
  exportJson(): string;
  exportLayouts(): string;
  /**
   * Replace the plan with one read from a file, as an undoable step; the
   * previous plan is also kept in storage. Throws a readable error on bad
   * input. `saved` is false when the browser refused to store it.
   */
  importJson(text: string): { plan: Plan; saved: boolean; backedUp: boolean };
  /** Empty the plan (undoable, previous plan kept in storage). */
  startOver(): { saved: boolean; backedUp: boolean; variantsReset: boolean };
  onStartOver(fn: () => void): () => void;
  readLayoutVariants(): Variants;
  saveLayoutVariants(state: Variants): boolean;
  openLayoutVariant(id: string): string;
  savePlanAsVariant(plan: Plan, name: string): Variant;
  onVariantsChange(fn: (state: Variants) => void): () => void;
  /** Plans kept from before an import, a Start over or a restore, newest first. */
  backups(): Backup[];
  /**
   * Put a kept plan back, as an undoable step (the plan it replaces is kept
   * too). Plan data only: the scan is stored separately. Throws a readable
   * error, changing nothing, when that backup cannot be used.
   */
  restoreBackup(source: BackupSource): { plan: Plan; saved: boolean; backedUp: boolean };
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
  const startOverListeners = new Set<() => void>();
  let comparison: LayoutComparison | null = null;
  const variantsListeners = new Set<(state: Variants) => void>();
  const layoutStorage = () => storage === undefined ? globalThis.localStorage : storage;
  const readVariants = () => {
    try {
      return readLayoutVariants(layoutStorage()?.getItem(VARIANTS_KEY) ?? null);
    } catch {
      return readLayoutVariants(null);
    }
  };
  const saveVariants = (state: Variants) => {
    try {
      const target = layoutStorage();
      if (!target) return false;
      target.setItem(VARIANTS_KEY, JSON.stringify(state));
    } catch {
      return false;
    }
    comparison = null;
    for (const fn of variantsListeners) fn(state);
    return true;
  };
  // Browsing tolerates unreadable siblings. Writes and exports must preserve them.
  const readFamily = () => {
    const data = JSON.parse(layoutStorage()?.getItem(VARIANTS_KEY) ?? 'null');
    return data === null ? readLayoutVariants(null) : parseLayoutSet(data);
  };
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
  const backup = (why: BackupSource) => (storage === undefined ? saveBackup(store.plan, why) : saveBackup(store.plan, why, storage));
  // Update both storage slots before publishing a new layout family to the UI.
  const replaceLayouts = (plan: Plan, layouts: Variants, why: BackupSource) => {
    flush();
    const target = layoutStorage();
    if (!target || saveFailed || !backup(why)) throw Error('Could not back up current layouts. Nothing changed.');
    const previous = target.getItem(VARIANTS_KEY);
    target.setItem(VARIANTS_KEY, JSON.stringify(layouts));
    if (!savePlan(plan, target)) {
      target.setItem(VARIANTS_KEY, previous ?? 'null');
      throw Error('Not enough space to restore these layouts. The current plan is still open.');
    }
    sessionReview.discard();
    switchingLayout = true;
    try { store.load(plan); } finally { switchingLayout = false; }
    for (const fn of variantsListeners) fn(layouts);
    return { plan, saved: true, backedUp: true };
  };
  const listBackups = () => (storage === undefined ? readBackups() : readBackups(storage));

  const flush = () => {
    if (pending === null) return;
    clearTimer(pending);
    write();
  };

  let switchingLayout = false;
  const unsubscribe = store.subscribe(() => {
    comparison = null;
    if (switchingLayout) return;
    if (pending !== null) clearTimer(pending);
    pending = setTimer(write, debounceMs);
  });

  const sessionReview = new ProposalReview();
  return {
    store,
    review: sessionReview,
    get displayPlan() {
      return comparison?.choice?.plan ?? sessionReview.effectivePlan(store.plan);
    },
    get comparison() { return comparison; },
    compareLayouts() {
      if (sessionReview.activeProposal || store.editing || this.aiRequestPending)
        throw Error('Finish the current edit or AI review first.');
      return comparison = new LayoutComparison(readVariants());
    },
    saveCurrentCopy() {
      if (!comparison || comparison.choice || store.editing || sessionReview.activeProposal || this.aiRequestPending)
        throw Error('Show the current layout before saving a copy.');
      let state: Variants;
      try { state = readFamily(); }
      catch { throw Error('Cannot read saved layouts. Nothing changed.'); }
      const plan = parsePlan(store.plan);
      const snapshot = JSON.stringify(plan);
      for (const item of state.list) {
        if (item.plan && JSON.stringify({ ...item.plan, designBrief: plan.designBrief }) === snapshot)
          throw Error('Already saved as ' + item.name + '.');
      }
      if (state.list.length >= VARIANT_LIMIT) throw Error('This browser already has 20 layouts.');
      const entry = { id: globalThis.crypto.randomUUID(), name: nextVariantName(state, 'Checkpoint'), plan };
      // Offer this checkpoint first when the user comes back after editing.
      const list = state.list.slice();
      list.splice(list[0]?.id === state.active ? 1 : 0, 0, entry);
      if (!saveVariants({ ...state, list })) throw Error('Could not save a copy. Check browser storage.');
      return entry;
    },
    stopComparing() { comparison = null; },
    restored: loaded.restored,
    loadWarning: loaded.warning,
    aiRequestPending: false,
    flush,
    exportJson() {
      flush();
      return planToJson(store.plan);
    },
    exportLayouts() {
      flush();
      const layouts = readFamily();
      return JSON.stringify({ format: 'basement-layouts', version: 1, plan: store.plan, layouts });
    },
    importJson(text) {
      let file;
      try { file = JSON.parse(text); } catch { throw Error('That file is not JSON.'); }
      if (file?.format === 'basement-layouts') {
        if (file.version !== 1) throw Error('Unsupported layout backup version.');
        return replaceLayouts(planFromJson(JSON.stringify(file.plan)), parseLayoutSet(file.layouts), 'import');
      }
      const plan = planFromJson(text);
      const backedUp = backup('import');
      store.replace('Import plan', plan);
      flush();
      return { plan, saved: !saveFailed, backedUp };
    },
    startOver() {
      const backedUp = backup('start-over');
      store.replace('Start over', createEmptyPlan());
      flush();
      sessionReview.discard();
      let variantsReset = false;
      try {
        const target = storage === undefined ? globalThis.localStorage : storage;
        if (target) {
          if (target.removeItem) target.removeItem(VARIANTS_KEY);
          else target.setItem(VARIANTS_KEY, 'null');
          variantsReset = true;
        }
      } catch {
        // A blocked storage operation must not prevent resetting the live plan.
      }
      const variants = readLayoutVariants(null);
      for (const fn of variantsListeners) fn(variants);
      for (const fn of startOverListeners) fn();
      return { saved: !saveFailed, backedUp, variantsReset };
    },
    onStartOver(fn) {
      startOverListeners.add(fn);
      return () => startOverListeners.delete(fn);
    },
    readLayoutVariants: readVariants,
    saveLayoutVariants: saveVariants,
    openLayoutVariant(id) {
      const previous = readVariants();
      const next = previous.list.find(item => item.id === id);
      if (!next?.plan || id === previous.active) throw new Error('That saved layout is unavailable.');
      flush();
      if (saveFailed) throw new Error('The current plan could not be saved. Export it before switching.');
      const list = parkActiveVariant(previous, store.plan).map(item => item.id === id ? {...item, plan: null} : item);
      if (!saveVariants({active: id, list})) throw new Error('The browser could not save this layout switch.');
      // The brief describes the design intent shared by the layout family.
      const layoutPlan={...next.plan,designBrief:store.plan.designBrief};
      const saved = storage === undefined ? savePlan(layoutPlan) : savePlan(layoutPlan, storage);
      if (!saved) {
        saveVariants(previous);
        throw new Error('The selected layout could not be saved. The current plan is still open.');
      }
      switchingLayout = true;
      try {
        sessionReview.discard();
        store.load(layoutPlan);
      } finally { switchingLayout = false; }
      return next.name;
    },
    savePlanAsVariant(plan, name) {
      const state = readFamily();
      if (state.list.length >= VARIANT_LIMIT) throw new Error('This browser already has 20 saved variants.');
      const entry = { id: globalThis.crypto.randomUUID(), name: nextVariantName(state, name), plan:{...plan,designBrief:store.plan.designBrief} };
      if (!saveVariants({ ...state, list: [...state.list, entry] })) throw new Error('This browser could not save the layout variant.');
      return entry;
    },
    onVariantsChange(fn) {
      variantsListeners.add(fn);
      return () => variantsListeners.delete(fn);
    },
    backups: listBackups,
    restoreBackup(source) {
      const b = listBackups().find((x) => x.source === source);
      if (!b) throw new Error('That backup is no longer there.');
      if (!b.plan) throw new Error(`That backup cannot be read (${b.error}). Your current plan is unchanged.`);
      if (b.variants !== undefined) {
        const data = JSON.parse(b.variants);
        const layouts = data === null ? readLayoutVariants(null) : parseLayoutSet(data);
        if (layouts.list.length > 1 || readVariants().list.length > 1 || layouts.active !== readVariants().active)
          return replaceLayouts(b.plan, layouts, 'restore');
      }
      const backedUp = backup('restore');
      store.replace('Restore previous plan', b.plan);
      flush();
      return { plan: b.plan, saved: !saveFailed, backedUp };
    },
    get saveFailed() {
      return saveFailed;
    },
    onSaveChange(fn) {
      saveListeners.add(fn);
      return () => saveListeners.delete(fn);
    },
    dispose() {
      comparison = null;
      flush();
      unsubscribe();
      startOverListeners.clear();
      saveListeners.clear();
      variantsListeners.clear();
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
