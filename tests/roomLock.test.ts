import { describe, expect, it } from 'vitest';
import { LOCATE_TIMEOUT_MS, SAVE_RETRY_MS, RoomLock, type LockAnchor, type LockSession } from '../src/plan/room-lock';

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => ((resolve = a), (reject = b)));
  return { promise, resolve, reject };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

function setup(handles: Record<string, string> = { plan: 'h-old' }, protectedHandles?:()=>ReadonlySet<string>) {
  const store = { ...handles };
  let now = 0;
  const said: string[] = [];
  const logs: string[] = [];
  const lock = new RoomLock({
    readHandle: (k) => store[k] ?? null,
    writeHandle: (k, h) => {if(h===null)delete store[k];else store[k]=h;},
    log: (m) => logs.push(m),
    say: (m) => said.push(m),
    now: () => now,
    protectedHandles,
  });
  lock.planChanged('plan');
  return { lock, store, said, logs, advance: (ms: number) => (now += ms) };
}
const anchor = (name: string, deleted: string[] = []): LockAnchor => ({ anchorSpace: name, delete: () => deleted.push(name), requestPersistentHandle: async () => `h-${name}` });
const session = (restore: (h: string) => Promise<LockAnchor>): LockSession => ({ restorePersistentAnchor: restore, deletePersistentAnchor: async () => undefined });
const at = (tx: number) => ({ theta: 0, tx, tz: 0 });

describe('restoring the room position', () => {
  it('a restore from the previous session that finishes late is dropped, not used', async () => {
    const { lock } = setup();
    const deleted: string[] = [];
    const first = deferred<LockAnchor>();
    const second = deferred<LockAnchor>();
    lock.sessionStarted(session(() => first.promise));
    lock.floorSpaceReady();
    lock.sessionEnded();
    lock.sessionStarted(session(() => second.promise));
    lock.floorSpaceReady();
    second.resolve(anchor('new', deleted));
    await tick();
    first.resolve(anchor('old', deleted));
    await tick();
    expect(deleted).toEqual(['old']);
    // Only the new session's anchor gives the pose.
    const got = lock.frame((a) => (a.anchorSpace === 'new' ? at(2) : at(99)), () => null);
    expect(got).toEqual(at(2));
    expect(lock.status).toBe('placed');
  });

  it('says it is back only once the anchor reports a usable pose', async () => {
    const { lock, said } = setup();
    lock.sessionStarted(session(async () => anchor('a')));
    expect(lock.status).toBe('waiting-floor');
    expect(lock.ready).toBe(false);
    lock.floorSpaceReady();
    await tick();
    expect(lock.frame(() => null, () => null)).toBeNull();
    expect(lock.status).toBe('restoring');
    expect(said).toEqual([]);
    expect(lock.frame(() => at(1), () => null)).toEqual(at(1));
    expect(lock.status).toBe('placed');
    expect(said).toEqual(['Plan back in place.']);
  });

  it('nothing happens before the floor space is ready', async () => {
    let asked = 0;
    const { lock } = setup();
    lock.sessionStarted(session(async () => (asked++, anchor('a'))));
    await tick();
    expect(asked).toBe(0);
    lock.floorSpaceReady();
    await tick();
    expect(asked).toBe(1);
  });

  it('a failed restore keeps the handle, makes no new anchor, and is lost (Realign offered)', async () => {
    const { lock, store } = setup();
    let made = 0;
    lock.sessionStarted(session(async () => Promise.reject(new Error('not found'))));
    lock.floorSpaceReady();
    await tick();
    expect(lock.status).toBe('lost');
    expect(store.plan).toBe('h-old');
    lock.frame(() => null, () => (made++, null));
    expect(made).toBe(0);
  });

  it('an anchor that never reports a pose is lost after a while, handle kept', async () => {
    const { lock, store, advance } = setup();
    lock.sessionStarted(session(async () => anchor('a')));
    lock.floorSpaceReady();
    await tick();
    advance(LOCATE_TIMEOUT_MS + 1);
    lock.frame(() => null, () => null);
    expect(lock.status).toBe('lost');
    expect(store.plan).toBe('h-old');
    // Found later after all (walked into view of it): placed.
    expect(lock.frame(() => at(3), () => null)).toEqual(at(3));
    expect(lock.status).toBe('placed');
  });

  it('a reference-space reset holds everything until the anchor reports again', async () => {
    const { lock } = setup();
    lock.sessionStarted(session(async () => anchor('a')));
    lock.floorSpaceReady();
    await tick();
    lock.frame(() => at(1), () => null);
    lock.referenceReset();
    expect(lock.ready).toBe(false);
    expect(lock.frame(() => at(1), () => null)).toBeNull();
    lock.floorSpaceReady();
    expect(lock.status).toBe('restoring');
    expect(lock.frame(() => at(1.5), () => null)).toEqual(at(1.5));
    expect(lock.status).toBe('placed');
  });
});

