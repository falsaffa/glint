/**
 * Runs jobs in the order they're added, a few at a time, so that a long
 * document's charts don't all query the database at once. Each job ends when
 * its promise settles, whether it worked or not, and the next one starts.
 */
export class RunQueue {
  private waiting: (() => Promise<unknown>)[] = [];
  private running = 0;

  constructor(private readonly atOnce: number) {}

  add(job: () => Promise<unknown>) {
    this.waiting.push(job);
    this.next();
  }

  /** Drops the jobs that haven't started. Those running finish on their own, or are aborted by their owner. */
  clear() {
    this.waiting = [];
  }

  private next() {
    while (this.running < this.atOnce && this.waiting.length > 0) {
      const job = this.waiting.shift()!;
      this.running++;
      void Promise.resolve()
        .then(job)
        .catch(() => {})
        .finally(() => {
          this.running--;
          this.next();
        });
    }
  }
}
