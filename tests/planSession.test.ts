import { describe, expect, it } from 'vitest';
import { createPlanSession } from '../src/app/planSession';
import { VARIANTS_KEY, type KV } from '../src/core/persistence';

function memoryStorage(): KV & { data: Map<string, string>; writes: number } {
  const data = new Map<string, string>();
  const kv = {
    data,
    writes: 0,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      kv.writes += 1;
      data.set(k, v);
    },
  };
  return kv;
}

/** Manual timers so debounce is deterministic. */
function manualTimers() {
  const queue = new Map<number, () => void>();
  let next = 1;
  return {
    setTimer: (fn: () => void) => {
      const id = next++;
      queue.set(id, fn);
      return id;
    },
    clearTimer: (h: unknown) => {
      queue.delete(h as number);
    },
    runAll: () => {
      const fns = [...queue.values()];
      queue.clear();
      fns.forEach((f) => f());
    },
    pending: () => queue.size,
  };
}

describe('plan session', () => {
  it('starts with an empty plan and reports it as new', () => {
    const session = createPlanSession({ storage: memoryStorage() });
    expect(session.restored).toBe(false);
    expect(session.store.plan.walls).toEqual([]);
  });

  it('debounces autosave so a burst of edits is written once', () => {
    const storage = memoryStorage();
    const timers = manualTimers();
    const session = createPlanSession({ storage, ...timers });
    session.store.edit('rename', (d) => void (d.name = 'A'));
    session.store.edit('rename', (d) => void (d.name = 'B'));
    session.store.edit('rename', (d) => void (d.name = 'C'));
    expect(storage.writes).toBe(0);
    expect(timers.pending()).toBe(1);
    timers.runAll();
    expect(storage.writes).toBe(1);
  });

  it('restores the saved plan on the next visit', () => {
    const storage = memoryStorage();
    const timers = manualTimers();
    const first = createPlanSession({ storage, ...timers });
    first.store.edit('rename', (d) => void (d.name = 'Lower level'));
    first.flush();
    const second = createPlanSession({ storage, ...timers });
    expect(second.restored).toBe(true);
    expect(second.store.plan.name).toBe('Lower level');
  });

  it('round-trips through export and import, and saves the import', () => {
    const storage = memoryStorage();
    const timers = manualTimers();
    const a = createPlanSession({ storage, ...timers });
    a.store.edit('rename', (d) => void (d.name = 'Shop'));
    const json = a.exportJson();

    const other = createPlanSession({ storage: memoryStorage(), ...timers });
    other.importJson(json);
    expect(other.store.plan.name).toBe('Shop');
    // Import is one undo step: Undo brings back the plan it replaced.
    expect(other.store.canUndo).toBe(true);
  });

  it('rejects a file that is not a plan without touching the current plan', () => {
    const session = createPlanSession({ storage: memoryStorage() });
    session.store.edit('rename', (d) => void (d.name = 'Keep me'));
    expect(() => session.importJson('not json')).toThrow('That file is not JSON.');
    expect(() => session.importJson('{"hello":1}')).toThrow();
    expect(session.store.plan.name).toBe('Keep me');
  });
});

describe('saving problems and replacing the plan', () => {
  it('reports a failed save, and when saving works again', async () => {
    const kv = memoryStorage();
    let full = false;
    const real = kv.setItem;
    kv.setItem = (k, v) => {
      if (full) throw new Error('QuotaExceededError');
      real(k, v);
    };
    const t = manualTimers();
    const session = createPlanSession({ storage: kv, setTimer: t.setTimer, clearTimer: t.clearTimer });
    const seen: boolean[] = [];
    session.onSaveChange((f) => seen.push(f));
    const { addWallBetween } = await import('../src/core/ops');
    full = true;
    session.store.edit('w', (d) => addWallBetween(d, { x: 0, y: 0 }, { x: 100, y: 0 }, { height: 96, thickness: 4.5 }));
    t.runAll();
    expect(session.saveFailed).toBe(true);
    full = false;
    session.store.edit('w', (d) => addWallBetween(d, { x: 0, y: 50 }, { x: 100, y: 50 }, { height: 96, thickness: 4.5 }));
    t.runAll();
    expect(session.saveFailed).toBe(false);
    expect(seen).toEqual([true, false]);
  });

  it('an imported plan says when it could not be saved', () => {
    const kv = memoryStorage();
    kv.setItem = () => {
      throw new Error('blocked');
    };
    const session = createPlanSession({ storage: kv });
    const other = createPlanSession({ storage: memoryStorage() });
    expect(session.importJson(other.exportJson()).saved).toBe(false);
  });

  it('import and start over can be undone, and keep a copy of the old plan', async () => {
    const kv = memoryStorage();
    const session = createPlanSession({ storage: kv });
    const { addWallBetween } = await import('../src/core/ops');
    session.store.edit('w', (d) => addWallBetween(d, { x: 0, y: 0 }, { x: 100, y: 0 }, { height: 96, thickness: 4.5 }));
    session.startOver();
    expect(session.store.plan.walls).toHaveLength(0);
    expect([...kv.data.keys()].some((k) => k.endsWith(':before-start-over'))).toBe(true);
    session.store.undo();
    expect(session.store.plan.walls).toHaveLength(1);
    const empty = createPlanSession({ storage: memoryStorage() });
    session.importJson(empty.exportJson());
    expect(session.store.plan.walls).toHaveLength(0);
    session.store.undo();
    expect(session.store.plan.walls).toHaveLength(1);
  });
});

