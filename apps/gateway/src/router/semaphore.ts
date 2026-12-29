interface Waiter {
  start: () => void;
}

/** Limits how many calls to one provider run at the same time. Others wait in line. */
export class Semaphore {
  #running = 0;
  readonly #waiting = new Set<Waiter>();

  get running(): number {
    return this.#running;
  }

  /**
   * Resolves with a function that frees the slot, or with undefined if none became free in
   * time. Rejects when the signal is aborted.
   */
  async acquire(
    limit: number,
    waitMs: number,
    signal: AbortSignal,
  ): Promise<(() => void) | undefined> {
    signal.throwIfAborted();
    if (this.#running < limit) {
      this.#running += 1;
      return this.#releaser();
    }
    return new Promise((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        this.#waiting.delete(waiter);
      };
      // Takes over the slot of the call that has just ended, so the count stays the same.
      const waiter: Waiter = {
        start: () => {
          finish();
          resolve(this.#releaser());
        },
      };
      const abort = () => {
        finish();
        reject(signal.reason as Error);
      };
      const timer = setTimeout(() => {
        finish();
        resolve(undefined);
      }, waitMs);
      signal.addEventListener('abort', abort, { once: true });
      this.#waiting.add(waiter);
    });
  }

  #releaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const [next] = this.#waiting;
      if (next) next.start();
      else this.#running -= 1;
    };
  }
}
