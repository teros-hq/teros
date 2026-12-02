import { createHash, randomBytes } from 'crypto';

/**
 * IdGenerator — ID generation injection for deterministic tests.
 *
 * Generates the `<hex16>` body of an id shaped `<prefix>_<hex16>`. In
 * production `RandomIdGenerator` (`crypto.randomBytes`). In deterministic tests
 * `SeededIdGenerator` produces a reproducible sequence.
 *
 * Makes deterministic the IDs that end up inside the input hashed by the
 * LLM replay — in practice the `channelId` of the `[Current Context]`. The
 * rest of the system IDs stay random unless the deterministic generator is
 * injected (test mode only). TER-563.
 */
export interface IdGenerator {
  /** 16 lowercase hex characters (8 bytes of entropy). */
  hex16(): string;
  /** Derives a generator with its own sequence for a sub-domain (e.g. 'ch',
   *  'msg'). For the random generator it is a no-op (returns itself). */
  fork(namespace: string): IdGenerator;
}

/** Production generator: cryptographically random. */
export class RandomIdGenerator implements IdGenerator {
  hex16(): string {
    return randomBytes(8).toString('hex');
  }
  fork(): IdGenerator {
    return this;
  }
}

/**
 * Deterministic generator with namespaces. It is NOT a global counter: each
 * namespace carries its own sequence, so the n-th id of a
 * namespace is always the same, without coupling to how many ids from OTHER
 * namespaces were requested before. `fork(ns)` derives an isolated generator for a
 * sub-domain (e.g. one per prefix: 'ch', 'msg').
 *
 * The value is `sha256(seed:namespace:n).slice(0,16)` — stable across processes
 * for the same `(seed, namespace, n)` and, inside a namespace, monotonic and
 * collision-free.
 */
export class SeededIdGenerator implements IdGenerator {
  private counter = 0;

  constructor(
    private readonly seed: string,
    private readonly namespace = 'default',
  ) {}

  hex16(): string {
    const n = this.counter++;
    return createHash('sha256')
      .update(`${this.seed}:${this.namespace}:${n}`)
      .digest('hex')
      .slice(0, 16);
  }

  /** Derives a generator with its own sequence for a sub-domain. */
  fork(namespace: string): SeededIdGenerator {
    return new SeededIdGenerator(this.seed, namespace);
  }
}
