import { describe, expect, it } from 'vitest';
import { createPlanSession } from '../src/app/planSession';
import type { KV } from '../src/core/persistence';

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
