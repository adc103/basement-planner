import { followFixtures } from './hidden-regions.js';
import { applyPatches, enablePatches, produce, produceWithPatches, type Draft, type Patch } from 'immer';
import type { Fixture, Plan } from './plan.js';
import { EditBlocked } from './blocked.js';

enablePatches();

interface HistoryEntry {
  /** Runtime-only provenance for tools resuming a specific drawing gesture. */
  source?: symbol;
  label: string;
  patches: Patch[];
  inverse: Patch[];
}

export type Listener = (plan: Plan, reason: 'edit' | 'undo' | 'redo' | 'load', source?: symbol) => void;

/**
 * Plan store with undo/redo built on Immer patches.
 * Every edit goes through `edit()`; consecutive edits can be grouped with
 * `begin()/end()` so a drag becomes a single undo step.
 */
export class PlanStore {
  private _plan: Plan;
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  private listeners = new Set<Listener>();
  private group: HistoryEntry | null = null;
  readonly maxHistory = 200;

  constructor(plan: Plan) {
    this._plan = plan;
  }

  get plan(): Plan {
    return this._plan;
  }

  get editing(): boolean { return this.group !== null; }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }
  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }
  get undoLabel(): string | null {
    return this.undoStack.at(-1)?.label ?? null;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(reason: Parameters<Listener>[1], source?: symbol): void {
    for (const l of this.listeners) l(this._plan, reason, source);
  }

  /** Why the last refused edit was refused, and how many have been refused (to notice a new one). */
  blocked: { message: string; count: number } = { message: '', count: 0 };

  /**
   * Apply a mutation. Returns the recipe's return value. An edit whose
   * recipe throws EditBlocked changes nothing, returns undefined, and its
   * message lands in `blocked` for the app to show.
   */
  edit<T>(label: string, recipe: (draft: Draft<Plan>) => T, source?: symbol): T {
    let out: T = undefined as T;
    let next: Plan;
    let patches: Patch[];
    let inverse: Patch[];
    try {
      [next, patches, inverse] = produceWithPatches(this._plan, (d) => {
        out = recipe(d);
        d.updatedAt = new Date().toISOString();
      });
    } catch (e) {
      if (!(e instanceof EditBlocked)) throw e;
      this.blocked = { message: e.message, count: this.blocked.count + 1 };
      return undefined as T;
    }
    // Ignore edits whose only change is the timestamp.
    if (!patches.some((p) => !(p.path.length === 1 && p.path[0] === 'updatedAt'))) return out;
    this._plan = next;
    if (this.group) {
      this.group.patches.push(...patches);
      this.group.inverse.unshift(...inverse);
    } else {
      this.pushHistory({ label, patches, inverse, source });
    }
    this.emit('edit');
    return out;
  }

  /**
   * Refresh scan fixtures without a user history step. Reconcile each historical
   * snapshot too, since positional array patches may point at different items
   * after a scan changes the fixture list.
   */
  refreshScanFixtures(reconcile: (plan: Plan) => Fixture[], memoryWalls?:NonNullable<Plan['roomMemory']>['walls']): boolean {
    if (this.group) return false;
    const previous = this._plan;
    const refresh = (plan: Plan): Plan => {
      const fixtures = reconcile(plan);
      if (memoryWalls) {
        if (fixtures === plan.fixtures || fixtures === plan.roomMemory?.objects) return plan;
        return produce(plan,draft=>{draft.roomMemory={objects:fixtures,walls:memoryWalls};});
      }
      return fixtures === plan.fixtures ? plan : produce(plan, draft => {
        draft.fixtures = fixtures;
        draft.hiddenRegions = followFixtures(plan.hiddenRegions, plan.fixtures, fixtures);
      });
    };
    const current = refresh(previous);
    if (current === previous) return true;
    const rebase = (entries: HistoryEntry[], undo: boolean): HistoryEntry[] => {
      const next = entries.slice();
      let original = previous;
      let updated = current;
      for (let i = entries.length - 1; i >= 0; i--) {
        const entry = entries[i]!;
        original = applyPatches(original, undo ? entry.inverse : entry.patches);
        const adjacent = refresh(original);
        next[i] = {
          label: entry.label,
          source: entry.source,
          patches: [{ op: 'replace', path: [], value: undo ? updated : adjacent }],
          inverse: [{ op: 'replace', path: [], value: undo ? adjacent : updated }],
        };
        updated = adjacent;
      }
      return next;
    };
    const undo = rebase(this.undoStack, true);
    const redo = rebase(this.redoStack, false);
    this.undoStack = undo;
    this.redoStack = redo;
    this._plan = current;
    this.emit('edit');
    return true;
  }

  /** Start grouping edits into one undo step. */
  begin(label: string): void {
    if (this.group) this.end();
    this.group = { label, patches: [], inverse: [] };
  }

  end(): void {
    const g = this.group;
    this.group = null;
    if (g && g.patches.length) {
      this.pushHistory(g);
      // Undo became available only now; let listeners refresh.
      this.emit('edit');
    }
  }

  private pushHistory(entry: HistoryEntry): void {
    this.undoStack.push(entry);
    if (this.undoStack.length > this.maxHistory) this.undoStack.shift();
    this.redoStack = [];
  }

  undo(): string | null {
    if (this.group) this.end();
    const e = this.undoStack.pop();
    if (!e) return null;
    this._plan = applyPatches(this._plan, e.inverse);
    this.redoStack.push(e);
    this.emit('undo', e.source);
    return e.label;
  }

  redo(): string | null {
    const e = this.redoStack.pop();
    if (!e) return null;
    this._plan = applyPatches(this._plan, e.patches);
    this.undoStack.push(e);
    this.emit('redo', e.source);
    return e.label;
  }

  /**
   * Replace the whole plan as one undoable step (importing a file, starting
   * over): Undo brings the previous plan back.
   */
  replace(label: string, plan: Plan): void {
    const [next, patches, inverse] = produceWithPatches(this._plan, () => plan);
    this._plan = next;
    if (this.group) this.end();
    this.pushHistory({ label, patches, inverse });
    this.emit('edit');
  }

  /** Replace the whole plan (load/import/new). Clears history. */
  load(plan: Plan): void {
    this._plan = plan;
    this.undoStack = [];
    this.redoStack = [];
    this.group = null;
    this.emit('load');
  }
}
