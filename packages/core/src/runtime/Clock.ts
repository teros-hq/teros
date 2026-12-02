/**
 * Clock — time injection to make the tests deterministic.
 *
 * In production `SystemClock` (`Date.now()`). In deterministic tests
 * `FixedClock` freezes (or advances in a controlled way) the instant.
 *
 * Purposefully MINIMAL surface: only `now(): number`. The only point that
 * needs a deterministic time is the `[Current Context]` timestamp that
 * the prompt injects as a message hashed by the replay (TurnDriver). It is NOT a
 * backend global clock — the rest of the system keeps using the real
 * `Date.now()` (message timestamps, TTLs, throttles). TER-563.
 */
export interface Clock {
  /** Epoch in milliseconds, mirroring `Date.now()`. */
  now(): number;
}

/** Production clock: the real system clock. */
export class SystemClock implements Clock {
  now(): number {
    return Date.now();
  }
}

/**
 * Deterministic clock for replay/record. Frozen by default (`stepMs = 0`);
 * with `stepMs > 0` it advances monotonically per call. For the `[Current
 * Context]` hash a fixed instant is what matters (stepMs = 0).
 */
export class FixedClock implements Clock {
  private current: number;

  constructor(
    epochMs: number,
    private readonly stepMs = 0,
  ) {
    this.current = epochMs;
  }

  now(): number {
    const t = this.current;
    this.current += this.stepMs;
    return t;
  }
}
