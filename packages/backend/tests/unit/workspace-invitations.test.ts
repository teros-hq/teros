import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { type Db, MongoClient } from 'mongodb'
import {
  ADD_MEMBER_RATE_LIMIT,
  checkRateLimit,
} from '../../src/handlers/domains/workspace/add-member'
import type { VolumeService } from '../../src/services/volume-service'
import { WorkspaceService } from '../../src/services/workspace-service'

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017'
const DB_NAME = `teros_workspace_invitations_test_${Date.now()}`

const WS = 'work_invitations_test'
const OWNER = 'user_invitations_owner'
const WRITER = 'user_invitations_writer'
const ADMIN = 'user_invitations_admin'
const INVITEE = 'user_invitations_invitee'
const ACTIVE_EMAIL = 'active@example.com'

const volumes = {
  addMember: async () => {},
} as unknown as VolumeService

let client: MongoClient
let db: Db
let service: WorkspaceService

const members = () => db.collection('workspace_members')
const pendingEntry = (email: string) =>
  members().findOne({ workspaceId: WS, email, status: 'pending' })
const pendingCount = (email: string) =>
  members().countDocuments({ workspaceId: WS, email, status: 'pending' })

async function invite(email: string, role: 'admin' | 'write' | 'read' = 'write') {
  await service.addMemberByEmail(WS, email, role, OWNER, null)
}

async function tokenOf(email: string): Promise<string> {
  const pending = await pendingEntry(email)
  if (!pending) throw new Error(`no pending invitation for ${email}`)
  return pending.invitation.token
}

beforeAll(async () => {
  client = await MongoClient.connect(MONGODB_URI, { serverSelectionTimeoutMS: 3000 })
  db = client.db(DB_NAME)
  service = new WorkspaceService(db, volumes)
})

afterAll(async () => {
  await db?.dropDatabase()
  await client?.close()
})

beforeEach(async () => {
  await members().deleteMany({})
  await db.collection('workspaces').deleteMany({})
  await db.collection('workspaces').insertOne({
    workspaceId: WS,
    name: 'Teros Team',
    ownerId: OWNER,
    volumeId: 'vol_invitations_test',
    status: 'active',
  })
  await members().insertMany([
    {
      workspaceId: WS,
      userId: WRITER,
      role: 'write',
      status: 'active',
      joinedAt: '2026-01-01T00:00:00.000Z',
      addedBy: OWNER,
    },
    {
      workspaceId: WS,
      userId: ADMIN,
      role: 'admin',
      status: 'active',
      joinedAt: '2026-01-01T00:00:00.000Z',
      addedBy: OWNER,
    },
  ])
})

