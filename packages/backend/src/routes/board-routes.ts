/**
 * Task HTTP Routes
 *
 * REST endpoints for task dependency management, on the Tasks tree: a task is
 * a task node of `todo_nodes` and a dependency is the tree's own
 * (mca-actions/todo.ts add-dependency / remove-dependency — same cycle
 * detection, log entries, events and scheduling as every other writer).
 *
 * Endpoints:
 *   POST   /api/tasks/:id/blocked-by        — Add a dependency (taskId depends on depId)
 *   DELETE /api/tasks/:id/blocked-by/:depId — Remove a dependency
 *
 * Auth: Bearer <sessionToken> in Authorization header.
 * The task is looked up in the workspaces the user belongs to; both tasks
 * must be in the same workspace.
 *
 * @spec UTTX-REQ-1
 */

import type { IncomingMessage, ServerResponse } from 'http';
import type { Db } from 'mongodb';
import { McaActionError } from '../mca-actions';
import { todoCapability } from '../mca-actions/todo';
import { findTaskNodeIn } from '../services/tree-task-port';
import type { WorkspaceService } from '../services/workspace-service';
import type { SessionManager } from '../services/session-manager';

const TODO_MCA_ID = 'mca.teros.todo-list';

// ============================================================================
// HELPERS
// ============================================================================

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString();
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

/**
 * Resolve the authenticated userId from the Bearer token.
 * Uses SessionManager.getSession() which validates the token against the DB.
 */
async function resolveUserId(
  req: IncomingMessage,
  sessionManager: SessionManager,
): Promise<string | null> {
  const authHeader = req.headers['authorization'];
  if (!authHeader?.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7);
  const session = await sessionManager.getSession(token);
  return session?.userId ?? null;
}

// ============================================================================
// ROUTE FACTORY
// ============================================================================

export interface BoardRoutesConfig {
  db: Db;
  workspaceService: WorkspaceService;
  sessionManager: SessionManager;
}

/**
 * Create the task HTTP routes handler (the name dates from the board).
 * Returns a function that returns `true` when it handled the request.
 * @spec UTTX-REQ-1
 */
