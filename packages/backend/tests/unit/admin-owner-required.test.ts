/**
 * Admin creates name an owner (SYSOWN). A missing ownerId is a validation
 * error. The server does not store `system`.
 */

import { describe, expect, it, mock } from 'bun:test'
import type { WsHandlerContext } from '@teros/shared'
import { createAppsCreateHandler } from '../../src/handlers/domains/admin-api/apps'
import { createAgentsCreateHandler } from '../../src/handlers/domains/admin-api/agents'
import {
  createWorkspacesCreateHandler,
  createWorkspacesMembersAddHandler,
  createWorkspacesMembersRemoveHandler,
  createWorkspacesMembersUpdateHandler,
  createWorkspacesUpdateHandler,
} from '../../src/handlers/domains/admin-api/workspaces'
import { OWNER_ID_REQUIRED } from '../../src/handlers/domains/admin-api/require-owner'

const ADMIN = 'user_admin'
const OWNER = 'user_owner'
const ctx = (userId: string): WsHandlerContext =>
  ({ userId, sessionId: 's', connectionId: 'c' }) as WsHandlerContext

function adminDb(extra: Record<string, Record<string, unknown>> = {}) {
  const inserted: unknown[] = []
  return {
    inserted,
    db: {
      collection(name: string) {
        if (name === 'users') {
          return { findOne: async () => ({ userId: ADMIN, role: 'admin' }) }
        }
        if (extra[name]) return extra[name]
        return {
          findOne: async () => null,
          find: () => ({ toArray: async () => [] }),
          insertOne: async (doc: unknown) => {
            inserted.push(doc)
            return { acknowledged: true }
          },
        }
      },
    } as any,
  }
}

describe('admin create requires ownerId', () => {
  it('[SYSOWN-AC-1] an app without ownerId is rejected, including when only workspaceId is set', async () => {
    const createApp = mock(async (app: unknown) => app)
    const mca = {
      generateDefaultAppName: async () => 'Notion',
      validateAppName: () => ({ valid: true }),
      createApp,
    }
    const { db } = adminDb()
    const handler = createAppsCreateHandler(db, mca as any)

    await expect(handler(ctx(ADMIN), { mcaId: 'mca.notion' })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: OWNER_ID_REQUIRED,
    })
    await expect(handler(ctx(ADMIN), { mcaId: 'mca.notion', workspaceId: 'work_1' })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    })
    await expect(handler(ctx(ADMIN), { mcaId: 'mca.notion', ownerId: '   ' })).rejects.toThrow(/ownerId/)
    expect(createApp).not.toHaveBeenCalled()
  })

  it('[SYSOWN-AC-1] an app stores ownerId and rejects a different workspaceId', async () => {
    const createApp = mock(async (app: unknown) => app)
    const mca = {
      generateDefaultAppName: async () => 'Notion',
      validateAppName: () => ({ valid: true }),
      createApp,
      getMcaFromCatalog: async () => null,
    }
    const { db } = adminDb()
    const handler = createAppsCreateHandler(db, mca as any)

    await expect(
      handler(ctx(ADMIN), { mcaId: 'mca.notion', ownerId: OWNER, workspaceId: 'work_other' }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(createApp).not.toHaveBeenCalled()

    await handler(ctx(ADMIN), { mcaId: 'mca.notion', ownerId: OWNER, name: 'Notion' })
    expect(createApp).toHaveBeenCalledTimes(1)
    const stored = createApp.mock.calls[0]?.[0] as { ownerId: string }
    expect(stored.ownerId).toBe(OWNER)
    expect(stored.ownerId).not.toBe('system')
  })

  it('[SYSOWN-AC-1] an agent without ownerId is rejected and is not inserted', async () => {
    const { db, inserted } = adminDb({
      agent_cores: {
        findOne: async () => ({ coreId: 'agent', status: 'active', name: 'Agent' }),
      },
    })
    const mca = { ensureProvisionedApps: async () => {} }
    const handler = createAgentsCreateHandler(db, mca as any)
    const profile = { name: 'Ada', fullName: 'Ada Lovelace', role: 'engineer', intro: 'Hello' }

    await expect(handler(ctx(ADMIN), profile)).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: OWNER_ID_REQUIRED,
    })
    expect(inserted).toEqual([])
  })

  it('[SYSOWN-AC-1] an agent stores the given ownerId', async () => {
    const { db, inserted } = adminDb({
      agent_cores: {
        findOne: async () => ({ coreId: 'agent', status: 'active', name: 'Agent' }),
      },
    })
    const mca = { ensureProvisionedApps: async () => {} }
    const handler = createAgentsCreateHandler(db, mca as any)

    await handler(ctx(ADMIN), {
      name: 'Ada',
      fullName: 'Ada Lovelace',
      role: 'engineer',
      intro: 'Hello',
      ownerId: OWNER,
      workspaceId: 'work_1',
    })
    expect((inserted[0] as { ownerId: string }).ownerId).toBe(OWNER)
  })

  it('[SYSOWN-AC-1] a workspace without ownerId is rejected', async () => {
    const createWorkspace = mock(async () => ({ workspaceId: 'work_new' }))
    const { db } = adminDb()
    const handler = createWorkspacesCreateHandler(db, { createWorkspace } as any)

    await expect(handler(ctx(ADMIN), { name: 'Lab' })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: OWNER_ID_REQUIRED,
    })
    await expect(handler(ctx(ADMIN), { name: 'Lab', ownerId: '' })).rejects.toThrow(/ownerId/)
    expect(createWorkspace).not.toHaveBeenCalled()
  })

  it('[SYSOWN-AC-1] a workspace is created for the given owner', async () => {
    const createWorkspace = mock(async (ownerId: string) => ({ workspaceId: 'work_new', ownerId }))
    const { db } = adminDb()
    const handler = createWorkspacesCreateHandler(db, { createWorkspace } as any)

    await handler(ctx(ADMIN), { name: 'Lab', ownerId: OWNER })
    expect(createWorkspace).toHaveBeenCalledWith(OWNER, { name: 'Lab', description: undefined })
  })
})