describe('workspace.add_member — MUW-REQ-15', () => {
  it('[MUW-REQ-15] owner invites an email: one pending member keyed by the lowercased email with an inv_ token', async () => {
    const result = await service.addMemberByEmail(WS, 'Dana@Example.com', 'write', OWNER, null)

    expect(result).toEqual({ email: 'dana@example.com', status: 'pending', invitationEmailSent: false })
    const stored = await pendingEntry('dana@example.com')
    expect(stored?.status).toBe('pending')
    expect(stored?.role).toBe('write')
    expect(stored?.addedBy).toBe(OWNER)
    expect(stored?.userId).toBeUndefined()
    expect(stored?.invitation.token).toMatch(/^inv_[0-9a-f]+$/)
    expect(stored?.invitation.invitedBy).toBe(OWNER)
    expect(stored?.invitation.sentAt).toHaveLength(1)
    expect(stored?.invitation.acceptedAt).toBeUndefined()
  })

  it('[MUW-REQ-17] a write member cannot invite: permission denied and nothing stored', async () => {
    await expect(
      service.addMemberByEmail(WS, 'dana@example.com', 'write', WRITER, null),
    ).rejects.toThrow('Permission denied: only owner or admin can add members')
    expect(await pendingCount('dana@example.com')).toBe(0)
  })

  it('[MUW-REQ-15] inviting the same email twice keeps one pending entry with the same token', async () => {
    await invite('dana@example.com')
    const firstToken = await tokenOf('dana@example.com')
    const second = await service.addMemberByEmail(WS, 'DANA@example.com', 'write', OWNER, null)

    expect(second).toEqual({ email: 'dana@example.com', status: 'pending', invitationEmailSent: false })
    expect(await pendingCount('dana@example.com')).toBe(1)
    expect(await tokenOf('dana@example.com')).toBe(firstToken)
  })

  it('[MUW-REQ-15] inviting a new email with the id of an active member returns active and writes nothing', async () => {
    const before = await members().countDocuments({ workspaceId: WS })

    const result = await service.addMemberByEmail(WS, 'Other@Example.com', 'admin', OWNER, WRITER)

    expect(result).toEqual({ email: 'other@example.com', status: 'active', invitationEmailSent: false })
    expect(await members().countDocuments({ workspaceId: WS })).toBe(before)
    expect(await pendingCount('other@example.com')).toBe(0)
  })

  it('[MUW-REQ-15] inviting the email of an active member returns active and writes nothing', async () => {
    await members().insertOne({
      workspaceId: WS,
      userId: INVITEE,
      email: ACTIVE_EMAIL,
      role: 'read',
      status: 'active',
      joinedAt: '2026-02-01T00:00:00.000Z',
      addedBy: OWNER,
    })
    const before = await members().countDocuments({ workspaceId: WS })

    const result = await service.addMemberByEmail(WS, 'Active@Example.com', 'admin', OWNER, null)

    expect(result).toEqual({ email: ACTIVE_EMAIL, status: 'active', invitationEmailSent: false })
    expect(await members().countDocuments({ workspaceId: WS })).toBe(before)
    const stored = await members().findOne({ workspaceId: WS, email: ACTIVE_EMAIL })
    expect(stored?.status).toBe('active')
    expect(stored?.role).toBe('read')
    expect(stored?.invitation).toBeUndefined()
  })
})

