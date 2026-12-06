import { describe, expect, it } from 'vitest';
import { LatestJob } from '../src/capture/latest-job';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('latest background job', () => {
  it('a request made while a job runs runs next with its own inputs, not the running one\'s', async () => {
    const ran: { key: string; pose: number }[] = [];
    const gates: ReturnType<typeof deferred>[] = [];
    const q = new LatestJob<{ key: string; pose: number }>(async (job) => {
      ran.push(job);
      const g = deferred();
      gates.push(g);
      await g.promise;
    });
    q.want({ key: 'a', pose: 1 });
    q.want({ key: 'b', pose: 2 }); // realigned while busy
    q.want({ key: 'c', pose: 3 }); // and again: only the latest is kept
    expect(ran).toEqual([{ key: 'a', pose: 1 }]);
    gates[0]!.resolve();
    await tick();
    expect(ran).toEqual([
      { key: 'a', pose: 1 },
      { key: 'c', pose: 3 },
    ]);
  });

  it('cancel frees the queue at once: a new capture starts its own job while the old one is still running', async () => {
    const ran: string[] = [];
    const results: string[] = [];
    const gates: ReturnType<typeof deferred>[] = [];
    const q = new LatestJob<string>(async (job, current) => {
      ran.push(job);
      const g = deferred();
      gates.push(g);
      await g.promise;
      if (current()) results.push(job);
    });
    q.want('old capture');
    q.cancel(); // unload
    expect(q.busy).toBe(false);
    q.want('new capture');
    expect(ran).toEqual(['old capture', 'new capture']);
    gates[0]!.resolve(); // the old job finishes late
    await tick();
    expect(results).toEqual([]); // stale: not applied
    expect(q.busy).toBe(true); // and it doesn't free the new job's slot
    gates[1]!.resolve();
    await tick();
    expect(results).toEqual(['new capture']);
    expect(q.busy).toBe(false);
  });

  it('a failed job frees the queue for the next request', async () => {
    let n = 0;
    const q = new LatestJob<number>(async (job) => {
      n++;
      if (job === 1) throw new Error('worker error');
    });
    q.want(1);
    await tick();
    q.want(2);
    await tick();
    expect(n).toBe(2);
    expect(q.busy).toBe(false);
  });
});
