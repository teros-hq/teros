/**
 * Migration 20261126_002 — the board columns Automate's stored configuration
 * names become task states (UTTX-REQ-2).
 *
 * Against a real MongoDB (MONGODB_URI, throwaway db).
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { type Db, MongoClient } from 'mongodb'
import migration, { migrateAutomateColumnsToStates } from '../../src/migrations/20261126_002_automate_columns_to_states'

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017'
const DB_NAME = `teros_uttx_columns_migration_test_${Date.now()}`

let client: MongoClient
let db: Db

const starter = (starterId: string, action: Record<string, unknown>) => ({
  starterId,
  workspaceId: 'ws_1',
  type: 'webhook',
  name: starterId,
  enabled: true,
  trigger: { type: 'webhook' },
  action,
})
const createTask = (targetColumnId: unknown) => ({ type: 'create-task', projectId: 'proj_1', agentId: 'agent_1', targetColumnId })
const actionNode = (nodeId: string, data?: Record<string, unknown>) => ({ nodeId, type: 'action', label: nodeId, ...(data ? { data } : {}) })

async function seed(): Promise<void> {
  await db.collection('boards').insertMany([
    {
      boardId: 'board_1',
      projectId: 'proj_1',
      columns: [
        { columnId: 'col_backlog', slug: 'backlog', name: 'Backlog' },
        { columnId: 'col_todo', slug: 'todo', name: 'To Do' },
        { columnId: 'col_progress', slug: 'in_progress', name: 'In Progress' },
        { columnId: 'col_blocked', slug: 'blocked', name: 'Blocked' },
        { columnId: 'col_review', slug: 'review', name: 'Review' },
        { columnId: 'col_done', slug: 'done', name: 'Done' },
      ],
    },
    { boardId: 'board_2', projectId: 'proj_2', columns: [{ columnId: 'col_qa', slug: 'qa_pass', name: 'QA pass' }] },
  ])
  await db.collection('automate_starters').insertMany([
    starter('st_todo', createTask('col_todo')),
    starter('st_review', createTask('col_review')),
    starter('st_custom', createTask('col_qa')),
    starter('st_empty', createTask('')),
    starter('st_unknown', createTask('col_gone')),
    starter('st_state', createTask('working')),
    starter('st_other', { type: 'channel-event', channelId: 'ch_1', agentId: 'agent_1', eventTemplate: 'x' }),
  ])
  await db.collection('flows').insertMany([
    {
      flowId: 'flow_1',
      workspaceId: 'ws_1',
      nodes: [
        { nodeId: 'n_start', type: 'start' },
        actionNode('n_string', { targetColumn: 'col_todo', other: 1 }),
        actionNode('n_object', { targetColumn: { columnId: 'col_progress', name: 'In Progress' } }),
        actionNode('n_unknown', { targetColumn: 'col_gone', other: 2 }),
        actionNode('n_state', { targetColumn: 'pending' }),
        actionNode('n_none'),
      ],
    },
    { flowId: 'flow_2', workspaceId: 'ws_1', nodes: [actionNode('n_plain', { code: 'x' })] },
  ])
  await db.collection('executions').insertOne({
    executionId: 'exec_1',
    flowId: 'flow_1',
    workspaceId: 'ws_1',
    status: 'paused',
    flowSnapshot: { flowId: 'flow_1', nodes: [actionNode('n_string', { targetColumn: 'col_done' }), actionNode('n_unknown', { targetColumn: { columnId: 'col_gone', name: '?' } })] },
  })
}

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
  for (const col of ['boards', 'automate_starters', 'flows', 'executions']) await db.collection(col).deleteMany({})
  await seed()
})

describe('migration 20261126_002 — Automate columns become states (UTTX-REQ-2)', () => {
  it('rewrites the column of every create-task starter to the state of that column', async () => {
    const result = await migrateAutomateColumnsToStates(db)
    const column = async (starterId: string) => (await db.collection('automate_starters').findOne({ starterId }))!.action.targetColumnId
    expect(await column('st_todo')).toBe('pending')
    expect(await column('st_review')).toBe('review')
    // A column with a slug outside the six defaults is pending (UTT-REQ-18).
    expect(await column('st_custom')).toBe('pending')
    // No column was the board's first column, Backlog.
    expect(await column('st_empty')).toBe('planning')
    // A column on no board failed before and is left as it is.
    expect(await column('st_unknown')).toBe('col_gone')
    expect(await column('st_state')).toBe('working')
    expect((await db.collection('automate_starters').findOne({ starterId: 'st_other' }))!.action).toEqual({
      type: 'channel-event', channelId: 'ch_1', agentId: 'agent_1', eventTemplate: 'x',
    })
    expect(result.columns).toBe(7)
    expect(result.startersRewritten).toBe(4)
    expect(result.startersUnknown).toBe(1)
  })

  it('rewrites the target column of the action nodes of flows and of execution snapshots', async () => {
    const result = await migrateAutomateColumnsToStates(db)
    const flow = (await db.collection('flows').findOne({ flowId: 'flow_1' }))!
    const data = (nodeId: string) => flow.nodes.find((n: { nodeId: string }) => n.nodeId === nodeId).data
    expect(data('n_string')).toEqual({ targetColumn: 'pending', other: 1 })
    expect(data('n_object')).toEqual({ targetColumn: { columnId: 'working', name: 'working' } })
    // A column on no board fell back to the first column: no target.
    expect(data('n_unknown')).toEqual({ other: 2 })
    expect(data('n_state')).toEqual({ targetColumn: 'pending' })
    expect(data('n_none')).toBeUndefined()
    expect(flow.nodes).toHaveLength(6)
    expect((await db.collection('flows').findOne({ flowId: 'flow_2' }))!.nodes[0].data).toEqual({ code: 'x' })

    const snapshot = (await db.collection('executions').findOne({ executionId: 'exec_1' }))!.flowSnapshot
    expect(snapshot.flowId).toBe('flow_1')
    expect(snapshot.nodes[0].data).toEqual({ targetColumn: 'done' })
    expect(snapshot.nodes[1].data).toEqual({})

    expect(result).toMatchObject({ flowNodesRewritten: 2, flowNodesCleared: 1, snapshotNodesRewritten: 1, snapshotNodesCleared: 1 })
  })

  it('is idempotent and never writes to boards', async () => {
    const boardsBefore = await db.collection('boards').find({}).sort({ boardId: 1 }).toArray()
    await migration.up(db)
    const dump = async () => ({
      starters: await db.collection('automate_starters').find({}).sort({ starterId: 1 }).toArray(),
      flows: await db.collection('flows').find({}).sort({ flowId: 1 }).toArray(),
      executions: await db.collection('executions').find({}).toArray(),
    })
    const first = await dump()
    const second = await migrateAutomateColumnsToStates(db)
    expect(await dump()).toEqual(first)
    expect(second).toMatchObject({ startersRewritten: 0, startersUnknown: 1, flowNodesRewritten: 0, flowNodesCleared: 0, snapshotNodesRewritten: 0, snapshotNodesCleared: 0 })
    expect(await db.collection('boards').find({}).sort({ boardId: 1 }).toArray()).toEqual(boardsBefore)
  })
})
