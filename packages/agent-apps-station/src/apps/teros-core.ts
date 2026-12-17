/**
 * `app.teros.core`: Teros's own data as an Agent App, so other Apps reach it
 * by intent. It gives the agents of a Workspace (`list-agents`) and its tasks
 * and decisions (`list-work`).
 *
 * It reads Teros through the backend's internal API, never the database, and
 * keeps nothing: every call reads Teros as it is now.
 *
 * It is also the replacement of `mca.teros.core` (its line in the move
 * table): the MCA's other tools join it in `relay` mode, and a `list-agents`
 * call that carries a relay id is the MCA's and runs in the MCA. Teros
 * offers the MCA's tools only on the installation the move made.
 *
 * @spec AASTN-REQ-12
 * @spec AASTN-REQ-18
 * @spec AAWORK-REQ-1
 */

import type { AppEntry } from '@agentapps/station';
import { createApp } from '@agentapps/sdk';
import { MCA_RELAY_ID_PREFIX, type McaMove, mcaMoveByAppId } from '@teros/shared';
import { MCAS_DIR, mcaToolsJson, relayCall } from './mca-app';

export const TEROS_CORE_APP_ID = 'app.teros.core';
const VERSION = '0.2.0';

/** Where the backend's internal API is and the token the Station calls it with. */
export interface TerosBackend {
  url: string;
  token: string;
}

interface DirectoryAgent {
  id: string;
  name: string;
  fullName?: string;
  role?: string;
  description?: string;
  avatarUrl?: string;
}

/** Ask the backend's internal API. Throws on any failure, so a tool never answers empty by mistake. */
async function askTeros<T>(
  backend: TerosBackend,
  path: string,
  body: Record<string, unknown>,
  reading: string,
  fetchImpl: typeof fetch,
): Promise<T> {
  const res = await fetchImpl(`${backend.url.replace(/\/$/, '')}/api/agent-apps/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${backend.token}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Teros answered ${res.status} reading ${reading}${detail ? `: ${detail}` : ''}`);
  }
  return (await res.json()) as T;
}

/** The agents of `workspaceId` from the backend; `ids` narrows them. Throws on any failure. */
export async function fetchAgents(
  backend: TerosBackend,
  workspaceId: string,
  ids?: string[],
  fetchImpl: typeof fetch = fetch,
): Promise<DirectoryAgent[]> {
  const body = ids ? { workspaceId, ids } : { workspaceId };
  const answer = await askTeros<{ agents: DirectoryAgent[] }>(backend, 'directory/agents', body, 'the agents', fetchImpl);
  return answer.agents;
}

/** The manifest of `app.teros.core`. */
const manifest = {
  id: TEROS_CORE_APP_ID,
  version: VERSION,
  name: 'Teros Core for apps',
  description: 'Teros data for Agent Apps such as Company OS: the agents of a workspace (names, roles, avatars) and its tasks and decisions. Not the Teros Core app your agents use.',
  category: 'productivity',
  runtime: { transport: 'stdio', command: 'tsx', args: ['src/apps/teros-core.ts'] },
  permissions: {},
} as const;

/** Whether a call is a relayed call of the MCA: Teros sent its relay id as the `requestId`. */
function isRelayed(ctx: { execution?: { requestId?: string } }): boolean {
  return ctx.execution?.requestId?.startsWith(MCA_RELAY_ID_PREFIX) === true;
}

/**
 * The Station's entry of `app.teros.core`, reading through `backend`, with
 * the tools of `mca.teros.core` relayed when the move table has its line.
 *
 * @spec AASTN-REQ-12
 * @spec AASTN-REQ-18
 */
export function terosCoreApp(
  backend: TerosBackend,
  fetchImpl: typeof fetch = fetch,
  options: { move?: McaMove; mcasDir?: string } = {},
): AppEntry {
  const move = 'move' in options ? options.move : mcaMoveByAppId(TEROS_CORE_APP_ID);
  const app = createApp({
    id: manifest.id,
    version: manifest.version,
    name: manifest.name,
    description: manifest.description,
    author: { name: 'Teros', email: 'alice@teros.ai' },
    category: manifest.category,
    runtime: { ...manifest.runtime, args: [...manifest.runtime.args] },
  });

  app.tool('list-agents', {
    description:
      'List the agents of the current workspace (id, name, role, description, avatar URL). Pass ids to get only those.',
    parameters: {
      type: 'object',
      properties: {
        ids: {
          type: 'array',
          items: { type: 'string' },
          maxItems: 500,
          description: 'Only these agent ids',
        },
      },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      sensitive: false,
    },
    handler: async (args: { ids?: unknown }, ctx) => {
      if (move && isRelayed(ctx)) {
        return relayCall(backend, fetchImpl, move, 'list-agents', args as Record<string, unknown>, ctx);
      }
      const workspaceId = ctx.execution.workspaceId;
      if (!workspaceId) throw new Error('list-agents needs a workspace');
      const ids = Array.isArray(args.ids) ? args.ids.filter((i): i is string => typeof i === 'string') : undefined;
      return { agents: await fetchAgents(backend, workspaceId, ids, fetchImpl) };
    },
  });

  app.tool('list-work', {
    description:
      "The current workspace's work as it is now: its open tasks, its open decisions and those in force, and which of them wait for the person looking. Pass closedSince to get also the tasks done or cancelled since then.",
    parameters: {
      type: 'object',
      properties: {
        closedSince: {
          type: 'number',
          description: 'Also the tasks closed since this time (epoch milliseconds), at most 31 days back',
        },
      },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      sensitive: false,
    },
    handler: async (args: { closedSince?: unknown }, ctx) => {
      const { workspaceId, userId, agentId } = ctx.execution;
      if (!workspaceId) throw new Error('list-work needs a workspace');
      const { closedSince } = args;
      if (closedSince !== undefined && typeof closedSince !== 'number') {
        throw new Error('closedSince must be a time in milliseconds');
      }
      // AAWORK-REQ-4: an agent's call has no person looking. Teros opens an
      // agent's Session as nobody, so a call that came by intent has none either.
      const viewer = agentId || userId === 'system' ? undefined : userId;
      return askTeros<Record<string, unknown>>(
        backend,
        'work',
        { workspaceId, ...(viewer ? { userId: viewer } : {}), ...(closedSince === undefined ? {} : { closedSince }) },
        'the work',
        fetchImpl,
      );
    },
  });

  // AASTN-REQ-18: the MCA's tools, as its tools.json gives them, each one
  // relayed to the MCA; the app's own tools stay as they are.
  if (move) {
    type Annotations = Parameters<typeof app.tool>[1]['annotations'];
    const own = new Set(move.ownTools ?? []);
    for (const tool of mcaToolsJson(move.mcaId, options.mcasDir ?? MCAS_DIR)) {
      if (own.has(tool.name)) continue;
      app.tool(tool.name, {
        description: tool.description,
        parameters: tool.parameters,
        annotations: tool.annotations as Annotations,
        handler: async (args: Record<string, unknown>, ctx) =>
          relayCall(backend, fetchImpl, move, tool.name, args, ctx),
      });
    }
  }

  return {
    id: manifest.id,
    version: manifest.version,
    name: manifest.name,
    description: manifest.description,
    factory: app.toFactory(),
    manifest: { ...app.toManifest(), permissions: manifest.permissions },
  };
}
