/**
 * Out-of-band user notices for the current turn.
 *
 * WHY: a notice that travels as text inside the model prompt only reaches the
 * user if the model chooses to repeat it. This context lets low-level code
 * (e.g. ImagePipeline dropping an image) tell the USER directly, through the
 * stream publisher, without threading a sink through every adapter signature.
 * TurnDriver.runTurn installs the sink; outside a turn `emitUserNotice`
 * returns false and the caller still logs.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { log } from '../logger';

export interface UserNotice {
  level: 'warning' | 'error';
  /** Stable machine code, e.g. 'vision_model_not_in_catalog'. */
  code: string;
  /** Plain-language text shown to the user. */
  text: string;
}

export type UserNoticeSink = (notice: UserNotice) => void;

const store = new AsyncLocalStorage<UserNoticeSink>();

export function runWithNoticeSink<T>(sink: UserNoticeSink, fn: () => T): T {
  return store.run(sink, fn);
}

/** Returns true when a sink received the notice. */
export function emitUserNotice(notice: UserNotice): boolean {
  const sink = store.getStore();
  if (!sink) return false;
  try {
    sink(notice);
    return true;
  } catch (error: any) {
    // A failing sink means the user did NOT get the notice: say so loudly.
    log.error('NoticeContext', 'User notice sink threw; notice not delivered', undefined, {
      code: notice.code,
      text: notice.text,
      reason: error?.message ?? String(error),
    });
    return false;
  }
}
