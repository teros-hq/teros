/**
 * Runs a program somebody else wrote (an agent, the author of a flow) where it can
 * reach nothing of this process: no `process`, `require`, environment, network or
 * files. All it can do outside is ask the host, by name, through `call`.
 *
 * Each run has an engine of its own in a thread of its own (`worker.ts`), so a loop
 * stops nobody and nothing stays for the next run. (`node:vm` isolates nothing: one
 * function of the host is enough to leave it.)
 *
 * @spec RUNC-REQ-5
 */

import { Worker } from 'node:worker_threads';
import type { FromWorker, ToWorker, WorkerInput } from './messages';

export interface ProgramOptions {
  /** The body of an async function: it may use `await`, and gives its result with `return`. */
  code: string;
  /** Remove the types first. */
  typescript?: boolean;
  /**
   * JavaScript of the host that sets up the globals of the program, from
   * `host(name, args)`, which asks `call`, and `given`.
   */
  prelude: string;
  /** Data for the prelude. Only what JSON keeps of it arrives. */
  given: unknown;
  /** What the program asks for. Its answer, or the message of its error, goes back as JSON. */
  call: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  timeoutMs: number;
  /** One more ends the run. */
  maxCalls?: number;
  /** The others wait their turn. */
  maxCallsAtOnce?: number;
  /** Ends the run. */
  signal?: AbortSignal;
}

export type ProgramResult = { logs: string[] } & (
  | { ok: true; value: unknown }
  | {
      ok: false;
      why: 'error' | 'timeout' | 'calls' | 'stopped';
      message: string;
      /** The name of the error of the program. */
      name?: string;
      /** Where in the program. */
      line?: number;
    }
);

/** The thread runs compiled, except under Bun (the tests), which takes the source. */
const IN_BUN = import.meta.url.endsWith('.ts');
const WORKER = new URL(IN_BUN ? './worker.ts' : './worker.js', import.meta.url);

export function runProgram(options: ProgramOptions): Promise<ProgramResult> {
  const { code, typescript = false, prelude, given, call, timeoutMs, signal } = options;
  const { maxCalls = Number.POSITIVE_INFINITY, maxCallsAtOnce = Number.POSITIVE_INFINITY } = options;
  const logs: string[] = [];
  const input: WorkerInput = {
    code,
    typescript,
    prelude,
    given: JSON.stringify(given),
    deadline: Date.now() + timeoutMs,
  };

  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ ok: false, why: 'stopped', message: 'The run was stopped', logs });
      return;
    }
    const worker = new Worker(WORKER, { workerData: input, env: {}, execArgv: [] });
    let over = false;
    let alive = true;
    let calls = 0;
    let busy = 0;
    const queue: Array<() => void> = [];

    const end = (result: ProgramResult) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      queue.length = 0;
      resolve(result);
      // Bun crashes when a thread ends and `sharp` is loaded: it stays, idle.
      if (IN_BUN) return worker.unref();
      // The thread ends by itself, unless a loop keeps it from hearing this.
      worker.postMessage('end' satisfies ToWorker);
      setTimeout(() => alive && void worker.terminate(), 500).unref();
    };
    const stop = () => end({ ok: false, why: 'stopped', message: 'The run was stopped', logs });
    const late = () =>
      end({ ok: false, why: 'timeout', message: `The run took more than ${timeoutMs}ms`, logs });
    const timer = setTimeout(late, timeoutMs);
    signal?.addEventListener('abort', stop);

    const answer = async (id: number, name: string, args: string) => {
      busy += 1;
      let reply: ToWorker;
      try {
        const value = await call(name, JSON.parse(args) as Record<string, unknown>);
        reply = { id, failed: false, text: JSON.stringify(value ?? null) };
      } catch (err) {
        reply = { id, failed: true, text: err instanceof Error ? err.message : String(err) };
      }
      busy -= 1;
      if (over) return;
      worker.postMessage(reply);
      queue.shift()?.();
    };

    worker.on('message', (message: FromWorker) => {
      if (over) return;
      switch (message.type) {
        case 'log':
          logs.push(message.line);
          return;
        case 'call': {
          calls += 1;
          if (calls > maxCalls) {
            end({ ok: false, why: 'calls', message: `The run made more than ${maxCalls} calls`, logs });
            return;
          }
          const ask = () => void answer(message.id, message.name, message.args);
          if (busy < maxCallsAtOnce) ask();
          else queue.push(ask);
          return;
        }
        case 'done':
          end({ ok: true, value: message.value === undefined ? undefined : JSON.parse(message.value), logs });
          return;
        case 'failed': {
          if (Date.now() >= input.deadline) return late();
          const { type: _, ...error } = message;
          end({ ok: false, why: 'error', ...error, logs });
        }
      }
    });
    worker.on('error', (err) => end({ ok: false, why: 'error', message: err.message, logs }));
    worker.on('exit', () => {
      alive = false;
      end({ ok: false, why: 'error', message: 'The engine stopped', logs });
    });
  });
}
