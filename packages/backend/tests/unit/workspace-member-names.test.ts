/**
 * WSNAME: the workspace details an app reads (Teros Core `get-workspace`) carry
 * each member's display name and the owner's, so an agent picks a person by
 * name. On 2026-12-10 an agent, seeing ids only, assigned a task meant for
 * "Lectura" to "Lector".
 */
import { describe, expect, it } from 'bun:test'
import { handleWorkspaceGet } from '../../src/routes/mca-resources-handlers'
import { InMemoryDb } from './_in-memory-db'

const W = 'work_1'

function captureRes() {
  const out: { status?: number; body?: any } = {}
  const res: any = {
    writeHead: (status: number) => {
      out.status = status
      return res
    },
    setHeader: () => {},
    end: (body?: string) => {
      out.body = body ? JSON.parse(body) : undefined
    },
  }
  return { res, out }
}

function seed(users: Array<{ userId: string; profile?: Record<string, unknown> }>) {
  const db = new InMemoryDb()
  db.seed('workspaces', [{ workspaceId: W, name: 'Pruebas', ownerId: 'u_owner', status: 'active' }])
  db.seed('workspace_members', [
    { workspaceId: W, userId: 'u_lector', role: 'read', status: 'active', joinedAt: '2026-12-07T20:15:29.843Z' },
    { workspaceId: W, userId: 'u_lectura', role: 'read', status: 'active', joinedAt: '2026-12-10T11:37:07.872Z' },
  ])
  db.seed('users', users)
  return db
}

async function details(db: InMemoryDb) {
  const { res, out } = captureRes()
  await handleWorkspaceGet(res, { userId: 'u_owner' } as any, db as any, W)
  return out
}

describe('workspace details carry the names of the owner and members (WSNAME)', () => {
  it('[WSNAME-AC-1] each member has its name, the owner has ownerName, and the other fields stay', async () => {
    const out = await details(
      seed([
        { userId: 'u_owner', profile: { displayName: 'Tester', email: 'tester@x.test' } },
        { userId: 'u_lector', profile: { displayName: 'Lector', email: 'lector@x.test' } },
        { userId: 'u_lectura', profile: { displayName: 'Lectura', email: 'lectura@x.test' } },
      ]),
    )
    expect(out.status).toBe(200)
    expect(out.body.ownerId).toBe('u_owner')
    expect(out.body.ownerName).toBe('Tester')
    expect(out.body.members).toEqual([
      { userId: 'u_lector', name: 'Lector', role: 'read', joinedAt: '2026-12-07T20:15:29.843Z' },
      { userId: 'u_lectura', name: 'Lectura', role: 'read', joinedAt: '2026-12-10T11:37:07.872Z' },
    ])
  })

  it('[WSNAME-AC-2] a member with no display name and one with no user record get null, and no email appears', async () => {
    const out = await details(
      seed([
        { userId: 'u_owner', profile: { displayName: 'Tester', email: 'tester@x.test' } },
        { userId: 'u_lector', profile: { email: 'lector@x.test' } },
      ]),
    )
    expect(out.status).toBe(200)
    const byId = Object.fromEntries(out.body.members.map((m: any) => [m.userId, m]))
    expect(byId.u_lector.name).toBeNull()
    expect(byId.u_lectura.name).toBeNull()
    expect(JSON.stringify(out.body)).not.toContain('@x.test')
    expect(JSON.stringify(out.body)).not.toContain('"name":"u_')
  })
})
