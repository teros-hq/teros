/**
 * `mcaApp()`: one MCA of the move table (`@teros/shared`, `mca/moved`) served
 * by the Station as its replacement app, under the same tool names.
 *
 * - `handlers`: the app runs the MCA's own handlers (its `TOOL_REGISTRY`).
 * - `relay`: the app lists the MCA's tools from its `tools.json`, and each call
 *   goes back to Teros with the call's relay id (its `requestId`), where the
 *   MCA's own container runs it. The app sends a ticket, never an identity,
 *   and keeps nothing.
 *
 * Either way the agent reads the text the kernel would make of the MCA's
 * answer (`mcaResultText`).
 *
 * @spec AASTN-REQ-17
 * @spec AASTN-REQ-18
 */

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { AppEntry } from '@agentapps/station';
import { createApp } from '@agentapps/sdk';
import type { McaMove } from '@teros/shared';

/** Where the MCAs are: `mcas/` at the repository (or image) root. */
export const MCAS_DIR = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../../mcas');

/** Where the backend's internal API is and the token the Station calls it with. */
export interface RelayBackend {
  url: string;
  token: string;
}

export interface McaAppOptions {
  /** The backend a `relay` app hands its calls to. */
  backend?: RelayBackend;
  /** Overrides `MCAS_DIR`. */
  mcasDir?: string;
  fetchImpl?: typeof fetch;
}

/** One tool as the MCA declares it. */
export interface McaToolDef {
  name: string;
  description: string;
  parameters: { type: 'object'; properties: Record<string, unknown>; required?: string[] };
  annotations?: Record<string, unknown>;
}

/** One tool of an MCA's `TOOL_REGISTRY` (`handlers` mode). */
interface RegistryTool {
  description: string;
  parameters: McaToolDef['parameters'];
  annotations?: Record<string, unknown>;
  handler: (args: Record<string, unknown>, ctx: never) => unknown;
}

/** The path of the relay route on the backend. */
export const MCA_RELAY_PATH = '/api/agent-apps/mca-relay';

/**
 * The text the kernel makes of an MCA handler's result
 * (`mca-manager.tools.ts`, `executeToolViaHttp`): a string as is, `.output`,
 * the MCP `content` texts joined with a newline, nothing as '', anything else
 * as 2-space JSON.
 *
 * @spec AASTN-REQ-18
 */
export function mcaResultText(result: unknown): string {
  if (result === undefined) return '';
  if (typeof result === 'string') return result;
  const r = result as { output?: unknown; content?: unknown } | null;
  if (typeof r?.output === 'string') return r.output;
  if (Array.isArray(r?.content)) {
    return (r.content as Array<{ type?: string; text?: unknown }>)
      .filter((c) => c?.type === 'text' && typeof c.text === 'string')
      .map((c) => c.text as string)
      .join('\n');
  }
  return JSON.stringify(result, null, 2);
}

/** The tools an MCA exposes on `/tools/list`: its `tools.json`, without `_` tools. */
export function mcaToolsJson(mcaId: string, mcasDir = MCAS_DIR): McaToolDef[] {
  const file = JSON.parse(readFileSync(join(mcasDir, mcaId, 'tools.json'), 'utf8')) as {
    tools: Array<{ name: string; description: string; inputSchema?: McaToolDef['parameters']; annotations?: Record<string, unknown> }>;
  };
  return file.tools
    .filter((t) => !t.name.startsWith('_'))
    .map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.inputSchema ?? { type: 'object', properties: {} },
      ...(t.annotations ? { annotations: t.annotations } : {}),
    }));
}

/**
 * The URL of the module of a `handlers` move: its path inside the MCAs
 * directory, so the tree (or the image) needs `mcas/` and not the MCA as an
 * installed package. Read at run time (a computed specifier), so the Station's
 * typecheck does not compile the MCA's sources and their own SDK.
 *
 * @spec AASTN-REQ-18
 */
export function handlersModuleUrl(move: McaMove, mcasDir = MCAS_DIR): string {
  if (!move.handlers) throw new Error(`${move.mcaId}: a handlers move needs its handlers module`);
  return pathToFileURL(join(mcasDir, move.handlers)).href;
}

