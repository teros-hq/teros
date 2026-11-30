/**
 * Unit — the "apps emit, Automate listens" event standard.
 *
 *   1. app.list-event-topics serves the catalog declared by the installed
 *      apps' manifests (synced into mca_catalog).
 *   2. The event catalog drift guard.
 *
 * (The board's own activity events went with the board, UTT-REQ-1; tasks of
 * the tree emit todo.* events.)
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import type { WsHandlerContext } from '@teros/shared'
import { type Db, MongoClient } from 'mongodb'
import { createListEventTopicsHandler } from '../../src/handlers/domains/app/list-event-topics'
import { checkCatalogDrift, resetCatalogDriftState } from '../../src/services/event-catalog-drift'

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017'
const DB_NAME = `teros_automate_events_test_${Date.now()}`

const WS = 'work_events_a'
const WS_B = 'work_events_b'

let client: MongoClient
let db: Db

beforeAll(async () => {
  client = new MongoClient(MONGODB_URI, { serverSelectionTimeoutMS: 3000 })
  await client.connect()
  db = client.db(DB_NAME)
})

afterAll(async () => {
  await db.dropDatabase()
  await client.close()
})

beforeEach(async () => {
  for (const col of ['board_events', 'board_daily_stats', 'apps', 'mca_catalog', 'automate_starters', 'automate_executions', 'channels']) {
    await db.collection(col).deleteMany({})
  }
})

describe('app.list-event-topics', () => {
  it('returns the topics declared by the apps installed in the workspace', async () => {
    await db.collection('mca_catalog').insertMany([
      {
        mcaId: 'mca.telegram',
        name: 'Telegram',
        events: [
          { topic: 'telegram.message.received', description: 'A message arrived', payload: { chatId: 'string', text: 'string' } },
          { topic: 'telegram.message.edited' },
        ],
      },
      { mcaId: 'mca.teros.board-manager', name: 'Boards', events: [{ topic: 'board.task_moved', payload: { toColumn: 'string' } }] },
      { mcaId: 'mca.datetime', name: 'Datetime', events: [] },
    ])
    await db.collection('apps').insertMany([
      { appId: 'app_tg', mcaId: 'mca.telegram', ownerId: WS, name: 'Mi Telegram' },
      { appId: 'app_board', mcaId: 'mca.teros.board-manager', ownerId: WS, name: 'Boards' },
      { appId: 'app_dt', mcaId: 'mca.datetime', ownerId: WS },
      { appId: 'app_tg_other', mcaId: 'mca.telegram', ownerId: WS_B, name: 'Otro' },
    ])

    const handler = createListEventTopicsHandler(db, undefined)
    const ctx: WsHandlerContext = { userId: 'u1', sessionId: 's', ip: '127.0.0.1' }
    const result = (await handler(ctx, { workspaceId: WS })) as { topics: Array<Record<string, unknown>> }

    expect(result.topics.map((t) => t.topic)).toEqual(['board.task_moved', 'telegram.message.edited', 'telegram.message.received'])
    const received = result.topics.find((t) => t.topic === 'telegram.message.received')!
    expect(received).toMatchObject({ appId: 'app_tg', mcaId: 'mca.telegram', appName: 'Mi Telegram', payload: { chatId: 'string', text: 'string' } })

    await expect(handler(ctx, {})).rejects.toThrow('workspaceId')
  })
})

describe('event catalog drift guard', () => {
  it('flags missing declared fields and undeclared topics, accepts complete payloads', async () => {
    resetCatalogDriftState()
    await db.collection('apps').insertOne({ appId: 'app_drift', mcaId: 'mca.drift', ownerId: 'work_x' })
    await db.collection('mca_catalog').insertOne({
      mcaId: 'mca.drift',
      events: [{ topic: 'drift.message', payload: { chatId: 'string', fromName: 'string|null', text: 'string' } }],
    })
    expect(await checkCatalogDrift(db, 'app_drift', 'drift.message', { chatId: '1', fromName: null, text: 'hi', extra: 1 })).toEqual({ kind: 'ok' })
    expect(await checkCatalogDrift(db, 'app_drift', 'drift.message', { chatId: '1', text: 'hi' })).toEqual({ kind: 'missing-fields', missing: ['fromName'] })
    expect(await checkCatalogDrift(db, 'app_drift', 'drift.typing', {})).toEqual({ kind: 'undeclared-topic', declared: ['drift.message'] })
    expect(await checkCatalogDrift(db, 'app_unknown', 'drift.message', {})).toEqual({ kind: 'no-catalog' })
  })
})
