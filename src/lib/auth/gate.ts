/**
 * Bounded concurrency for work that is expensive and reachable without signing in (password checks).
 *
 * bcrypt is deliberately slow and, in this runtime, runs on the same thread as everything else. Without a limit,
 * a burst of simultaneous sign-in attempts starves the process: database transactions of legitimate users
 * time out while hundreds of hashes are being computed. The gate lets `limit` tasks run at once, queues up to
 * `maxQueue` more in arrival order, and refuses the rest immediately (resolving to `null`) so that
 * an attack costs the attacker more than it costs us.
 */
export class Gate {
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(
    private readonly limit: number,
    private readonly maxQueue: number,
  ) {
    if (limit < 1 || maxQueue < 0) throw new RangeError("Gate needs limit >= 1 and maxQueue >= 0");
  }

  /** Run `task` when a slot is free; `null` means the queue was full and the task was NOT run. */
  async run<T>(task: () => Promise<T>): Promise<T | null> {
    if (this.active >= this.limit) {
      if (this.waiting.length >= this.maxQueue) return null;
      // The slot is handed over directly by release(), so `active` never dips and the queue stays FIFO.
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else {
      this.active++;
    }

    try {
      return await task();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }

  get queued(): number {
    return this.waiting.length;
  }
}
