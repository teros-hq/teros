/**
 * The thread of one program (see `run-program.ts`): it builds the engine, runs
 * the program and talks with the host by messages. It never outlives its run.
 *
 * Inside the thread, the program is in QuickJS compiled to WebAssembly. It shares
 * no object with Node: only text goes in and out of the engine. Never hand the
 * engine anything else, because one object of the host is enough to leave it.
 */

import { parentPort, workerData } from 'node:worker_threads';
import variant from '@jitl/quickjs-wasmfile-release-sync';
import { newQuickJSWASMModuleFromVariant, type QuickJSDeferredPromise } from 'quickjs-emscripten-core';
import { transform } from 'sucrase';
import type { FromWorker, ToWorker, WorkerInput } from './messages';

const MEMORY_LIMIT_BYTES = 128 * 1024 * 1024;
/** A loop that only writes to the log must not fill the memory of the host. */
const MAX_LOG_CHARS = 100_000;
const FILE = 'program.js';

/** `console`, and `host(name, args)` and `given` for the prelude of the caller. */
const BASE = (prelude: string) => `(() => {
  const call = globalThis.__call, write = globalThis.__log, given = JSON.parse(globalThis.__given);
  delete globalThis.__call; delete globalThis.__log; delete globalThis.__given;
  const text = (value) => {
    if (typeof value === 'string') return value;
    if (value === undefined) return 'undefined';
    if (value instanceof Error) return value.name + ': ' + value.message;
    try { return JSON.stringify(value) ?? String(value); } catch { return String(value); }
  };
  const logger = (prefix) => (...args) => { write(prefix + args.map(text).join(' ')); };
  globalThis.console = {
    log: logger(''), info: logger(''), warn: logger('[WARN] '), error: logger('[ERROR] '),
  };
  const host = async (name, args) => JSON.parse(await call(name, JSON.stringify(args ?? {}) ?? '{}'));
  ((host, given) => {${prelude}
  })(host, given);
})()`;

const port = parentPort;
if (!port) throw new Error('The code engine runs in a worker');
// Heard from the start, whatever the run is doing: without a port the thread ends.
port.on('message', (message: ToWorker) => {
  if (message === 'end') port.close();
});
const tell = (message: FromWorker) => port.postMessage(message);

/** The first line is the one that wraps the program. */
function lineOf(stack: unknown): number | undefined {
  const line = Number(new RegExp(`${FILE}:(\\d+)`).exec(String(stack ?? ''))?.[1]) - 1;
  return line > 0 ? line : undefined;
}

async function run(input: WorkerInput): Promise<void> {
  let code = `(async () => {\n${input.code}\n})().then((value) => JSON.stringify(value))`;
  if (input.typescript) {
    try {
      code = transform(code, { transforms: ['typescript'], disableESTransforms: true }).code;
    } catch (err) {
      const said = err instanceof Error ? err.message : String(err);
      const [, what = said, line] = /^(?:Error parsing [^:]*: )?(.*?)(?: \((\d+):\d+\))?$/s.exec(said) ?? [];
      tell({ type: 'failed', name: 'SyntaxError', message: what, line: line ? Number(line) - 1 : undefined });
      return;
    }
  }

  const engine = await newQuickJSWASMModuleFromVariant(variant);
  const runtime = engine.newRuntime();
  runtime.setMemoryLimit(MEMORY_LIMIT_BYTES);
  runtime.setInterruptHandler(() => Date.now() > input.deadline);
  const context = runtime.newContext();

  const waiting = new Map<number, QuickJSDeferredPromise>();
  let calls = 0;
  let logged = 0;

  const callFn = context.newFunction('__call', (name, args) => {
    const call = context.newPromise();
    const id = ++calls;
    waiting.set(id, call);
    tell({ type: 'call', id, name: context.getString(name), args: context.getString(args) });
    return call.handle;
  });
  const logFn = context.newFunction('__log', (handle) => {
    if (logged >= MAX_LOG_CHARS) return;
    const line = context.getString(handle).slice(0, MAX_LOG_CHARS - logged);
    logged += line.length;
    tell({ type: 'log', line: logged >= MAX_LOG_CHARS ? `${line} [the log is full]` : line });
  });
  const given = context.newString(input.given);
  context.setProp(context.global, '__call', callFn);
  context.setProp(context.global, '__log', logFn);
  context.setProp(context.global, '__given', given);
  for (const handle of [callFn, logFn, given]) handle.dispose();

  port!.on('message', (message: ToWorker) => {
    if (message === 'end') return;
    const { id, failed, text } = message;
    const call = waiting.get(id);
    if (!call) return;
    waiting.delete(id);
    const value = failed ? context.newError(text) : context.newString(text);
    if (failed) call.reject(value);
    else call.resolve(value);
    value.dispose();
    call.dispose();
    runtime.executePendingJobs().dispose();
  });

  try {
    context.unwrapResult(context.evalCode(BASE(input.prelude), 'prelude.js')).dispose();
    // The value is turned into text in there: no object of the program comes out.
    const promise = context.unwrapResult(context.evalCode(code, FILE));
    const settled = context.resolvePromise(promise);
    runtime.executePendingJobs().dispose();
    const value = context.unwrapResult(await settled);
    tell({ type: 'done', value: context.typeof(value) === 'string' ? context.getString(value) : undefined });
  } catch (err) {
    const cause = (err as { cause?: { name?: string; stack?: string } } | undefined)?.cause;
    tell({
      type: 'failed',
      name: cause?.name,
      message: err instanceof Error ? err.message : String(err),
      line: lineOf(cause?.stack),
    });
  }
}

void run(workerData as WorkerInput);
