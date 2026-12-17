/**
 * The agents of a Workspace, for the Teros Station's `app.teros.core`.
 *
 * Read live from the agents collection on every call: an App never keeps a
 * copy, so a changed name or avatar shows everywhere at once.
 *
 * @spec AAHOST-REQ-8
 */

import type { Db } from 'mongodb';
import { buildAvatarUrl } from '../lib/avatar-url';

/** An agent as `app.teros.core` gives it to other Apps. */
export interface DirectoryAgent {
  id: string;
  name: string;
  fullName?: string;
  role?: string;
  description?: string;
  /** Absolute URL, or absent. */
  avatarUrl?: string;
}

/**
 * The agents of `workspaceId`, and the workspace owner's superagents (the
 * same set `resources/workspaces/:id/agents` lists); with `ids`, only those.
 * An agent without its own avatar shows its core's. Unknown workspace: null.
 *
 * @spec AAHOST-REQ-8
 */
export async function listWorkspaceAgents(
  db: Db,
  workspaceId: string,
  ids?: string[],
): Promise<DirectoryAgent[] | null> {
  const workspace = await db.collection('workspaces').findOne({ workspaceId });
  if (!workspace) return null;
  const ownerId = (workspace as { ownerId?: string }).ownerId;
  const scope: Record<string, unknown>[] = [{ workspaceId }];
  if (ownerId) scope.push({ ownerId, workspaceId: { $in: [null, undefined] } });
  const query: Record<string, unknown> = { $or: scope };
  if (ids) query.agentId = { $in: ids };

  const agents = await db.collection('agents').find(query).toArray();
  const coreIds = [...new Set(agents.filter((a) => !a.avatarUrl && a.coreId).map((a) => a.coreId))];
  const cores = coreIds.length
    ? await db.collection('agent_cores').find({ coreId: { $in: coreIds } }).toArray()
    : [];
  const coreAvatar = new Map(cores.map((c) => [c.coreId as string, c.avatarUrl as string | undefined]));

  return agents.map((a) => {
    const stored = (a.avatarUrl as string | undefined) || coreAvatar.get(a.coreId as string);
    const agent: DirectoryAgent = { id: a.agentId as string, name: (a.name as string) ?? a.agentId };
    if (a.fullName) agent.fullName = a.fullName as string;
    if (a.role) agent.role = a.role as string;
    if (a.intro) agent.description = a.intro as string;
    if (stored) agent.avatarUrl = buildAvatarUrl(stored);
    return agent;
  });
}
