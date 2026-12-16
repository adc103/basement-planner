import { describe, expect, it } from 'vitest';
import { FloorLeveller, type LevelFrame, type LevelSession, type LevelSpace } from '../src/app/floor-level';

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => ((resolve = a), (reject = b)));
  return { promise, resolve, reject };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

const nameOf = (s: LevelSpace) => (s as unknown as { name: string }).name;
const space = (name: string): LevelSpace & { name: string } => ({ name, addEventListener() {}, removeEventListener() {} });

function setup() {
  const state = { session: null as unknown, ready: false, resets: 0, localFloor: null as LevelSpace | null };
  let current: LevelSpace = space('unbounded');
  const offsets: string[] = [];
  const leveller = new FloorLeveller(
    {
      getReferenceSpace: () => current,
      setReferenceSpace: (s) => (current = s),
      offset: (base, t) => {
        offsets.push(`${nameOf(base)}+${t.position.y}`);
        return space(`levelled(${nameOf(base)})`);
      },
      status: () => undefined,
      log: () => undefined,
    },
    state,
  );
  return { leveller, state, offsets, current: () => current };
}

function session(floor: Promise<LevelSpace>): LevelSession {
  return { enabledFeatures: ['unbounded'], requestReferenceSpace: () => floor };
}
/** A frame that knows where one particular floor space is (others give no pose). */
const frameFor = (floorName: string, y: number): LevelFrame => ({
  getPose: (s) => (nameOf(s) === floorName ? { transform: { position: { y } } } : null),
});

describe('levelling the floor space', () => {
  it('levels the current session once its own local-floor arrives', async () => {
    const { leveller, state, offsets } = setup();
    const floor = deferred<LevelSpace>();
    const a = session(floor.promise);
    leveller.update(a, null);
    expect(state.ready).toBe(false);
    floor.resolve(space('floorA'));
    await tick();
    leveller.update(a, frameFor('floorA', -1.2));
    expect(state.ready).toBe(true);
    expect(offsets).toEqual(['unbounded+-1.2']);
  });

  it('a late rejection from the previous session does not mark the new session ready', async () => {
    const { leveller, state } = setup();
    const floorA = deferred<LevelSpace>();
    const floorB = deferred<LevelSpace>();
    const a = session(floorA.promise);
    const b = session(floorB.promise);
    leveller.update(a, null);
    leveller.update(null, null); // A exits
    leveller.update(b, null); // B starts and asks for its own floor
    expect(state.session).toBe(b);
    floorA.reject(new Error('session ended'));
    await tick();
    leveller.update(b, frameFor('floorA', -1));
    expect(state.ready).toBe(false);
    // B finishes its own setup: only now is it ready.
    floorB.resolve(space('floorB'));
    await tick();
    leveller.update(b, frameFor('floorB', -0.8));
    expect(state.ready).toBe(true);
  });

  it('a late success from the previous session is not used as the new session floor', async () => {
    const { leveller, state, offsets } = setup();
    const floorA = deferred<LevelSpace>();
    const floorB = deferred<LevelSpace>();
    const a = session(floorA.promise);
    const b = session(floorB.promise);
    leveller.update(a, null);
    leveller.update(null, null);
    leveller.update(b, null);
    floorA.resolve(space('floorA'));
    await tick();
    // A frame that could locate A's floor: B must not level with it.
    leveller.update(b, frameFor('floorA', -1));
    leveller.update(b, frameFor('floorA', -1));
    expect(state.ready).toBe(false);
    expect(offsets).toEqual([]);
    floorB.resolve(space('floorB'));
    await tick();
    leveller.update(b, frameFor('floorB', -0.8));
    expect(state.ready).toBe(true);
    expect(offsets).toEqual(['unbounded+-0.8']);
  });

  it('the current session falling back (no local-floor) still becomes ready', async () => {
    const { leveller, state } = setup();
    const floor = deferred<LevelSpace>();
    const a = session(floor.promise);
    leveller.update(a, null);
    floor.reject(new Error('not supported'));
    await tick();
    expect(state.ready).toBe(true);
  });

  it('without unbounded it is ready at once (IWSDK already tracks in local-floor)', () => {
    const { leveller, state } = setup();
    leveller.update({ enabledFeatures: [], requestReferenceSpace: () => new Promise(() => undefined) }, null);
    expect(state.ready).toBe(true);
  });

  it('rebasing onto a fresh unbounded space levels that space and waits until then', async () => {
    const { leveller, state, offsets, current } = setup();
    const floor = deferred<LevelSpace>();
    const a = session(floor.promise);
    leveller.update(a, null);
    floor.resolve(space('floorA'));
    await tick();
    leveller.update(a, frameFor('floorA', -1.2));
    expect(state.ready).toBe(true);
    leveller.rebase(space('fresh'));
    expect(state.ready).toBe(false);
    expect(state.resets).toBe(1);
    expect(nameOf(current())).toBe('fresh');
    leveller.update(a, frameFor('floorA', -1.5));
    expect(state.ready).toBe(true);
    expect(offsets).toEqual(['unbounded+-1.2', 'fresh+-1.5']);
    expect(nameOf(current())).toBe('levelled(fresh)');
  });
});
