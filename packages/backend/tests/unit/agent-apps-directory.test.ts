/**
 * The agents directory the Teros Station reads for app.teros.core (AAHOST-REQ-8).
 * Runs against the private test mongod (MONGODB_URI / MONGODB_DATABASE).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test'
import { createServer, type Server } from 'node:http'
import { MongoClient, type Db } from 'mongodb'
import { config } from '../../src/config'
import { createAgentAppsRoutes } from '../../src/routes/agent-apps-routes'

const uri = process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27030'
const dbName = (process.env.MONGODB_DATABASE ?? 'teros_test_muw') + '_aa_directory'
const TOKEN = 'station-token-test'

let client: MongoClient
let db: Db
let server: Server | undefined

beforeAll(async () => {
  client = new MongoClient(uri)
  await client.connect()
  db = client.db(dbName)
  await db.collection('workspaces').insertMany([
    { workspaceId: 'work_a', ownerId: 'user_owner', status: 'active' },
    { workspaceId: 'work_b', ownerId: 'user_other', status: 'active' },
  ])
  await db.collection('agent_cores').insertOne({ coreId: 'core_1', avatarUrl: 'avatars/core.jpg' })
  await db.collection('agents').insertMany([
    { agentId: 'agent_clara', name: 'Clara', fullName: 'Clara Pérez', role: 'CEO', intro: 'Leads', avatarUrl: 'https://cdn.test/clara.png', coreId: 'core_1', workspaceId: 'work_a' },
    { agentId: 'agent_oscar', name: 'Óscar', role: 'COO', coreId: 'core_1', workspaceId: 'work_a' },
    { agentId: 'agent_super', name: 'Iria', coreId: 'core_1', ownerId: 'user_owner', workspaceId: null },
    { agentId: 'agent_far', name: 'Far', coreId: 'core_1', workspaceId: 'work_b' },
  ])
})
afterAll(async () => {
  await db.dropDatabase()
  await client.close()
})
afterEach(() => {
  server?.close()
  server = undefined
})

async function call(body: unknown, token?: string): Promise<{ status: number; body: any }> {
  const routes = createAgentAppsRoutes({ db, bridge: {} as any, announceToken: TOKEN })
  server = createServer(async (req, res) => {
    if (!(await routes(req, res, req.url ?? ''))) {
      res.writeHead(404)
      res.end()
    }
  })
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r))
  const port = (server.address() as { port: number }).port
  const res = await fetch(`http://127.0.0.1:${port}/api/agent-apps/directory/agents`, {
    method: 'POST',
    headers: token ? { authorization: `Bearer ${token}` } : {},
    body: JSON.stringify(body),
  })
  return { status: res.status, body: await res.json() }
}

describe('AAHOST — the agents directory', () => {
  it('[AAHOST-AC-12] lists the agents of the Workspace and its owner\'s superagents, with absolute avatars', async () => {
    const res = await call({ workspaceId: 'work_a' }, TOKEN)
    expect(res.status).toBe(200)
    const byId = Object.fromEntries(res.body.agents.map((a: any) => [a.id, a]))
    expect(Object.keys(byId).sort()).toEqual(['agent_clara', 'agent_oscar', 'agent_super'])
    expect(byId.agent_clara).toEqual({
      id: 'agent_clara',
      name: 'Clara',
      fullName: 'Clara Pérez',
      role: 'CEO',
      description: 'Leads',
      avatarUrl: 'https://cdn.test/clara.png',
    })
    // No own avatar: the core's, made absolute.
    expect(byId.agent_oscar.avatarUrl).toBe(`${config.static.baseUrl}/avatars/core.jpg`)
  })

  it('[AAHOST-AC-12] with ids, only those, and never another Workspace\'s', async () => {
    const res = await call({ workspaceId: 'work_a', ids: ['agent_oscar', 'agent_far'] }, TOKEN)
    expect(res.body.agents.map((a: any) => a.id)).toEqual(['agent_oscar'])
  })

  it('[AAHOST-AC-13] refuses without the Station token, and an unknown Workspace is 404', async () => {
    expect((await call({ workspaceId: 'work_a' })).status).toBe(401)
    expect((await call({ workspaceId: 'work_a' }, 'wrong')).status).toBe(401)
    expect((await call({ workspaceId: 'work_zzz' }, TOKEN)).status).toBe(404)
    expect((await call({}, TOKEN)).status).toBe(400)
  })
})
