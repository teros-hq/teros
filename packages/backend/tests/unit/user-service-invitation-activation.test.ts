import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { type Db, MongoClient } from 'mongodb'
import { UserService } from '../../src/auth/user-service'
import type { VolumeService } from '../../src/services/volume-service'
import { WorkspaceService } from '../../src/services/workspace-service'

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017'
const DB_NAME = `teros_user_service_invitation_test_${Date.now()}`

const WS = 'work_signup_invitation'
const OWNER = 'user_signup_owner'
const INVITED_EMAIL = 'dana@example.com'

const volumes = {
  addMember: async () => {},
  createWorkspace: async () => ({ volumeId: 'vol_signup_test' }),
  deleteWorkspace: async () => {},
} as unknown as VolumeService

let client: MongoClient
let db: Db
let workspaceService: WorkspaceService
let userService: UserService

const pendingEntry = () =>
  db.collection('workspace_members').findOne({ workspaceId: WS, email: INVITED_EMAIL })

beforeAll(async () => {
  client = await MongoClient.connect(MONGODB_URI, { serverSelectionTimeoutMS: 3000 })
  db = client.db(DB_NAME)
  workspaceService = new WorkspaceService(db, volumes)
  userService = new UserService(db, volumes, workspaceService)
})

afterAll(async () => {
  await db?.dropDatabase()
  await client?.close()
})

beforeEach(async () => {
  await db.collection('workspace_members').deleteMany({})
  await db.collection('workspaces').deleteMany({})
  await db.collection('users').deleteMany({})
  await db.collection('workspaces').insertOne({
    workspaceId: WS,
    name: 'Teros Team',
    ownerId: OWNER,
    volumeId: 'vol_signup_test',
    status: 'active',
  })
  await workspaceService.addMemberByEmail(WS, INVITED_EMAIL, 'write', OWNER, null)
})

describe('UserService.createUser — invitation activation', () => {
  it('[MUW-REQ-16] an unverified signup leaves the invitation pending and creates the user', async () => {
    const user = await userService.createUser({
      email: 'Dana@Example.com',
      displayName: 'Dana',
      emailVerified: false,
    })

    const storedUser = await db.collection('users').findOne({ userId: user.userId })
    expect(storedUser?.profile.email).toBe(INVITED_EMAIL)
    expect(storedUser?.emailVerified).toBe(false)

    const pending = await pendingEntry()
    expect(pending?.status).toBe('pending')
    expect(pending?.userId).toBeUndefined()
    expect(pending?.invitation.acceptedAt).toBeUndefined()
  })

  it('[MUW-REQ-16] a verified signup leaves it pending too — acceptance is explicit', async () => {
    const user = await userService.createUser({
      email: INVITED_EMAIL,
      displayName: 'Dana',
      emailVerified: true,
    })

    expect(await db.collection('users').countDocuments({ userId: user.userId })).toBe(1)
    const pending = await pendingEntry()
    expect(pending?.status).toBe('pending')
    expect(pending?.userId).toBeUndefined()
    expect(await db.collection('workspace_members').countDocuments({ workspaceId: WS })).toBe(1)
  })
})
