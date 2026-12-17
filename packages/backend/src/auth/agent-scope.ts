/**
 * Which workspaces a tool call may reach (docs/specs/agents/agent-workspace-scope.md).
 *
 * An agent of a workspace reaches that workspace and no other. A superagent (no
 * `workspaceId`) reaches every workspace of the person it works for. The caller
 * comes from the call grant the backend issued for the tool call, never from what
 * the app sends. A call with no agent is confined to the app's workspace.
 */

import type { Db } from 'mongodb';
import { COLLECTIONS, collection } from '../db';

export interface AgentScope {
  /** The person the call works for. */
  userId: string;
  agentId?: string;
  /** The only workspace the call reaches; null for a superagent: any of `userId`'s. */
  onlyWorkspaceId: string | null;
}

export interface ScopeCaller {
  userId: string;
  agentId?: string;
  /** Workspace of the app that makes the call. */
  appWorkspaceId?: string;
}

export class AgentScopeError extends Error {
  readonly code = 'OTHER_WORKSPACE';
  constructor(what: string) {
    super(`${what} Only a superagent can work in another workspace.`);
    this.name = 'AgentScopeError';
  }
}

/** @spec AWSCOPE-REQ-1 */
export async function resolveAgentScope(db: Db, caller: ScopeCaller): Promise<AgentScope> {
  const { userId, agentId, appWorkspaceId } = caller;
  if (agentId) {
    const agent = await collection(db, COLLECTIONS.agents)
      .findOne({ agentId }, { projection: { _id: 0, workspaceId: 1 } });
    if (!agent) throw new Error(`Access denied: agent ${agentId} not found.`);
    return { userId, agentId, onlyWorkspaceId: (agent.workspaceId as string | undefined) || null };
  }
  if (!appWorkspaceId) throw new Error('Access denied: the call has no agent and its app has no workspace.');
  return { userId, onlyWorkspaceId: appWorkspaceId };
}

/**
 * Throws when `workspaceId` is outside the scope. `what` names the thing for the agent.
 * @spec AWSCOPE-REQ-1
 */
export function assertInScope(scope: AgentScope, workspaceId: unknown, what: string): void {
  if (scope.onlyWorkspaceId !== null && workspaceId !== scope.onlyWorkspaceId) {
    throw new AgentScopeError(`Access denied: ${what} is not in this agent's workspace.`);
  }
}

interface ResourceCall {
  resource: string;
  id?: string;
  subResource?: string;
  subId?: string;
}

/**
 * Confines a Teros Core call (`/resources/*`) and returns the body to run it with.
 * Every agent, app, skill and workspace it names must be in the agent's workspace,
 * and where the call may leave the workspace out, the agent's is filled in. A
 * resource this function does not know is refused, so a new one is confined or fails.
 * A superagent's call passes as it came; the handlers check the person's access.
 * @spec AWSCOPE-REQ-3
 */
export async function scopeResourceCall(
  db: Db,
  scope: AgentScope,
  call: ResourceCall,
  body: Record<string, any>,
): Promise<Record<string, any>> {
  const only = scope.onlyWorkspaceId;
  if (only === null) return body;
  const { resource, id, subResource, subId } = call;

  const agent = async (value: unknown) => {
    const agentId = String(value);
    const doc = await collection(db, COLLECTIONS.agents).findOne({ agentId }, { projection: { _id: 0, workspaceId: 1 } });
    assertInScope(scope, doc?.workspaceId, `agent ${agentId}`);
  };
  const app = async (value: unknown) => {
    const appId = String(value);
    const doc = await collection(db, COLLECTIONS.apps).findOne({ appId }, { projection: { _id: 0, ownerId: 1 } });
    assertInScope(scope, doc?.ownerId, `app ${appId}`);
  };
  const skill = async (value: unknown) => {
    const skillId = String(value);
    const doc = await collection(db, COLLECTIONS.skills).findOne({ skillId }, { projection: { _id: 0, workspaceId: 1 } });
    assertInScope(scope, doc?.workspaceId, `skill ${skillId}`);
  };
  /** The body with the agent's workspace when it names none; another one, or null, is refused. */
  const inWorkspace = (field: 'workspaceId' | 'ownerId') => {
    if (body[field] !== undefined) assertInScope(scope, body[field], `workspace ${String(body[field])}`);
    return { ...body, [field]: only };
  };

  switch (resource) {
    case 'agents':
      if (!id) return inWorkspace('workspaceId');
      await agent(id);
      return body;
    case 'workspaces':
      if (id) assertInScope(scope, id, `workspace ${id}`);
      else if (body.action === 'create') throw new AgentScopeError('Access denied: creating a workspace.');
      return body;
    case 'apps':
      if (!id) return inWorkspace('ownerId');
      await app(id);
      if (body.sourceAppId !== undefined) await app(body.sourceAppId);
      return body;
    case 'access':
      await agent(id ?? body.agentId);
      await app(id ? subResource : body.appId);
      return body;
    case 'skills':
      if (!id) return inWorkspace('workspaceId');
      if (id === 'access') {
        await agent(subResource ?? body.agentId);
        await skill(subResource ? subId : body.skillId);
      } else if (id === 'agent') {
        await agent(subResource);
      } else {
        await skill(id);
      }
      return body;
    case 'catalog':
    case 'providers':
      // The catalog is the same for everyone, and providers are the person's.
      return body;
    default:
      throw new Error(`Access denied: ${resource} has no workspace rule (auth/agent-scope.ts).`);
  }
}
