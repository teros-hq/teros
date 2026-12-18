/**
 * Test harness of `app.teros.guide` (AASTN-REQ-18, `handlers` mode): one
 * instance of the app, spawned from its factory as the Station does. Importing
 * it swaps the MCA's tool modules for ones whose handlers call the app, so the
 * MCA's own tool tests (`test/unit/*.test.ts`) run against the app.
 *
 * The app is built before the swap: it holds the MCA's own handlers.
 *
 * Every call also goes to the native app (agentapps `app.teros.guide`, the
 * vendored package, AASTN-REQ-22) and must get the same answer, so the MCA's
 * own tests prove the native app answers what the MCA answers.
 */

import { expect, mock } from 'bun:test';
import { join } from 'node:path';
import type { AppEntry } from '@agentapps/station';
import { mcaMoveOf } from '@teros/shared';
import { mcaApp } from './mca-app';
import { nativeMcaApp } from './native-app';

export const GUIDE_MCA_ID = 'mca.teros.guide';
export const GUIDE_APP_ID = 'app.teros.guide';
export const MCA_DIR = join(import.meta.dir, '../../../../mcas/mca.teros.guide');
type Json = Record<string, any>;

const move = mcaMoveOf(GUIDE_MCA_ID);
if (!move) throw new Error(`${GUIDE_MCA_ID} is not in the move table`);
export const entry = await mcaApp(move);
/** The same app from its native package. */
export const nativeEntry = await nativeMcaApp(move);

function spawnApp(entry: AppEntry) {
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

/**
 * The MCA handler contract, answered by the app: the data the handler returns
 * (the app answers the kernel's text of it, 2-space JSON), or a throw with the
 * error the app reports.
 */
function viaApp(tool: string) {
  return async (args: unknown) => {
    const [res, native] = await Promise.all([callTool(tool, args), callNative(tool, args)]);
    expect(outcome(native)).toEqual(outcome(res));
    if (res.success === false) throw new Error(res.error?.message ?? `${tool} failed`);
    try {
      return JSON.parse(String(res.result));
    } catch {
      return res.result;
    }
  };
}

const TOOL_MODULES: Array<[file: string, exportName: string, tool: string]> = [
  ['src/tools/health-check.ts', 'healthCheck', '-health-check'],
  ['src/tools/list-topics.ts', 'listGuideTopics', 'list-guide-topics'],
  ['src/tools/search-guide.ts', 'searchGuide', 'search-guide'],
  ['src/tools/get-section.ts', 'getGuideSection', 'get-guide-section'],
];

for (const [file, exportName, tool] of TOOL_MODULES) {
  const path = join(MCA_DIR, file);
  const original = (await import(path)) as Json;
  const swapped = { ...original, [exportName]: { ...original[exportName], handler: viaApp(tool) } };
  mock.module(path, () => swapped);
}