/**
 * The MCA's own tools with their handlers, in its order, for a `handlers` move.
 */
async function registryTools(move: McaMove, mcasDir: string): Promise<Array<{ name: string; tool: RegistryTool }>> {
  const mod = (await import(handlersModuleUrl(move, mcasDir))) as {
    TOOL_REGISTRY: Array<{ name: string; tool: RegistryTool }>;
  };
  return mod.TOOL_REGISTRY;
}

/** Hand one call back to Teros with its relay id; the MCA's answer text, or a throw on its error. */
export async function relayCall(
  backend: RelayBackend,
  fetchImpl: typeof fetch,
  move: McaMove,
  tool: string,
  args: Record<string, unknown>,
  ctx: { execution?: { requestId?: string }; signal?: AbortSignal },
): Promise<string> {
  const relayId = ctx.execution?.requestId;
  if (!relayId) throw new Error(`${move.appId} runs '${tool}' only for calls that come from Teros`);
  const res = await fetchImpl(`${backend.url.replace(/\/$/, '')}${MCA_RELAY_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${backend.token}` },
    body: JSON.stringify({ relayId, tool, arguments: args }),
    ...(ctx.signal ? { signal: ctx.signal } : {}),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Teros answered ${res.status} relaying '${tool}'${detail ? `: ${detail}` : ''}`);
  }
  const answer = (await res.json()) as { output: string; isError: boolean };
  if (answer.isError) throw new Error(answer.output);
  return answer.output;
}

/**
 * The Station's entry of the replacement of `move.mcaId`.
 *
 * @spec AASTN-REQ-18
 */
export async function mcaApp(move: McaMove, options: McaAppOptions = {}): Promise<AppEntry> {
  const mcasDir = options.mcasDir ?? MCAS_DIR;
  const fetchImpl = options.fetchImpl ?? fetch;
  const mca = JSON.parse(readFileSync(join(mcasDir, move.mcaId, 'manifest.json'), 'utf8')) as {
    name: string;
    version: string;
    description: string;
    category?: string;
  };
  const runtime = { transport: 'stdio', command: 'tsx', args: ['src/apps/mca-app.ts'] };
  const app = createApp({
    id: move.appId,
    version: mca.version,
    name: mca.name,
    description: mca.description,
    author: { name: 'Teros', email: 'alice@teros.ai' },
    category: mca.category ?? 'productivity',
    runtime,
  } as Parameters<typeof createApp>[0]);
  type Annotations = Parameters<typeof app.tool>[1]['annotations'];

  if (move.mode === 'handlers') {
    // The listing is the MCA's tools.json (what the kernel gives the agents);
    // the handlers are the MCA's own.
    const registry = new Map((await registryTools(move, mcasDir)).map(({ name, tool }) => [name, tool]));
    for (const def of mcaToolsJson(move.mcaId, mcasDir)) {
      const tool = registry.get(def.name);
      if (!tool) throw new Error(`${move.mcaId}: '${def.name}' of its tools.json has no handler`);
      app.tool(def.name, {
        description: def.description,
        parameters: def.parameters,
        annotations: def.annotations as Annotations,
        handler: async (args: Record<string, unknown>) => mcaResultText(await tool.handler(args, {} as never)),
      });
    }
  } else {
    const backend = options.backend;
    for (const tool of mcaToolsJson(move.mcaId, mcasDir)) {
      app.tool(tool.name, {
        description: tool.description,
        parameters: tool.parameters,
        annotations: tool.annotations as Annotations,
        handler: async (args: Record<string, unknown>, ctx) => {
          if (!backend) throw new Error(`${move.appId}: no Teros backend to relay '${tool.name}' to`);
          return relayCall(backend, fetchImpl, move, tool.name, args, ctx);
        },
      });
    }
  }

  return {
    id: move.appId,
    version: mca.version,
    name: mca.name,
    description: mca.description,
    factory: app.toFactory(),
    manifest: { ...app.toManifest(), permissions: {} },
  };
}
