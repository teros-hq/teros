/**
 * The ws and core lines of the move table (AASTN-REQ-18): automate,
 * conversations, messaging and feedback as `relay` apps, and mca.teros.core's
 * tools joining `app.teros.core`, whose own `list-agents` keeps working.
 */

import { describe, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MCA_MOVES, mcaMoveOf, reportedAppMcaId, reportedMcaId } from '@teros/shared';
import { MCA_RELAY_PATH, MCAS_DIR, mcaApp } from './mca-app';
import { TEROS_CORE_APP_ID, terosCoreApp } from './teros-core';

type Json = Record<string, any>;

const WS_IDS = ['mca.teros.automate', 'mca.teros.conversations', 'mca.teros.messaging', 'mca.teros.feedback'];
const CORE = 'mca.teros.core';

/** One instance of an app entry, spawned from its factory as the Station does. */
function spawn(entry: { factory: (t: never) => unknown }) {
  const waiting = new Map<string, (m: Json) => void>();
  let deliver: (m: Json) => void = () => {};
  entry.factory({
    send: (msg: unknown) => {
      const m = msg as Json;
      waiting.get(m.id)?.(m);
      waiting.delete(m.id);
    },
    onMessage: (h: (m: unknown) => void) => {
      deliver = h as (m: Json) => void;
    },
  } as never);
  let n = 0;
  return (msg: Json): Promise<Json> =>
    new Promise((resolve) => {
      const id = `m_${++n}`;
      waiting.set(id, resolve);
      deliver({ id, version: '2.0', timestamp: new Date().toISOString(), sessionId: 's_test', ...msg });
    });
}

function toolsJson(mcaId: string): Json[] {
  return (JSON.parse(readFileSync(join(MCAS_DIR, mcaId, 'tools.json'), 'utf8')).tools as Json[]).filter(
    (t) => !t.name.startsWith('_'),
  );
}

function expectSame(listed: Json, declared: Json) {
  expect(listed.description).toBe(declared.description);
  expect(listed.parameters).toEqual(declared.inputSchema);
  expect(listed.annotations).toEqual(declared.annotations);
}

/** A stand-in backend: records every request and answers by path. */
function fakeBackend() {
  const seen: Array<{ url: string; auth: string | null; body: Json }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    seen.push({ url, auth: new Headers(init.headers).get('authorization'), body });
    if (url.endsWith(MCA_RELAY_PATH)) return Response.json({ output: `mca:${body.tool}`, isError: false });
    return Response.json({ agents: [{ id: 'agent_clara', name: 'Clara' }] });
  }) as unknown as typeof fetch;
  return { seen, fetchImpl, backend: { url: 'http://teros.test', token: 'tok' } };
}

function call(send: (m: Json) => Promise<Json>, tool: string, requestId?: string) {
  return send({
    type: 'tool_call',
    tool,
    arguments: {},
    context: { userId: 'user_a', workspaceId: 'work_a', installationId: 'app_x', ...(requestId ? { requestId } : {}) },
  });
}

describe('AASTN-REQ-18 — the ws family', () => {
  it('[AASTN-AC-32] automate, conversations, messaging and feedback are relay lines to their app.teros ids', () => {
    for (const id of WS_IDS) {
      expect(mcaMoveOf(id)).toEqual({ mcaId: id, appId: id.replace(/^mca\./, 'app.'), mode: 'relay' });
      expect(reportedMcaId(id.replace(/^mca\./, 'app.'))).toBe(id);
    }
  });

  it('[AASTN-AC-32] each app lists exactly its MCA tools.json, and a call relays under the MCA tool name', async () => {
    for (const id of WS_IDS.filter((i) => existsSync(join(MCAS_DIR, i, 'tools.json')))) {
      const { seen, fetchImpl, backend } = fakeBackend();
      const send = spawn(await mcaApp(mcaMoveOf(id)!, { backend, fetchImpl }));
      const listed = (await send({ type: 'list_tools' })).tools as Json[];
      const declared = toolsJson(id);
      expect(listed.map((t) => t.name)).toEqual(declared.map((t) => t.name));
      for (const t of listed) expectSame(t, declared.find((d) => d.name === t.name)!);

      const tool = declared[declared.length - 1].name;
      const answer = await call(send, tool, 'relay_ws');
      expect(answer.success).toBe(true);
      expect(answer.result).toBe(`mca:${tool}`);
      expect(seen).toEqual([
        { url: `http://teros.test${MCA_RELAY_PATH}`, auth: 'Bearer tok', body: { relayId: 'relay_ws', tool, arguments: {} } },
      ]);
    }
  });
});

