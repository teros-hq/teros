/**
 * Task HTTP routes on the Tasks tree (UTTX-REQ-1):
 * POST /api/tasks/:id/blocked-by and DELETE /api/tasks/:id/blocked-by/:depId
 * operate on task nodes of `todo_nodes`, including the ones that came from a
 * board (same ids), and never read `tasks`, `boards` or `projects`.
 *
 * Against a real MongoDB (MONGODB_URI, throwaway db).
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { EventEmitter } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { type Db, MongoClient } from 'mongodb'
import { createBoardRoutes } from '../../src/routes/board-routes'
import type { SessionManager } from '../../src/services/session-manager'
import { WorkspaceService } from '../../src/services/workspace-service'

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017'
const DB_NAME = `teros_uttx_routes_test_${Date.now()}`

const WS = 'ws_uttx_routes_1'
const OTHER_WS = 'ws_uttx_routes_2'
const OWNER = 'user_uttx_owner'
const READER = 'user_uttx_reader'
const STRANGER = 'user_uttx_stranger'
const PROJECT = 'proj_uttxroutes00001'
const TASK_A = 'task_aaaaaaaaaaaaaaaa'
const TASK_B = 'task_bbbbbbbbbbbbbbbb'
const TASK_ELSEWHERE = 'task_cccccccccccccccc'

let client: MongoClient
let db: Db
let routes: ReturnType<typeof createBoardRoutes>

const sessions: Record<string, string> = { tok_owner: OWNER, tok_reader: READER, tok_stranger: STRANGER }

async function request(method: string, url: string, token: string | null, body?: unknown): Promise<{ handled: boolean; status: number; json: any }> {
  const req = new EventEmitter() as unknown as IncomingMessage
  ;(req as any).method = method
  ;(req as any).headers = token ? { authorization: `Bearer ${token}` } : {}
  let status = 0
  let raw = ''
  const res = {
    writeHead: (s: number) => { status = s },
    end: (data: string) => { raw = data },
  } as unknown as ServerResponse
  const pending = routes(req, res, url)
  setTimeout(() => {
    if (body !== undefined) (req as unknown as EventEmitter).emit('data', Buffer.from(JSON.stringify(body)))
    ;(req as unknown as EventEmitter).emit('end')
  }, 5)
  const handled = await pending
  return { handled, status, json: raw ? JSON.parse(raw) : null }
}

const task = (nodeId: string, workspaceId: string, parentId: string | null, position: number) => ({
  nodeId, parentId, workspaceId, text: `Task ${nodeId}`, description: '', instructions: '', completed: false, collapsed: false,
  position, log: [], createdAt: 1, updatedAt: 1, kind: 'task', state: 'pending', blockedReason: null, progress: null,
  input: null, output: null, tags: [], dependencies: [], running: false, unarchivedAt: null,
})

beforeAll(async () => {
  client = new MongoClient(MONGODB_URI, { serverSelectionTimeoutMS: 3000 })
  await client.connect()
  db = client.db(DB_NAME)
  routes = createBoardRoutes({
    db,
    workspaceService: new WorkspaceService(db),
    sessionManager: { getSession: async (token: string) => (sessions[token] ? { userId: sessions[token] } : null) } as unknown as SessionManager,
  })
})

afterAll(async () => {
  await db.dropDatabase()
  await client.close()
})

beforeEach(async () => {
  for (const col of ['todo_nodes', 'apps', 'workspaces', 'workspace_members', 'tasks', 'boards', 'projects']) {
    await db.collection(col).deleteMany({})
  }
  await db.collection('workspaces').insertMany([
    { workspaceId: WS, ownerId: OWNER, name: 'WS', status: 'active' },
    { workspaceId: OTHER_WS, ownerId: STRANGER, name: 'Other', status: 'active' },
  ])
  await db.collection('workspace_members').insertOne({ workspaceId: WS, userId: READER, role: 'read', status: 'active' })
  await db.collection('apps').insertMany([
    { appId: 'app_uttx_routes_1', mcaId: 'mca.teros.todo-list', ownerId: WS },
    { appId: 'app_uttx_routes_2', mcaId: 'mca.teros.todo-list', ownerId: OTHER_WS },
  ])
  await db.collection('todo_nodes').insertMany([
    { nodeId: PROJECT, parentId: null, workspaceId: WS, text: 'Project', description: '', instructions: '', completed: false, collapsed: false, position: 0, log: [], createdAt: 1, updatedAt: 1, kind: 'project', context: '', input: null, unarchivedAt: null },
    task(TASK_A, WS, PROJECT, 0),
    task(TASK_B, WS, PROJECT, 1),
    task(TASK_ELSEWHERE, OTHER_WS, null, 0),
  ])
})

const deps = async (nodeId: string) => (await db.collection('todo_nodes').findOne({ workspaceId: WS, nodeId }))!.dependencies

describe('task dependency routes on the Tasks tree (UTTX-REQ-1)', () => {
  it('adds and removes a dependency between two task nodes that kept their board ids', async () => {
    const added = await request('POST', `/api/tasks/${TASK_A}/blocked-by`, 'tok_owner', { dependsOnTaskId: TASK_B })
    expect(added.handled).toBe(true)
    expect(added.status).toBe(200)
    expect(added.json.task.nodeId).toBe(TASK_A)
    expect(added.json.task.state).toBe('pending')
    expect(added.json.task.dependencies).toEqual([TASK_B])
    expect(await deps(TASK_A)).toEqual([TASK_B])
    const node = await db.collection('todo_nodes').findOne({ workspaceId: WS, nodeId: TASK_A })
    expect(node!.log.at(-1).actor).toEqual({ kind: 'user', id: OWNER })

    const removed = await request('DELETE', `/api/tasks/${TASK_A}/blocked-by/${TASK_B}`, 'tok_owner')
    expect(removed.status).toBe(200)
    expect(removed.json.task.dependencies).toEqual([])
    expect(await deps(TASK_A)).toEqual([])
    // Removing it again is a no-op.
    expect((await request('DELETE', `/api/tasks/${TASK_A}/blocked-by/${TASK_B}`, 'tok_owner')).status).toBe(200)

    for (const col of ['tasks', 'boards', 'projects']) expect(await db.collection(col).countDocuments({})).toBe(0)
  })

  it('refuses a cycle with 409 and a blocker that is not a task of the workspace with 422', async () => {
    await request('POST', `/api/tasks/${TASK_A}/blocked-by`, 'tok_owner', { dependsOnTaskId: TASK_B })
    const cycle = await request('POST', `/api/tasks/${TASK_B}/blocked-by`, 'tok_owner', { dependsOnTaskId: TASK_A })
    expect(cycle.status).toBe(409)
    expect(cycle.json.error).toBe('CIRCULAR_DEPENDENCY')

    for (const blocker of [TASK_ELSEWHERE, 'task_missing000000000', PROJECT]) {
      const res = await request('POST', `/api/tasks/${TASK_B}/blocked-by`, 'tok_owner', { dependsOnTaskId: blocker })
      expect(res.status).toBe(422)
      expect(res.json.error).toBe('VALIDATION_ERROR')
    }
    expect(await deps(TASK_B)).toEqual([])
  })

  it('keeps the auth rules: 401 without a session, 400 without a body field, 403 without write access, 404 outside the user\'s workspaces', async () => {
    expect((await request('POST', `/api/tasks/${TASK_A}/blocked-by`, null, { dependsOnTaskId: TASK_B })).status).toBe(401)
    expect((await request('POST', `/api/tasks/${TASK_A}/blocked-by`, 'tok_owner', {})).status).toBe(400)
    expect((await request('POST', `/api/tasks/${TASK_A}/blocked-by`, 'tok_reader', { dependsOnTaskId: TASK_B })).status).toBe(403)
    expect((await request('DELETE', `/api/tasks/${TASK_A}/blocked-by/${TASK_B}`, 'tok_reader')).status).toBe(403)
    // A task of another workspace is indistinguishable from one that does not exist.
    expect((await request('POST', `/api/tasks/${TASK_ELSEWHERE}/blocked-by`, 'tok_owner', { dependsOnTaskId: TASK_B })).status).toBe(404)
    expect((await request('POST', `/api/tasks/${TASK_A}/blocked-by`, 'tok_stranger', { dependsOnTaskId: TASK_B })).status).toBe(404)
    expect((await request('DELETE', `/api/tasks/task_missing000000000/blocked-by/${TASK_B}`, 'tok_owner')).status).toBe(404)
    // A project is not a task.
    expect((await request('POST', `/api/tasks/${PROJECT}/blocked-by`, 'tok_owner', { dependsOnTaskId: TASK_B })).status).toBe(404)
    expect(await deps(TASK_A)).toEqual([])
    expect((await request('GET', '/api/other', 'tok_owner')).handled).toBe(false)
  })
})