describe('saving the room position', () => {
  it('first visit: anchors where the plan is, after the floor space is ready', async () => {
    const { lock, store } = setup({});
    lock.sessionStarted(session(async () => anchor('x')));
    lock.frame(() => null, () => Promise.resolve(anchor('first')));
    expect(store.plan).toBeUndefined();
    lock.floorSpaceReady();
    expect(lock.status).toBe('placed'); // nothing earlier to restore: usable at once
    lock.frame(() => null, () => Promise.resolve(anchor('first')));
    await tick();
    await tick();
    expect(store.plan).toBe('h-first');
    expect(lock.status).toBe('placed');
  });

  it('a save that fails keeps the old handle', async () => {
    const { lock, store } = setup();
    lock.sessionStarted(session(async () => anchor('a')));
    lock.floorSpaceReady();
    await tick();
    lock.frame(() => at(1), () => null);
    lock.placedByHand();
    const ok = await lock.save(() => Promise.reject(new Error('quota')), 'done');
    expect(ok).toBe(false);
    expect(store.plan).toBe('h-old');
  });

  it('a save that finishes after the session ended is dropped', async () => {
    const { lock, store } = setup();
    const deleted: string[] = [];
    lock.sessionStarted(session(async () => anchor('a')));
    lock.floorSpaceReady();
    await tick();
    const slow = deferred<LockAnchor>();
    const saving = lock.save(() => slow.promise, null);
    lock.sessionEnded();
    slow.resolve(anchor('late', deleted));
    expect(await saving).toBe(false);
    expect(store.plan).toBe('h-old');
    expect(deleted).toContain('late');
  });

  it('Realign after a timeout: the original restore landing during the save is dropped, not applied', async () => {
    const { lock, store, advance } = setup();
    const deleted: string[] = [];
    const slow = deferred<LockAnchor>();
    lock.sessionStarted(session(() => slow.promise));
    lock.floorSpaceReady();
    advance(LOCATE_TIMEOUT_MS + 1);
    lock.frame(() => null, () => null);
    expect(lock.status).toBe('lost');
    // Realign: placed by hand, then the replacement anchor is saving.
    lock.placedByHand();
    const made = deferred<LockAnchor>();
    const saving = lock.save(() => made.promise, 'Saved.');
    // The original restore finally lands while the save is in flight.
    slow.resolve(anchor('late', deleted));
    await tick();
    expect(deleted).toEqual(['late']);
    expect(lock.frame((a) => (a.anchorSpace === 'late' ? at(99) : at(0)), () => null)).toBeNull();
    expect(lock.status).toBe('placed');
    made.resolve(anchor('realigned'));
    expect(await saving).toBe(true);
    expect(store.plan).toBe('h-realigned');
    expect(lock.frame((a) => (a.anchorSpace === 'realigned' ? at(0) : at(99)), () => null)).toEqual(at(0));
  });

  it('leaving AR while the old saved anchor is being deleted does not turn the lock back on', async () => {
    const { lock, store } = setup();
    const cleanup = deferred<void>();
    lock.sessionStarted({ restorePersistentAnchor: async () => anchor('a'), deletePersistentAnchor: () => cleanup.promise });
    lock.floorSpaceReady();
    await tick();
    lock.frame(() => at(0), () => null);
    lock.placedByHand();
    const saving = lock.save(async () => anchor('b'), null);
    await tick();
    await tick();
    // The replacement is saved first; the old slot is released afterwards.
    expect(store.plan).toBe('h-b');
    lock.sessionEnded();
    expect(lock.status).toBe('off');
    cleanup.resolve();
    await saving;
    expect(lock.status).toBe('off');
    expect(lock.ready).toBe(true); // off counts as ready, but nothing is placed
    expect(lock.frame(() => at(5), () => null)).toBeNull();
  });

  it('a save left over from the previous session does not block the next session first anchor', async () => {
    const { lock, store } = setup({});
    const stuck = deferred<LockAnchor>();
    lock.sessionStarted(session(async () => anchor('x')));
    lock.floorSpaceReady();
    lock.frame(() => null, () => stuck.promise);
    lock.sessionEnded();
    lock.sessionStarted(session(async () => anchor('x')));
    lock.floorSpaceReady();
    let made = 0;
    lock.frame(() => null, () => (made++, Promise.resolve(anchor('fresh'))));
    await tick();
    await tick();
    expect(made).toBe(1);
    expect(store.plan).toBe('h-fresh');
    stuck.resolve(anchor('stale'));
    await tick();
    expect(store.plan).toBe('h-fresh');
  });

  it('a failed save is logged and retried, then reported, keeping the plan placed this visit', async () => {
    const { lock, store, said, logs, advance } = setup({});
    lock.sessionStarted(session(async () => anchor('x')));
    lock.floorSpaceReady();
    let tries = 0;
    const make = () => (tries++, Promise.reject(new Error('NotAllowedError: no spatial data')));
    lock.frame(() => null, make);
    await tick();
    expect(tries).toBe(1);
    expect(lock.status).toBe('unanchored');
    expect(lock.ready).toBe(true);
    expect(logs.some((l) => /save failed \(try 1\).*no spatial data/.test(l))).toBe(true);
    expect(said).toEqual([]);
    for (let i = 0; i < 2; i++) {
      advance(SAVE_RETRY_MS + 1);
      lock.frame(() => null, make);
      await tick();
    }
    expect(tries).toBe(3);
    expect(said.at(-1)).toMatch(/Could not save the room position.*no spatial data/);
    advance(SAVE_RETRY_MS * 3);
    lock.frame(() => null, make);
    await tick();
    expect(tries).toBe(3);
    expect(store.plan).toBeUndefined();
  });

  it('a retry that succeeds saves the handle and says nothing alarming', async () => {
    const { lock, store, said, advance } = setup({});
    lock.sessionStarted(session(async () => anchor('x')));
    lock.floorSpaceReady();
    let tries = 0;
    const make = () => (tries++ === 0 ? Promise.reject(new Error('not tracked yet')) : Promise.resolve(anchor('ok')));
    lock.frame(() => null, make);
    await tick();
    advance(SAVE_RETRY_MS + 1);
    lock.frame(() => null, make);
    await tick();
    await tick();
    expect(store.plan).toBe('h-ok');
    expect(lock.status).toBe('placed');
    expect(said).toEqual([]);
  });

  it('createAnchor throwing outright counts as a failed save', async () => {
    const { lock, logs } = setup({});
    lock.sessionStarted(session(async () => anchor('x')));
    lock.floorSpaceReady();
    lock.frame(() => null, () => {
      throw new Error('InvalidStateError: frame not active');
    });
    await tick();
    expect(logs.some((l) => /save failed.*frame not active/.test(l))).toBe(true);
  });
});