describe('restoring a previous plan after a reload', () => {
  async function withWalls(session: ReturnType<typeof createPlanSession>, n: number) {
    const { addWallBetween } = await import('../src/core/ops');
    for (let i = 0; i < n; i++) session.store.edit('w', (d) => addWallBetween(d, { x: 0, y: i * 20 }, { x: 100, y: i * 20 }, { height: 96, thickness: 4.5 }));
  }
  it('brings back the plan from before Start over, in a new session on the same storage', async () => {
    const kv = memoryStorage();
    const a = createPlanSession({ storage: kv });
    await withWalls(a, 3);
    const { addOpening } = await import('../src/core/ops');
    a.store.edit('Add door', d => { addOpening(d, { wallId: d.walls[0]!.id, type: 'door', offset: 50, width: 32, height: 80 }); });
    const { PlanSchema } = await import('../src/core/plan');
    const geometry = (plan: typeof a.store.plan) => {
      const { walls, nodes, openings, cutouts } = PlanSchema.parse(plan);
      return { walls, nodes, openings, cutouts };
    };
    const original = geometry(a.store.plan);
    expect(original.openings).toHaveLength(1);
    a.startOver();
    a.flush();
    const b = createPlanSession({ storage: kv }); // a reload
    expect(b.store.plan.walls).toHaveLength(0);
    const list = b.backups();
    expect(list.map((x) => x.source)).toEqual(['start-over']);
    expect(list[0]!.plan!.walls).toHaveLength(3);
    const r = b.restoreBackup('start-over');
    expect(r.saved).toBe(true);
    expect(b.store.plan.walls).toHaveLength(3);
    expect(geometry(b.store.plan)).toEqual(original);
    // Undoable, and the empty plan it replaced is kept too.
    expect(b.store.undoLabel).toBe('Restore previous plan');
    expect(b.backups().some((x) => x.source === 'restore')).toBe(true);
  });

  it('brings back the plan from before an import', async () => {
    const kv = memoryStorage();
    const a = createPlanSession({ storage: kv });
    await withWalls(a, 2);
    const other = createPlanSession({ storage: memoryStorage() });
    a.importJson(other.exportJson());
    a.flush();
    const b = createPlanSession({ storage: kv });
    b.restoreBackup('import');
    expect(b.store.plan.walls).toHaveLength(2);
  });

  it('an unreadable backup is shown as such and restoring it changes nothing', async () => {
    const kv = memoryStorage();
    const a = createPlanSession({ storage: kv });
    await withWalls(a, 1);
    a.flush();
    kv.setItem('bp:plan:v2:before-import', '{not json');
    const list = a.backups();
    expect(list[0]!.plan).toBeNull();
    expect(list[0]!.error).toBeTruthy();
    expect(() => a.restoreBackup('import')).toThrow(/cannot be read/);
    expect(a.store.plan.walls).toHaveLength(1);
  });

  it('says when the backup could not be kept', async () => {
    const kv = memoryStorage();
    const real = kv.setItem.bind(kv);
    kv.setItem = (k, v) => {
      if (k.includes(':before-')) throw new Error('quota');
      real(k, v);
    };
    const a = createPlanSession({ storage: kv });
    await withWalls(a, 1);
    const r = a.startOver();
    expect(r.backedUp).toBe(false);
    expect(r.saved).toBe(true);
    expect(a.backups()).toHaveLength(0);
  });
});

