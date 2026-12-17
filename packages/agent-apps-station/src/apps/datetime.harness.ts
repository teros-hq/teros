/**
 * Test harness of `app.teros.datetime` (AASTN-REQ-17): one instance of the
 * app, spawned from its factory as the Station does, and the MCA's dispatcher
 * contract answered by it. Importing it swaps the MCA's test dispatcher
 * (`test/unit/_dispatcher.ts`) for this one, so the MCA's own tests run
 * against the app.
 *
 * Every call also goes to the native app (agentapps `app.teros.datetime`, the
 * vendored package, AASTN-REQ-22) and must get the same answer, so the MCA's
 * own tests prove the native app answers what the MCA answers.
 */

import { expect, mock } from 'bun:test';
import { join } from 'node:path';
import type { AppEntry } from '@agentapps/station';
import { mcaMoveOf } from '@teros/shared';
import { DATETIME_MCA_ID, datetimeApp } from './datetime';
import { nativeMcaApp } from './native-app';

export const MCA_DIR = join(import.meta.dir, '../../../../mcas/mca.teros.datetime');
type Json = Record<string, any>;

export const entry = await datetimeApp();
/** The same app from its native package. */
export const nativeEntry = await nativeMcaApp(mcaMoveOf(DATETIME_MCA_ID)!);

/** Send one protocol message to a fresh instance of the app and wait for its answer. */
export function spawnApp(entry: AppEntry) {
  const waiting = new Map<string, (msg: Json) => void>();
  let deliver: (msg: Json) => void = () => {};
  entry.factory({
    send: (msg: unknown) => {
      const m = msg as Json;
      waiting.get(m.id)?.(m);
      waiting.delete(m.id);
    },
    onMessage: (handler: (msg: unknown) => void) => {
      deliver = handler as (msg: Json) => void;
    },
  } as never);
  let n = 0;
  return (msg: Json): Promise<Json> =>
    new Promise((resolve) => {
      const id = `msg_${++n}`;
      waiting.set(id, resolve);
      deliver({ id, version: '2.0', timestamp: new Date().toISOString(), sessionId: 'session_test', ...msg });
    });
}

export const send = spawnApp(entry);
export const sendNative = spawnApp(nativeEntry);

/** A tool call to the app, as the Station sends it. */
export function callTool(tool: string, args: unknown): Promise<Json> {
  return send({ type: 'tool_call', tool, arguments: args ?? {}, context: {} });
}

/** The same call to the native app. */
export function callNative(tool: string, args: unknown): Promise<Json> {
  return sendNative({ type: 'tool_call', tool, arguments: args ?? {}, context: {} });
}

/** What an answer says: success, the result text or the error. */
export function outcome(res: Json): Json {
  return { success: res.success, result: res.result, error: res.error };
}

/** The MCA's dispatcher contract (its stdio shape), answered by the app. */
export async function handleToolCall(name: string, args: unknown) {
  const [res, native] = await Promise.all([callTool(name, args), callNative(name, args)]);
  expect(outcome(native)).toEqual(outcome(res));
  if (res.success === false) {
    const message = res.error?.code === 'TOOL_NOT_FOUND' ? `Tool '${name}' not found` : res.error?.message;
    return { content: [{ type: 'text', text: `Error: ${message}` }], isError: true };
  }
  return { content: [{ type: 'text', text: String(res.result) }] };
}

mock.module(join(MCA_DIR, 'test/unit/_dispatcher.ts'), () => ({ handleToolCall }));