describe('workspace.accept_invitation — MUW-REQ-16', () => {
  it('[MUW-REQ-16] accept with the invited email activates the member and stamps acceptedAt', async () => {
    await invite('dana@example.com')
    const token = await tokenOf('dana@example.com')
    // ponytail: pin the invite-time joinedAt so the accept-time value differs deterministically
    await members().updateOne(
      { workspaceId: WS, email: 'dana@example.com', status: 'pending' },
      { $set: { joinedAt: '2026-01-01T00:00:00.000Z' } },
    )
    const invitedJoinedAt = (await pendingEntry('dana@example.com'))?.joinedAt

    const result = await service.acceptInvitation(token, INVITEE, 'dana@example.com')

    expect(result).toEqual({ workspaceId: WS, role: 'write', workspaceName: 'Teros Team' })
    const stored = await members().findOne({ workspaceId: WS, email: 'dana@example.com' })
    expect(stored?.status).toBe('active')
    expect(stored?.userId).toBe(INVITEE)
    expect(stored?.joinedAt).not.toBe(invitedJoinedAt)
    expect(new Date(stored?.joinedAt).toISOString()).toBe(stored?.joinedAt)
    expect(new Date(stored?.invitation.acceptedAt).toISOString()).toBe(
      stored?.invitation.acceptedAt,
    )
    expect(await pendingCount('dana@example.com')).toBe(0)
  })

  it('[MUW-REQ-16] the invited email is matched case-insensitively on accept', async () => {
    await invite('Dana@Example.COM')
    const token = await tokenOf('dana@example.com')

    const result = await service.acceptInvitation(token, INVITEE, 'DANA@example.com')

    expect(result).toEqual({ workspaceId: WS, role: 'write', workspaceName: 'Teros Team' })
    expect((await members().findOne({ workspaceId: WS, email: 'dana@example.com' }))?.status).toBe(
      'active',
    )
  })

  it('[MUW-REQ-16] accept with another email is rejected and the member stays pending', async () => {
    await invite('dana@example.com')
    const token = await tokenOf('dana@example.com')

    await expect(service.acceptInvitation(token, INVITEE, 'eve@example.com')).rejects.toThrow(
      'INVITATION_EMAIL_MISMATCH',
    )
    const stored = await pendingEntry('dana@example.com')
    expect(stored?.status).toBe('pending')
    expect(stored?.userId).toBeUndefined()
    expect(stored?.invitation.acceptedAt).toBeUndefined()
  })

  it('[MUW-REQ-16] accept with an unknown token is not found', async () => {
    await expect(
      service.acceptInvitation('inv_unknown', INVITEE, 'dana@example.com'),
    ).rejects.toThrow('INVITATION_NOT_FOUND')
  })

  it('[MUW-REQ-16] accept twice: the accepted token is not found the second time', async () => {
    await invite('dana@example.com')
    const token = await tokenOf('dana@example.com')
    await service.acceptInvitation(token, INVITEE, 'dana@example.com')

    await expect(service.acceptInvitation(token, INVITEE, 'dana@example.com')).rejects.toThrow(
      'INVITATION_NOT_FOUND',
    )
    expect(await members().countDocuments({ workspaceId: WS, email: 'dana@example.com' })).toBe(1)
  })

  it('[MUW-REQ-16] accept after decline is not found', async () => {
    await invite('dana@example.com')
    const token = await tokenOf('dana@example.com')
    await service.declineInvitation(token, INVITEE, 'dana@example.com')

    await expect(service.acceptInvitation(token, INVITEE, 'dana@example.com')).rejects.toThrow(
      'INVITATION_NOT_FOUND',
    )
    expect(await members().countDocuments({ workspaceId: WS, email: 'dana@example.com' })).toBe(0)
  })

  it('[MUW-REQ-17] accept after revoke is not found', async () => {
    await invite('dana@example.com')
    const token = await tokenOf('dana@example.com')
    await service.revokePendingMember(WS, 'dana@example.com', OWNER)

    await expect(service.acceptInvitation(token, INVITEE, 'dana@example.com')).rejects.toThrow(
      'INVITATION_NOT_FOUND',
    )
  })
})

describe('workspace.decline_invitation — MUW-REQ-16', () => {
  it('[MUW-REQ-16] decline with the invited email removes the pending entry', async () => {
    await invite('dana@example.com')
    const token = await tokenOf('dana@example.com')

    const result = await service.declineInvitation(token, INVITEE, 'dana@example.com')

    expect(result).toEqual({ workspaceId: WS })
    expect(await members().countDocuments({ workspaceId: WS, email: 'dana@example.com' })).toBe(0)
    expect(await members().countDocuments({ workspaceId: WS })).toBe(2)
  })

  it('[MUW-REQ-16] decline with another email is rejected and the entry stays pending', async () => {
    await invite('dana@example.com')
    const token = await tokenOf('dana@example.com')

    await expect(service.declineInvitation(token, INVITEE, 'eve@example.com')).rejects.toThrow(
      'INVITATION_EMAIL_MISMATCH',
    )
    expect(await pendingCount('dana@example.com')).toBe(1)
  })
})