export function createBoardRoutes(cfg: BoardRoutesConfig) {
  const { db, workspaceService, sessionManager } = cfg;

  // Regex patterns for the two endpoints
  const RE_ADD    = /^\/api\/tasks\/([^/]+)\/blocked-by$/;
  const RE_REMOVE = /^\/api\/tasks\/([^/]+)\/blocked-by\/([^/]+)$/;

  /**
   * The task node `taskId` in one of the workspaces the user belongs to, with
   * what a write on it needs: the user's role in its workspace and the
   * workspace's todo-list app (the identity the tree's actions run under).
   * Null when the user can reach no such task.
   * Scope: { workspaceId: { $in: the user's workspaces }, nodeId }.
   */
  async function resolveTask(
    userId: string,
    taskId: string,
  ): Promise<{ role: string | null; appId: string } | null> {
    const workspaceIds = (await workspaceService.listUserWorkspaces(userId)).map((w) => w.workspaceId);
    const node = await findTaskNodeIn(db, workspaceIds, taskId);
    if (!node) return null;
    const app = await db
      .collection<{ appId: string }>('apps')
      .findOne({ mcaId: TODO_MCA_ID, ownerId: node.workspaceId }, { projection: { _id: 0, appId: 1 } });
    if (!app) return null;
    const role = await workspaceService.getUserRole(node.workspaceId, userId);
    return { role, appId: app.appId };
  }

  return async function handleBoardRoutes(
    req: IncomingMessage,
    res: ServerResponse,
    url: string,
  ): Promise<boolean> {
    const basePath = url.indexOf('?') === -1 ? url : url.slice(0, url.indexOf('?'));
    const method = req.method ?? '';

    // -----------------------------------------------------------------------
    // POST /api/tasks/:id/blocked-by — Add dependency
    // -----------------------------------------------------------------------
    const addMatch = RE_ADD.exec(basePath);
    if (addMatch && method === 'POST') {
      const taskId = addMatch[1];

      const userId = await resolveUserId(req, sessionManager);
      if (!userId) {
        sendJson(res, 401, { error: 'Unauthorized', message: 'Valid session token required' });
        return true;
      }

      let body: unknown;
      try {
        body = await readBody(req);
      } catch {
        sendJson(res, 400, { error: 'BAD_REQUEST', message: 'Invalid JSON body' });
        return true;
      }

      const dependsOnTaskId = (body as { dependsOnTaskId?: unknown } | null)?.dependsOnTaskId;
      if (typeof dependsOnTaskId !== 'string' || dependsOnTaskId === '') {
        sendJson(res, 400, {
          error: 'MISSING_FIELDS',
          message: 'dependsOnTaskId is required in the request body',
        });
        return true;
      }

      // Resolve the task node and its workspace for the permission check
      const target = await resolveTask(userId, taskId);
      if (!target) {
        sendJson(res, 404, { error: 'NOT_FOUND', message: `Task ${taskId} not found` });
        return true;
      }
      if (target.role !== 'owner' && target.role !== 'admin' && target.role !== 'write') {
        sendJson(res, 403, { error: 'FORBIDDEN', message: 'Write access required' });
        return true;
      }

      // Delegate to the tree — same-workspace validation + cycle detection
      try {
        const result = (await todoCapability.actions['add-dependency'](
          { mcaId: TODO_MCA_ID, appId: target.appId },
          db,
          { nodeId: taskId, blockerNodeId: dependsOnTaskId, callerUserId: userId },
        )) as { node: unknown };
        sendJson(res, 200, { task: result.node });
      } catch (err) {
        if (err instanceof McaActionError && err.code === 'CIRCULAR_DEPENDENCY') {
          sendJson(res, 409, { error: 'CIRCULAR_DEPENDENCY', message: err.message });
        } else if (err instanceof McaActionError && (err.code === 'NOT_FOUND' || err.code === 'NOT_A_TASK')) {
          sendJson(res, 422, { error: 'VALIDATION_ERROR', message: err.message });
        } else {
          console.error('[BoardRoutes] addDependency error:', err);
          sendJson(res, 500, { error: 'INTERNAL_ERROR', message: 'Internal server error' });
        }
      }
      return true;
    }

    // -----------------------------------------------------------------------
    // DELETE /api/tasks/:id/blocked-by/:depId — Remove dependency
    // -----------------------------------------------------------------------
    const removeMatch = RE_REMOVE.exec(basePath);
    if (removeMatch && method === 'DELETE') {
      const taskId = removeMatch[1];
      const dependsOnTaskId = removeMatch[2];

      const userId = await resolveUserId(req, sessionManager);
      if (!userId) {
        sendJson(res, 401, { error: 'Unauthorized', message: 'Valid session token required' });
        return true;
      }

      // Resolve the task node and its workspace for the permission check
      const target = await resolveTask(userId, taskId);
      if (!target) {
        sendJson(res, 404, { error: 'NOT_FOUND', message: `Task ${taskId} not found` });
        return true;
      }
      if (target.role !== 'owner' && target.role !== 'admin' && target.role !== 'write') {
        sendJson(res, 403, { error: 'FORBIDDEN', message: 'Write access required' });
        return true;
      }

      // Delegate to the tree — idempotent (no-op if the dependency does not exist)
      try {
        const result = (await todoCapability.actions['remove-dependency'](
          { mcaId: TODO_MCA_ID, appId: target.appId },
          db,
          { nodeId: taskId, blockerNodeId: dependsOnTaskId, callerUserId: userId },
        )) as { node: unknown };
        sendJson(res, 200, { task: result.node });
      } catch (err) {
        if (err instanceof McaActionError && err.code === 'NOT_FOUND') {
          sendJson(res, 404, { error: 'NOT_FOUND', message: err.message });
        } else {
          console.error('[BoardRoutes] removeDependency error:', err);
          sendJson(res, 500, { error: 'INTERNAL_ERROR', message: 'Internal server error' });
        }
      }
      return true;
    }

    return false; // Not handled by this router
  };
}
