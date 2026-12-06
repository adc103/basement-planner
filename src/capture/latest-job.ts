/**
 * One background job at a time, latest request wins: `want(job)` while one
 * runs only remembers the newest request (with everything it needs, so a
 * queued job never mixes its key with an older job's inputs), and it starts
 * when the running one finishes. `cancel()` drops the queued request and
 * makes the running job's result stale, and frees the queue at once, so a
 * replacement (a new capture) can start its own job straight away.
 *
 * `run` gets a `current()` check: whether its result still counts.
 */
export class LatestJob<T> {
  private queued: T | null = null;
  private running = false;
  private generation = 0;

  constructor(private run: (job: T, current: () => boolean) => Promise<void>) {}

  get busy(): boolean {
    return this.running;
  }

  want(job: T): void {
    this.queued = job;
    this.pump();
  }

  cancel(): void {
    this.queued = null;
    this.generation++;
    this.running = false;
  }

  private pump(): void {
    if (this.running || !this.queued) return;
    const job = this.queued;
    this.queued = null;
    this.running = true;
    const gen = this.generation;
    const current = () => gen === this.generation;
    this.run(job, current)
      .catch(() => undefined)
      .finally(() => {
        // A cancelled job's end doesn't touch the queue: whatever started since owns it.
        if (gen !== this.generation) return;
        this.running = false;
        this.pump();
      });
  }
}