describe('workspace.revoke_member — MUW-REQ-17', () => {
  it('[MUW-REQ-17] owner revokes a pending invitation: the entry is gone', async () => {
    await invite('dana@example.com')

    const revoked = await service.revokePendingMember(WS, 'DANA@example.com', OWNER)

    expect(revoked).toBe(true)
    expect(await members().countDocuments({ workspaceId: WS, email: 'dana@example.com' })).toBe(0)
    expect(await members().countDocuments({ workspaceId: WS })).toBe(2)
  })

  it('[MUW-REQ-17] admin revokes a pending invitation', async () => {
    await invite('dana@example.com')

    expect(await service.revokePendingMember(WS, 'dana@example.com', ADMIN)).toBe(true)
    expect(await pendingCount('dana@example.com')).toBe(0)
  })

  it('[MUW-REQ-17] revoking an active member is rejected with MEMBER_NOT_PENDING', async () => {
    await invite('dana@example.com')
    const token = await tokenOf('dana@example.com')
    await service.acceptInvitation(token, INVITEE, 'dana@example.com')

    await expect(service.revokePendingMember(WS, 'dana@example.com', OWNER)).rejects.toThrow(
      'MEMBER_NOT_PENDING',
    )
    expect((await members().findOne({ workspaceId: WS, email: 'dana@example.com' }))?.status).toBe(
      'active',
    )
  })

  it('[MUW-REQ-17] a write member cannot revoke: permission denied and the entry survives', async () => {
    await invite('dana@example.com')

    await expect(service.revokePendingMember(WS, 'dana@example.com', WRITER)).rejects.toThrow(
      'Permission denied: only owner or admin can revoke members',
    )
    expect(await pendingCount('dana@example.com')).toBe(1)
  })
})

