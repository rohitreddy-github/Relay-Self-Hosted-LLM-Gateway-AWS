export type CircuitState = 'closed' | 'open' | 'half_open';

export interface CircuitChange {
  provider: string;
  state: CircuitState;
  reason: string;
  /** When an open circuit lets the next request through, in milliseconds since 1970. */
  retryAt: number | null;
}

/** Permission for one call. Only its first report counts. */
export interface Permit {
  success: () => void;
  failure: (reason: string) => void;
  /** The call says nothing about the provider, for example because the client left. */
  release: () => void;
}

export interface CircuitOptions {
  /** How long a circuit stays open at first. Doubles whenever a trial fails. */
  openMs: number;
  now?: () => number;
  onChange?: (change: CircuitChange) => void;
}

const BUCKET_MS = 3000;
const BUCKETS = 10;
const MIN_REQUESTS = 10;
const MAX_FAILURE_RATE = 0.5;
const MAX_CONSECUTIVE_FAILURES = 5;
const SUCCESSES_TO_CLOSE = 2;
const MAX_OPEN_MS = 120_000;

interface Bucket {
  /** Number of the 3-second slice since 1970. */
  slice: number;
  successes: number;
  failures: number;
}

/**
 * Stops calls to a provider that keeps failing. After a pause, single trial requests find out
 * whether it works again.
 */
export class CircuitBreaker {
  #state: CircuitState = 'closed';
  /** Reports of calls that started before the last change of state are ignored. */
  #generation = 0;
  #buckets: Bucket[] = [];
  #consecutiveFailures = 0;
  #trialRunning = false;
  #trialSuccesses = 0;
  #openMs: number;
  #openedAt = 0;
  readonly #now: () => number;

  constructor(
    readonly provider: string,
    private readonly options: CircuitOptions,
  ) {
    this.#openMs = options.openMs;
    this.#now = options.now ?? Date.now;
  }

  get state(): CircuitState {
    return this.#state;
  }

  get openedAt(): number {
    return this.#openedAt;
  }

  get retryAt(): number | null {
    return this.#state === 'open' ? this.#openedAt + this.#openMs : null;
  }

  /** Whether `acquire` would return a permit. */
  get available(): boolean {
    if (this.#state === 'open') return this.#now() >= this.#openedAt + this.#openMs;
    return this.#state === 'closed' || !this.#trialRunning;
  }

  /** Must be called right before the provider call. Undefined means that it is not allowed. */
  acquire(): Permit | undefined {
    if (!this.available) return undefined;
    if (this.#state === 'open') {
      this.#trialSuccesses = 0;
      this.#change('half_open', 'the pause is over');
    }
    if (this.#state === 'half_open') this.#trialRunning = true;
    return this.#permit({
      success: () => this.#succeed(),
      failure: (reason) => this.#fail(reason),
      release: () => (this.#trialRunning = false),
    });
  }

  /**
   * For when every provider is unavailable. A failure changes nothing, so that such requests do
   * not make the pause longer.
   */
  acquireLastResort(): Permit {
    return this.#permit({
      success: () => {
        if (this.#state !== 'open') return;
        this.#trialSuccesses = 1;
        this.#change('half_open', 'a last-resort request succeeded');
      },
      failure: () => {},
      release: () => {},
    });
  }

  /** Counts an answer that broke off after it had started well. */
  reportInterruption(): void {
    if (this.#state === 'closed') this.#fail('answers broke off');
  }

  /** Opens at once, for problems that a retry cannot solve, such as a wrong key. */
  open(reason: string): void {
    if (this.#state !== 'open') this.#open(reason);
  }

  /** Share of failed calls in the last 30 seconds. */
  get failureRate(): number {
    const { total, failures } = this.#count();
    return total === 0 ? 0 : failures / total;
  }

  #permit(actions: Permit): Permit {
    const generation = this.#generation;
    let used = false;
    const once = (action: () => void) => {
      if (used) return;
      used = true;
      if (generation === this.#generation) action();
    };
    return {
      success: () => once(actions.success),
      failure: (reason) => once(() => actions.failure(reason)),
      release: () => once(actions.release),
    };
  }

  #succeed(): void {
    if (this.#state === 'half_open') {
      this.#trialRunning = false;
      this.#trialSuccesses += 1;
      if (this.#trialSuccesses < SUCCESSES_TO_CLOSE) return;
      this.#openMs = this.options.openMs;
      this.#buckets = [];
      this.#consecutiveFailures = 0;
      this.#change('closed', `${SUCCESSES_TO_CLOSE} trial requests succeeded`);
      return;
    }
    this.#bucket().successes += 1;
    this.#consecutiveFailures = 0;
  }

  #fail(reason: string): void {
    if (this.#state === 'half_open') {
      this.#openMs = Math.min(this.#openMs * 2, MAX_OPEN_MS);
      this.#open(`trial failed: ${reason}`);
      return;
    }
    this.#bucket().failures += 1;
    this.#consecutiveFailures += 1;
    const { total, failures } = this.#count();
    if (this.#consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
      this.#open(`${this.#consecutiveFailures} failures in a row, last: ${reason}`);
    } else if (total >= MIN_REQUESTS && failures / total >= MAX_FAILURE_RATE) {
      this.#open(`${failures} of ${total} requests failed, last: ${reason}`);
    }
  }

  #open(reason: string): void {
    this.#openedAt = this.#now();
    this.#trialRunning = false;
    this.#change('open', reason);
  }

  #change(state: CircuitState, reason: string): void {
    this.#state = state;
    this.#generation += 1;
    this.options.onChange?.({ provider: this.provider, state, reason, retryAt: this.retryAt });
  }

  #bucket(): Bucket {
    const slice = Math.floor(this.#now() / BUCKET_MS);
    const last = this.#buckets.at(-1);
    if (last?.slice === slice) return last;
    const bucket = { slice, successes: 0, failures: 0 };
    this.#buckets = [...this.#buckets, bucket].slice(-BUCKETS);
    return bucket;
  }

  #count(): { total: number; failures: number } {
    const oldest = Math.floor(this.#now() / BUCKET_MS) - BUCKETS + 1;
    const recent = this.#buckets.filter((bucket) => bucket.slice >= oldest);
    const failures = recent.reduce((sum, bucket) => sum + bucket.failures, 0);
    return { failures, total: recent.reduce((sum, bucket) => sum + bucket.successes, failures) };
  }
}