describe('admin workspace mutations act as the admin', () => {
  it('[SYSOWN-AC-2] update and member changes pass the admin user id', async () => {
    const updateWorkspace = mock(async () => ({ workspaceId: 'work_1' }))
    const addMember = mock(async () => true)
    const removeMember = mock(async () => true)
    const updateMemberRole = mock(async () => true)
    const ws = { updateWorkspace, addMember, removeMember, updateMemberRole }
    const { db } = adminDb()

    await createWorkspacesUpdateHandler(db, ws as any)(ctx(ADMIN), { workspaceId: 'work_1', name: 'Lab' })
    await createWorkspacesMembersAddHandler(db, ws as any)(ctx(ADMIN), {
      workspaceId: 'work_1',
      userId: 'user_2',
      role: 'write',
    })
    await createWorkspacesMembersRemoveHandler(db, ws as any)(ctx(ADMIN), {
      workspaceId: 'work_1',
      userId: 'user_2',
    })
    await createWorkspacesMembersUpdateHandler(db, ws as any)(ctx(ADMIN), {
      workspaceId: 'work_1',
      userId: 'user_2',
      role: 'admin',
    })

    expect(updateWorkspace).toHaveBeenCalledWith('work_1', ADMIN, { name: 'Lab', description: undefined })
    expect(addMember).toHaveBeenCalledWith('work_1', 'user_2', 'write', ADMIN)
    expect(removeMember).toHaveBeenCalledWith('work_1', 'user_2', ADMIN)
    expect(updateMemberRole).toHaveBeenCalledWith('work_1', 'user_2', 'admin', ADMIN)
    expect(JSON.stringify(updateWorkspace.mock.calls)).not.toContain('system')
    expect(JSON.stringify(addMember.mock.calls)).not.toContain('system')
  })
})
