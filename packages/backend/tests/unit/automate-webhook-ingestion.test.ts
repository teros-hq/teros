/**
 * E2E de ingesta HTTP — POST /api/v1/webhooks/:token.
 *
 * Levanta un servidor HTTP REAL con `createAutomateRoutes` (el mismo wiring
 * que http-server.ts) contra MongoDB real y ejecuta el flujo completo que
 * describe el runbook: curl → 202 → tarea creada → llamada registrada →
 * stats actualizadas. Cubre además los códigos de error (404/409/400) y el
 * upsert por discriminator.
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import http from 'http'
import type { AddressInfo } from 'net'
import crypto from 'crypto'
import { type Db, MongoClient } from 'mongodb'
import { createAutomateRoutes } from '../../src/routes/automate-routes'
import { AutomateModel } from '../../src/models/automate'
import { AutomateRunner } from '../../src/services/automate-runner'

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017'
const DB_NAME = `teros_automate_ingestion_test_${Date.now()}`

const USER_ALICE = 'user_ingestion_test'
const WORKSPACE_A = 'work_ingestion_test'
const PROJECT_A = 'proj_ingestion_test'
const AGENT_A = 'agent_ingestion_test'

let client: MongoClient
let db: Db
let model: AutomateModel
let server: http.Server
let baseUrl: string
let runner: AutomateRunner

function sha256(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex')
}

async function post(path: string, body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
  const text = await res.text()
  return { status: res.status, json: text ? JSON.parse(text) : null }
}

beforeAll(async () => {
  client = new MongoClient(MONGODB_URI, { serverSelectionTimeoutMS: 3000 })
  await client.connect()
  db = client.db(DB_NAME)

  await db.collection('workspaces').insertOne({
    workspaceId: WORKSPACE_A,
    name: 'Ingestion WS',
    ownerId: USER_ALICE,
    status: 'active',
    members: [{ userId: USER_ALICE, role: 'owner' }],
  })
  // The project is a project node of the workspace's Tasks tree (UTTX-REQ-2).
  await db.collection('todo_nodes').insertOne({ nodeId: PROJECT_A, parentId: null, workspaceId: WORKSPACE_A, text: 'Ingestion Project', description: '', instructions: '', completed: false, collapsed: false, position: 0, log: [], createdAt: 1, updatedAt: 1, kind: 'project', context: '', input: null, unarchivedAt: null })
  await db.collection('agents').insertOne({
    agentId: AGENT_A,
    name: 'Ingestion Agent',
    status: 'active',
    workspaceId: WORKSPACE_A,
  })

  model = new AutomateModel(db)
  await model.ensureIndexes()

  runner = new AutomateRunner({
    db,
    model,
    handleScheduledEvent: async () => ({ success: true }),
    actionBridgeManager: null,
  })
  const handleRoutes = createAutomateRoutes({ model, runner, db })

  server = http.createServer((req, res) => {
    void handleRoutes(req, res, req.url ?? '/').then((handled) => {
      // En producción http-server.ts seguiría con el resto de handlers; aquí
      // un no-manejado simplemente responde 404 vacío.
      if (!handled && !res.writableEnded) {
        res.writeHead(404)
        res.end()
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  baseUrl = `http://127.0.0.1:${port}`
})

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
  await db.dropDatabase()
  await client.close()
})

async function createEnabledWebhook(name: string, token: string) {
  return model.createStarter({
    name,
    createdBy: USER_ALICE,
    workspaceId: WORKSPACE_A,
    trigger: {
      type: 'webhook',
      tokenHash: sha256(token),
      callCount: 0,
    },
    action: {
      type: 'create-task',
      projectId: PROJECT_A,
      agentId: AGENT_A,
      targetColumnId: 'pending',
      titleTemplate: '{{title || "Webhook"}}',
      instructionsTemplate: `Automate trigger: ${name}\n\nPayload:\n{{payload}}`,
    },
  })
}

describe('POST /api/v1/webhooks/:token (E2E ingesta)', () => {
  it('token válido → 202, crea tarea con payload e instructions y registra la llamada', async () => {
    const token = crypto.randomBytes(32).toString('hex')
    const starter = await createEnabledWebhook('E2E webhook', token)

    const { status, json } = await post(`/api/v1/webhooks/${token}`, {
      title: 'Incidencia desde GitHub',
      discriminator: 'gh-123',
      data: { repo: 'teros', issue: 42 },
    })

    expect(status).toBe(202)
    expect(json.success).toBe(true)
    expect(json.starterId).toBe(starter.starterId)
    expect(json.createdTask).toBe(true)
    expect(json.taskId).toBeDefined()

    // La tarea es un nodo del árbol, bajo el proyecto, en el estado de la columna, con instructions
    const task = await db.collection('todo_nodes').findOne({ workspaceId: WORKSPACE_A, nodeId: json.taskId })
    expect(task).not.toBeNull()
    expect(task!.text).toBe('Incidencia desde GitHub')
    expect(task!.parentId).toBe(PROJECT_A)
    expect(task!.state).toBe('pending')
    expect(await db.collection('tasks').countDocuments({})).toBe(0)
    expect(task!.instructions).toContain('E2E webhook')
    expect(task!.instructions).toContain('gh-123')
    expect(task!.tags).toContain('automate:webhook')

    // La llamada queda registrada (modal de llamadas) y stats actualizadas
    const call = await db.collection('automate_webhook_calls').findOne({ starterId: starter.starterId })
    expect(call).not.toBeNull()
    expect(call!.taskId).toBe(json.taskId)
    expect(call!.discriminator).toBe('gh-123')

    const updated = await model.getStarterById(starter.starterId)
    expect(updated!.trigger).toMatchObject({ callCount: 1 })
    expect((updated!.trigger as any).lastCallAt).toBeDefined()
  })

  it('discriminator repetido → añade nota a la tarea existente (createdTask: false)', async () => {
    const token = crypto.randomBytes(32).toString('hex')
    await createEnabledWebhook('E2E idempotente', token)

    const first = await post(`/api/v1/webhooks/${token}`, { discriminator: 'disc-e2e', n: 1 })
    expect(first.status).toBe(202)
    expect(first.json.createdTask).toBe(true)

    const second = await post(`/api/v1/webhooks/${token}`, { discriminator: 'disc-e2e', n: 2 })
    expect(second.status).toBe(202)
    expect(second.json.createdTask).toBe(false)
    expect(second.json.taskId).toBe(first.json.taskId)

    // The repeated payload is a log entry of the task node, written by the starter's agent.
    const task = await db.collection('todo_nodes').findOne({ workspaceId: WORKSPACE_A, nodeId: first.json.taskId })
    const notes = task!.log as Array<{ text: string; actor: { kind: string; id?: string } }>
    const note = notes.find((n) => n.text.includes('Webhook payload received'))
    expect(note).toBeDefined()
    expect(note!.actor).toEqual({ kind: 'agent', id: AGENT_A })
  })

  it('token desconocido → 404', async () => {
    const { status, json } = await post(`/api/v1/webhooks/${'a'.repeat(64)}`, { x: 1 })
    expect(status).toBe(404)
    expect(json.error).toBe('NOT_FOUND')
  })

  it('starter desactivado → 409 DISABLED', async () => {
    const token = crypto.randomBytes(32).toString('hex')
    const starter = await createEnabledWebhook('E2E desactivado', token)
    await model.setStarterEnabled(starter.starterId, false)

    const { status, json } = await post(`/api/v1/webhooks/${token}`, { x: 1 })
    expect(status).toBe(409)
    expect(json.error).toBe('DISABLED')
  })

  it('JSON inválido → 400', async () => {
    const token = crypto.randomBytes(32).toString('hex')
    await createEnabledWebhook('E2E bad json', token)

    const { status, json } = await post(`/api/v1/webhooks/${token}`, '{not-json')
    expect(status).toBe(400)
    expect(json.error).toBe('BAD_REQUEST')
  })

  it('GET no coincide (solo POST) → la ruta devuelve false y el servidor responde 404', async () => {
    const res = await fetch(`${baseUrl}/api/v1/webhooks/whatever`, { method: 'GET' })
    expect(res.status).toBe(404)
  })
})