describe('workspace.add_member — Guard 6 rate limit', () => {
  it('[MUW-REQ-15] allows ADD_MEMBER_RATE_LIMIT calls per admin per workspace, then blocks', () => {
    const workspaceId = `work_rate_${crypto.randomUUID()}`
    const userId = `user_rate_${crypto.randomUUID()}`

    for (let i = 0; i < ADD_MEMBER_RATE_LIMIT; i++) {
      expect(checkRateLimit(workspaceId, userId)).toBe(true)
    }
    expect(checkRateLimit(workspaceId, userId)).toBe(false)
  })

  it('[MUW-REQ-15] counts each admin and each workspace on its own key', () => {
    const workspaceId = `work_rate_${crypto.randomUUID()}`
    const otherWorkspaceId = `work_rate_${crypto.randomUUID()}`
    const userId = `user_rate_${crypto.randomUUID()}`
    const otherUserId = `user_rate_${crypto.randomUUID()}`

    for (let i = 0; i < ADD_MEMBER_RATE_LIMIT; i++) {
      expect(checkRateLimit(workspaceId, userId)).toBe(true)
    }
    expect(checkRateLimit(workspaceId, userId)).toBe(false)
    expect(checkRateLimit(workspaceId, otherUserId)).toBe(true)
    expect(checkRateLimit(otherWorkspaceId, userId)).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// MUW-REQ-30..31 (v2.4): explicit acceptance + live invitations signal
// ---------------------------------------------------------------------------

describe('workspace invitations — live signal and normalisation (MUW-REQ-30, MUW-REQ-31)', () => {
  const B_EMAIL = 'invitee@empresa.com'
  const C_USER = 'user_invitations_other'
  const C_EMAIL = 'other@empresa.com'
  let sent: Array<{ userId: string; event: Record<string, unknown> }>

  const signalsTo = (userId: string) =>
    sent.filter((s) => s.userId === userId && s.event.type === 'workspace.invitations_changed')

  beforeEach(async () => {
    sent = []
    service.setPubSubService({
      broadcastToUser: (userId: string, event: Record<string, unknown>) => {
        sent.push({ userId, event })
      },
      broadcastToWorkspace: async () => {},
    } as any)
    await db.collection('users').deleteMany({})
    await db.collection('users').insertMany([
      { userId: INVITEE, profile: { email: B_EMAIL } },
      { userId: C_USER, profile: { email: C_EMAIL } },
    ])
  })

  afterAll(() => {
    service.setPubSubService(undefined as any)
  })

  it('[MUW-AC-26] inviting an email with an account signals that account once, with no token or workspace data', async () => {
    await service.addMemberByEmail(WS, B_EMAIL, 'write', OWNER, INVITEE)

    const signals = signalsTo(INVITEE)
    expect(signals).toHaveLength(1)
    expect(signals[0].event).toEqual({ type: 'workspace.invitations_changed' })

    await service.addMemberByEmail(WS, B_EMAIL, 'write', OWNER, INVITEE)
    expect(signalsTo(INVITEE)).toHaveLength(1)
  })

  it('[MUW-AC-29] inviting an email with no account sends no signal and no error', async () => {
    const result = await service.addMemberByEmail(WS, 'nobody@empresa.com', 'write', OWNER, null)

    expect(result.status).toBe('pending')
    expect(sent.filter((s) => s.event.type === 'workspace.invitations_changed')).toHaveLength(0)
  })

  it('[MUW-AC-28] revoke, accept, decline and archive each signal the invitee', async () => {
    await invite(B_EMAIL)
    sent = []
    await service.revokePendingMember(WS, B_EMAIL, OWNER)
    expect(signalsTo(INVITEE)).toHaveLength(1)

    await invite(B_EMAIL)
    sent = []
    await service.acceptInvitation(await tokenOf(B_EMAIL), INVITEE, B_EMAIL)
    expect(signalsTo(INVITEE)).toHaveLength(1)

    await invite(C_EMAIL)
    sent = []
    await service.declineInvitation(await tokenOf(C_EMAIL), C_USER, C_EMAIL)
    expect(signalsTo(C_USER)).toHaveLength(1)

    await invite(C_EMAIL)
    sent = []
    expect(await service.archiveWorkspace(WS, OWNER)).toBe(true)
    expect(signalsTo(C_USER)).toHaveLength(1)
    expect(await service.listPendingInvitationsForEmail(C_EMAIL)).toEqual([])
  })

  it('[MUW-AC-30] an email with spaces and capitals is stored trimmed and lowercased, and listed for the invitee', async () => {
    const result = await service.addMemberByEmail(WS, '  Invitee@Empresa.COM ', 'write', OWNER, null)

    expect(result.email).toBe(B_EMAIL)
    expect(await pendingEntry(B_EMAIL)).not.toBeNull()
    const listed = await service.listPendingInvitationsForEmail(B_EMAIL)
    expect(listed.map((i) => i.workspaceId)).toEqual([WS])
    expect(signalsTo(INVITEE)).toHaveLength(1)
  })

  it('[MUW-AC-31] another account gets no signal and cannot accept with the invitee token', async () => {
    await invite(B_EMAIL)

    expect(signalsTo(C_USER)).toHaveLength(0)
    await expect(service.acceptInvitation(await tokenOf(B_EMAIL), C_USER, C_EMAIL)).rejects.toThrow(
      'INVITATION_EMAIL_MISMATCH',
    )
    expect((await pendingEntry(B_EMAIL))?.status).toBe('pending')
  })

  it('[MUW-AC-27] the MCA workspace-member-add route signals the invitee too', async () => {
    const { handleWorkspaceMemberAdd } = await import('../../src/routes/mca-resources-handlers')
    const res = {
      statusCode: 0,
      body: '',
      setHeader() {},
      writeHead(code: number) {
        this.statusCode = code
        return this
      },
      end(chunk?: string) {
        this.body = chunk ?? ''
      },
    }
    const userService = {
      getByEmail: async (email: string) =>
        db.collection('users').findOne({ 'profile.email': email.toLowerCase() }),
      getByUserId: async () => null,
    }

    await handleWorkspaceMemberAdd(
      res as any,
      { userId: OWNER } as any,
      db,
      WS,
      { email: B_EMAIL, role: 'write' },
      service,
      userService as any,
    )

    expect(res.statusCode).toBe(201)
    expect(signalsTo(INVITEE)).toHaveLength(1)
    expect((await pendingEntry(B_EMAIL))?.userId).toBe(INVITEE)
  })
})