it('on quota, releases the previous handle and stale ones, then retries once',async()=>{
 const {lock,store}=setup({plan:'h-old'},()=>new Set(['variant','backup']));
 const events:string[]=[];
 lock.sessionStarted({persistentAnchors:['h-old','stale','variant','backup'],restorePersistentAnchor:async()=>anchor('a'),deletePersistentAnchor:async id=>{events.push('delete '+id);}});
 lock.floorSpaceReady();await tick();lock.placedByHand();
 let calls=0;
 const ok=await lock.save(async()=>({anchorSpace:'new',requestPersistentHandle:async()=>{events.push('request');if(++calls===1)throw Object.assign(new Error('quota'),{name:'InvalidStateError'});return 'h-new';}}),null);
 expect(ok).toBe(true);expect(store.plan).toBe('h-new');expect(events).toEqual(['request','delete h-old','delete stale','request']);
});
it('does not loop on a persistent quota error or delete protected variants',async()=>{
 const {lock,advance}=setup({},()=>new Set(['variant']));let calls=0;const deleted:string[]=[];
 lock.sessionStarted({persistentAnchors:['variant','stale'],deletePersistentAnchor:async id=>{deleted.push(id);}});
 lock.floorSpaceReady();
 const make=async()=>({anchorSpace:'new',requestPersistentHandle:async()=>{calls++;throw Object.assign(new Error('quota'),{name:'InvalidStateError'});}});
 expect(await lock.save(make,null)).toBe(false);advance(10000);lock.frame(()=>null,make);await tick();
 expect(deleted).not.toContain('variant');expect(calls).toBe(2);
});

it('keeps the previous handle when replacement persistence fails',async()=>{
 const {lock,store}=setup();
 lock.sessionStarted({restorePersistentAnchor:async()=>anchor('a'),deletePersistentAnchor:async()=>{}});
 lock.floorSpaceReady();await tick();lock.placedByHand();
 expect(await lock.save(async()=>({anchorSpace:'new',requestPersistentHandle:async()=>{throw Error('unavailable');}}),null)).toBe(false);
 expect(store.plan).toBe('h-old');
});

it('releases the previous handle only after the replacement is saved', async () => {
  const { lock, store } = setup();
  const events: string[] = [];
  lock.sessionStarted({ restorePersistentAnchor: async () => anchor('a'), deletePersistentAnchor: async (id) => { events.push('delete ' + id + ' saved=' + store.plan); } });
  lock.floorSpaceReady(); await tick(); lock.placedByHand();
  expect(await lock.save(async () => ({ anchorSpace: 'new', requestPersistentHandle: async () => { events.push('request'); return 'h-new'; } }), null)).toBe(true);
  expect(events).toEqual(['request', 'delete h-old saved=h-new']);
});