describe('saved layout walkthrough', () => {
  it('saves a first checkpoint, keeps undo and returns to the latest copy after editing', () => {
    const storage = memoryStorage();
    const session = createPlanSession({ storage, ...manualTimers() });
    session.store.edit('rename', d => { d.name = 'Before'; });
    const current = session.store.plan;
    const tour = session.compareLayouts();
    tour.step(-1);
    tour.compare();
    expect(tour.choice).toBeNull();
    expect(session.displayPlan).toBe(current);
    expect(session.saveCurrentCopy().name).toBe('Checkpoint');
    expect(session.comparison).toBeNull();
    expect(session.store.plan).toBe(current);
    expect(session.store.undoLabel).toBe('rename');
    const writes = storage.writes;
    expect(() => session.saveCurrentCopy()).toThrow(/Show/);
    const first = session.compareLayouts();
    expect(() => session.saveCurrentCopy()).toThrow(/Show/);
    first.compare();
    expect(() => session.saveCurrentCopy()).toThrow(/Already saved/);
    expect(storage.writes).toBe(writes);
    session.store.edit('change', d => { d.name = 'After'; });
    session.compareLayouts().compare();
    expect(session.saveCurrentCopy().name).toBe('Checkpoint (2)');
    session.flush();
    session.dispose();
    const reopened = createPlanSession({ storage, ...manualTimers() });
    const saved = reopened.compareLayouts();
    expect(saved.choice?.name).toBe('Checkpoint (2)');
    saved.step(1);
    expect(reopened.displayPlan.name).toBe('Before');
    expect(reopened.store.plan.name).toBe('After');
    reopened.dispose();
  });

  it('keeps the current view and saved data on unreadable storage or quota failure', () => {
    const storage = memoryStorage();
    const session = createPlanSession({ storage, ...manualTimers() });
    const tour = session.compareLayouts();
    storage.data.set(VARIANTS_KEY, '{');
    expect(() => session.saveCurrentCopy()).toThrow(/Cannot read/);
    expect(storage.data.get(VARIANTS_KEY)).toBe('{');
    storage.data.delete(VARIANTS_KEY);
    storage.setItem = () => { throw Error('quota'); };
    expect(() => session.saveCurrentCopy()).toThrow(/Could not save/);
    expect(session.comparison).toBe(tour);
    expect(session.displayPlan).toBe(session.store.plan);
    session.dispose();
  });

  it('cycles and compares without switching, writing, exporting the preview or losing undo', () => {
    const storage = memoryStorage();
    const session = createPlanSession({ storage, ...manualTimers() });
    session.store.edit('rename', d => { d.name = 'Working'; });
    const plan = session.store.plan;
    session.savePlanAsVariant({ ...plan, name: 'A' }, 'A');
    session.savePlanAsVariant({ ...plan, name: 'B' }, 'B');
    const exported = session.exportJson();
    const writes = storage.writes;
    const tour = session.compareLayouts();
    expect(session.displayPlan.name).toBe('A');
    tour.step(-1);
    expect(session.displayPlan.name).toBe('B');
    tour.compare();
    expect(session.displayPlan).toBe(plan);
    expect(tour.choice).toBeNull();
    tour.compare();
    expect(session.displayPlan.name).toBe('B');
    tour.step(1);
    expect(session.displayPlan.name).toBe('A');
    expect(session.exportJson()).toBe(exported);
    session.stopComparing();
    expect(session.displayPlan).toBe(plan);
    expect(session.store.undoLabel).toBe('rename');
    expect(storage.writes).toBe(writes);
    session.dispose();
  });

  it('ends a stale comparison on edits or layout changes and opens only the chosen variant', () => {
    const session = createPlanSession({ storage: memoryStorage(), ...manualTimers() });
    const saved = session.savePlanAsVariant({ ...session.store.plan, name: 'Alternative' }, 'Alternative');
    session.aiRequestPending = true;
    expect(() => session.compareLayouts()).toThrow(/Finish/);
    session.aiRequestPending = false;
    session.compareLayouts();
    session.store.edit('rename', d => { d.name = 'New name'; });
    expect(session.comparison).toBeNull();
    expect(session.displayPlan.name).toBe('New name');
    session.compareLayouts();
    session.savePlanAsVariant(session.store.plan, 'Another');
    expect(session.comparison).toBeNull();
    session.compareLayouts();
    session.openLayoutVariant(saved.id);
    expect(session.comparison).toBeNull();
    expect(session.store.plan.name).toBe('Alternative');
    expect(session.readLayoutVariants().list.find(v => v.id === 'original')?.plan?.name).toBe('New name');
    session.dispose();
  });
});