describe('AASTN-REQ-18 — mca.teros.core joins app.teros.core', () => {
  it('[AASTN-AC-32] its line moves it to app.teros.core, which keeps its own tools and reports itself', () => {
    expect(mcaMoveOf(CORE)).toEqual({ mcaId: CORE, appId: TEROS_CORE_APP_ID, mode: 'relay', ownTools: ['list-agents', 'list-work'] });
    expect(reportedMcaId(TEROS_CORE_APP_ID)).toBe(TEROS_CORE_APP_ID);
    expect(reportedAppMcaId({ mcaId: TEROS_CORE_APP_ID })).toBe(TEROS_CORE_APP_ID);
    expect(reportedAppMcaId({ mcaId: TEROS_CORE_APP_ID, movedFrom: CORE })).toBe(CORE);
  });

  it('[AASTN-AC-32] the app lists its own tools and every other tool of the MCA tools.json as it is', async () => {
    const { fetchImpl, backend } = fakeBackend();
    const listed = (await spawn(terosCoreApp(backend, fetchImpl))({ type: 'list_tools' })).tools as Json[];
    const declared = toolsJson(CORE);
    expect(declared).toHaveLength(45);
    expect(listed.map((t) => t.name).sort()).toEqual([...declared.map((t) => t.name), 'list-work'].sort());
    for (const t of listed.filter((x) => x.name !== 'list-agents' && x.name !== 'list-work')) {
      expectSame(t, declared.find((d) => d.name === t.name)!);
    }
    const own = listed.find((t) => t.name === 'list-agents')!;
    expect(Object.keys(own.parameters.properties)).toEqual(['ids']);
  });

  it('[AASTN-AC-32] without the line, app.teros.core has its own tools alone', async () => {
    const { fetchImpl, backend } = fakeBackend();
    const listed = (await spawn(terosCoreApp(backend, fetchImpl, { move: undefined }))({ type: 'list_tools' }))
      .tools as Json[];
    expect(listed.map((t) => t.name)).toEqual(['list-agents', 'list-work']);
  });

  it('[AASTN-AC-33] list-agents reads the directory unless the call carries a relay id; then it runs in the MCA', async () => {
    const { seen, fetchImpl, backend } = fakeBackend();
    const send = spawn(terosCoreApp(backend, fetchImpl));

    const own = await call(send, 'list-agents', 'req-1');
    expect(own.success).toBe(true);
    expect(seen.map((s) => s.url)).toEqual(['http://teros.test/api/agent-apps/directory/agents']);
    expect(seen[0].body).toEqual({ workspaceId: 'work_a' });

    seen.length = 0;
    const relayed = await call(send, 'list-agents', 'relay_abc');
    expect(relayed.result).toBe('mca:list-agents');
    expect(seen).toEqual([
      { url: `http://teros.test${MCA_RELAY_PATH}`, auth: 'Bearer tok', body: { relayId: 'relay_abc', tool: 'list-agents', arguments: {} } },
    ]);
  });

  it('[AASTN-AC-33] the MCA tools relay with the relay id, and nothing runs without one', async () => {
    const { seen, fetchImpl, backend } = fakeBackend();
    const send = spawn(terosCoreApp(backend, fetchImpl));
    const answer = await call(send, 'create-agent', 'relay_xyz');
    expect(answer.result).toBe('mca:create-agent');
    expect(seen[0].body).toEqual({ relayId: 'relay_xyz', tool: 'create-agent', arguments: {} });

    seen.length = 0;
    const refused = await call(send, 'create-agent');
    expect(refused.success).toBe(false);
    expect(seen).toEqual([]);
  });

  it('[AASTN-AC-32] the Station builds no second app.teros.core from the table', () => {
    const built = MCA_MOVES.filter((m) => !m.ownTools).map((m) => m.appId);
    expect(built).not.toContain(TEROS_CORE_APP_ID);
    expect(built).toEqual(expect.arrayContaining(WS_IDS.map((id) => id.replace(/^mca\./, 'app.'))));
  });
});
