/**
 * Automate workflows on the Tasks tree (UTTX-REQ-2, UTTX-AC-2).
 *
 * Against a real MongoDB (MONGODB_URI, throwaway db): the production wiring —
 * ActionBridgeManager → WorkflowEngine → TreeTaskBridge / TreeTaskControl —
 * and the tree's own actions (todoCapability set-state, set-output,
 * toggle-complete), which are what an agent or a person completes a task
 * with.
 *
 *   - an action node creates a task node under the project node, in the
 *     execution's workspace, with the input, the expected output and the
 *     workflow linkage;
 *   - the workflow waits while the node is open and continues when the node
 *     is done (or in review), with the node's output;
 *   - the output gate holds: an output that does not pass it sends the node
 *     back to working with a log entry and the workflow keeps waiting;
 *   - a task that came from a board (same id, output converted by the
 *     unified-task-tree migration) still advances the execution waiting on it;
 *   - nothing reads or writes `tasks`, `boards` or `projects`.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { type Db, MongoClient } from 'mongodb'
import type { Flow, Gate, WorkflowEdge, WorkflowNode } from '@teros/workflows/models'
import { getMcaActionDeps, type McaActionCtx, setMcaActionDeps } from '../../src/mca-actions'
import { todoCapability } from '../../src/mca-actions/todo'
import { ActionBridgeManager } from '../../src/services/workflow-action-bridge'
import {
  artifactDataOfNodeIo,
  expectedOutputOfArtifact,
  nodeIoOfArtifact,
  stateOfColumn,
} from '../../src/services/tree-task-port'

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017'
const DB_NAME = `teros_uttx_workflow_test_${Date.now()}`

const MCA_ID = 'mca.teros.todo-list'
const WS = 'ws_uttx_wf_1'
const OTHER_WS = 'ws_uttx_wf_2'
const APP = 'app_uttx_wf_1'
const PROJECT = 'proj_uttxwf0000000001'
const OTHER_PROJECT = 'proj_uttxwf0000000002'
const AGENT = 'agent_uttx_runner'
const REPORT = 'art_uttx_report'
const LEADS = 'art_uttx_leads'

type Any = any

let client: MongoClient
let db: Db
let manager: ActionBridgeManager
let previousDeps: Record<string, unknown> = {}
const ctx: McaActionCtx = { mcaId: MCA_ID, appId: APP }

async function call(action: string, body: Record<string, unknown>): Promise<Any> {
  return todoCapability.actions[action](ctx, db, body)
}

const signal = (gateId: string): Gate => ({ gateId, schemaId: null })
const typed = (gateId: string, schemaId: string): Gate => ({ gateId, schemaId })

function node(nodeId: string, type: WorkflowNode['type'], overrides: Partial<WorkflowNode> = {}): WorkflowNode {
  return {
    nodeId,
    type,
    label: `Node ${nodeId}`,
    description: `Description of ${nodeId}`,
    instructions: `Instructions for ${nodeId}`,
    role: AGENT,
    color: '#3B82F6',
    direction: 'right',
    inputs: [],
    outputs: [],
    position: { x: 0, y: 0 },
    ...overrides,
  }
}

function edge(edgeId: string, from: string, fromGate: string, to: string, toGate: string): WorkflowEdge {
  return { edgeId, flowId: 'flow', outputNodeId: from, outputId: fromGate, inputNodeId: to, inputId: toGate }
}

/** start → action (output gate `outputGate`) → end, stored in `flows`. */
async function storeFlow(flowId: string, action: Partial<WorkflowNode>, overrides: Partial<Flow> = {}): Promise<Flow> {
  const out = action.outputs?.[0] ?? signal('g_action_out')
  const now = new Date()
  const flow: Flow = {
    flowId,
    workspaceId: WS,
    projectId: PROJECT,
    name: 'UTTX flow',
    description: '',
    nodes: [
      node('n_start', 'start', { outputs: [signal('g_start_out')] }),
      node('n_action', 'action', { label: 'Write the report', inputs: [signal('g_action_in')], outputs: [out], ...action }),
      node('n_end', 'end', { inputs: [{ gateId: 'g_end_in', schemaId: out.schemaId }] }),
    ],
    edges: [
      edge('e1', 'n_start', 'g_start_out', 'n_action', 'g_action_in'),
      edge('e2', 'n_action', out.gateId, 'n_end', 'g_end_in'),
    ],
    triggers: [],
    status: 'active',
    createdBy: 'user_owner',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  } as Flow
  await db.collection('flows').insertOne({ ...flow } as Any)
  return flow
}

async function treeNode(nodeId: string): Promise<Any> {
  return db.collection('todo_nodes').findOne({ workspaceId: WS, nodeId })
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
  for (const col of ['todo_nodes', 'apps', 'workspaces', 'agents', 'flows', 'executions', 'execution_steps', 'artifacts', 'tasks', 'boards', 'projects']) {
    await db.collection(col).deleteMany({})
  }
  await db.collection('apps').insertOne({ appId: APP, mcaId: MCA_ID, ownerId: WS })
  await db.collection('workspaces').insertOne({ workspaceId: WS, ownerId: 'user_owner', name: 'WS', status: 'active' })
  await db.collection('agents').insertOne({ agentId: AGENT, workspaceId: WS, name: 'Runner' })
  const base = { description: '', instructions: '', completed: false, collapsed: false, log: [], createdAt: 1, updatedAt: 1, input: null, unarchivedAt: null }
  await db.collection('todo_nodes').insertMany([
    { ...base, nodeId: PROJECT, parentId: null, workspaceId: WS, text: 'Launch', kind: 'project', context: '', position: 0 },
    { ...base, nodeId: OTHER_PROJECT, parentId: null, workspaceId: OTHER_WS, text: 'Elsewhere', kind: 'project', context: '', position: 0 },
  ])
  await db.collection('artifacts').insertMany([
    {
      artifactId: REPORT,
      source: 'workspace',
      workspaceId: WS,
      name: 'Report',
      title: 'Report',
      description: '',
      color: '#000000',
      icon: 'doc',
      schema: {
        name: 'Report',
        title: 'Report',
        type: 'object',
        properties: {
          title: { name: 'title', type: 'text', required: true },
          words: { name: 'words', type: 'number' },
        },
      },
    },
    {
      artifactId: LEADS,
      source: 'workspace',
      workspaceId: WS,
      name: 'Leads',
      title: 'Leads',
      description: '',
      color: '#000000',
      icon: 'list',
      schema: {
        name: 'Leads',
        title: 'Leads',
        type: 'object',
        isArray: true,
        properties: { email: { name: 'email', type: 'text', required: true } },
      },
    },
  ] as Any)
  manager = new ActionBridgeManager(db, null)
  previousDeps = { ...getMcaActionDeps() } as Record<string, unknown>
  setMcaActionDeps({ actionBridgeManager: manager, todoSubscriptions: undefined, todoAutoplay: undefined } as Any)
})

afterEach(() => {
  setMcaActionDeps(previousDeps as Any)
})

describe('Automate workflows on the Tasks tree (UTTX-REQ-2)', () => {
  it('[UTTX-AC-2] a workflow that creates a task and waits for it continues when the node is done, with the node\'s output', async () => {
    const flow = await storeFlow('flow_uttx_ac2', { outputs: [typed('g_action_out', REPORT)] })

    const started = await manager.getEngine(PROJECT).startExecution(flow.flowId, 'manual', { topic: 'launch' })
    const executionId = started.execution.executionId
    expect(started.execution.status).toBe('paused')
    expect(started.pendingTaskIds).toHaveLength(1)
    const taskId = started.pendingTaskIds[0]

    // The task is a node of the tree, under the project node, in the execution's workspace.
    const created = await treeNode(taskId)
    expect(created).not.toBeNull()
    expect(created.kind).toBe('task')
    expect(created.parentId).toBe(PROJECT)
    expect(created.workspaceId).toBe(WS)
    expect(created.text).toBe('Write the report')
    expect(created.instructions).toBe('Instructions for n_action')
    expect(created.state).toBe('planning')
    expect(created.assignee).toEqual({ kind: 'agent', id: AGENT })
    expect(created.tags).toEqual(['workflow', `flow:${flow.flowId}`.toLowerCase(), `exec:${executionId}`.toLowerCase()])
    expect(created.unarchivedAt).toBeNull()
    expect(created.workflowExecutionId).toBe(executionId)
    expect(created.workflowNodeId).toBe('n_action')
    expect(created.workflowOutputGate).toEqual({ gateId: 'g_action_out', schemaId: REPORT })
    expect(created.workflowInputGate).toEqual({ gateId: 'g_action_in', schemaId: null })
    // The output the task must deliver: the form of the output gate's artifact.
    expect(created.expectedOutput.format).toBe('form')
    expect(created.expectedOutput.fields.map((f: Any) => f.id)).toEqual(['title', 'words'])
    expect(created.output).toBeNull()
    expect(created.log[0].text).toBe('Created by a workflow')
    expect(created.log[0].actor).toEqual({ kind: 'system' })
    // Its project is the project node.
    const read = await call('get-node', { nodeId: taskId })
    expect(read.node.project).toEqual({ nodeId: PROJECT, name: 'Launch' })

    // The workflow waits while the node is open.
    await call('set-state', { nodeId: taskId, state: 'pending' })
    await call('set-state', { nodeId: taskId, state: 'working' })
    expect((await manager.getEngine(PROJECT).getExecutionStatus(executionId)).execution.status).toBe('paused')

    // The assignee delivers the output and completes the task.
    await call('set-output', {
      nodeId: taskId,
      output: {
        format: 'form',
        fields: created.expectedOutput.fields,
        values: { title: 'Q4 report', words: 1200 },
      },
    })
    const done = await call('set-state', { nodeId: taskId, state: 'done' })
    expect(done.node.state).toBe('done')

    // The workflow continued, with the node's output.
    const status = await manager.getEngine(PROJECT).getExecutionStatus(executionId)
    expect(status.execution.status).toBe('completed')
    const actionStep = status.steps.find((s) => s.nodeId === 'n_action')!
    expect(actionStep.status).toBe('completed')
    expect(actionStep.taskId).toBe(taskId)
    expect(actionStep.outputData).toEqual({ g_action_out: { title: 'Q4 report', words: 1200 } })
    const endStep = status.steps.find((s) => s.nodeId === 'n_end')!
    expect(endStep.status).toBe('completed')
    expect(endStep.inputData).toEqual({ g_end_in: { title: 'Q4 report', words: 1200 } })
    expect((await treeNode(taskId)).state).toBe('done')

    // Nothing touched the board collections.
    for (const col of ['tasks', 'boards', 'projects']) {
      expect(await db.collection(col).countDocuments({})).toBe(0)
    }
  })

  it('[UTTX-AC-2] the workflow also continues when the node enters review, and when it is completed with the checkbox', async () => {
    const flow = await storeFlow('flow_uttx_review', {})
    const engine = manager.getEngine(PROJECT)

    const first = await engine.startExecution(flow.flowId, 'manual', 'x')
    const reviewTask = first.pendingTaskIds[0]
    await call('set-state', { nodeId: reviewTask, state: 'pending' })
    await call('set-state', { nodeId: reviewTask, state: 'working' })
    await call('set-output', { nodeId: reviewTask, output: { format: 'markdown', markdown: 'All good.' } })
    await call('set-state', { nodeId: reviewTask, state: 'review' })
    const afterReview = await engine.getExecutionStatus(first.execution.executionId)
    expect(afterReview.execution.status).toBe('completed')
    expect(afterReview.steps.find((s) => s.nodeId === 'n_action')!.outputData).toEqual({ g_action_out: 'All good.' })
    // Approving the review later does not advance anything twice.
    await call('set-state', { nodeId: reviewTask, state: 'done' })
    expect((await engine.getExecutionStatus(first.execution.executionId)).steps).toHaveLength(afterReview.steps.length)

    const second = await engine.startExecution(flow.flowId, 'manual', 'x')
    await call('toggle-complete', { nodeId: second.pendingTaskIds[0] })
    expect((await engine.getExecutionStatus(second.execution.executionId)).execution.status).toBe('completed')
  })

  it('the output gate holds: an output that does not pass it sends the node back to working and the workflow keeps waiting', async () => {
    const flow = await storeFlow('flow_uttx_gate', { outputs: [typed('g_action_out', REPORT)] })
    const engine = manager.getEngine(PROJECT)
    const started = await engine.startExecution(flow.flowId, 'manual', 'x')
    const taskId = started.pendingTaskIds[0]
    const executionId = started.execution.executionId
    await call('set-state', { nodeId: taskId, state: 'pending' })
    await call('set-state', { nodeId: taskId, state: 'working' })

    // Completed with no output: the gate expects a Report.
    const rejected = await call('set-state', { nodeId: taskId, state: 'review' })
    expect(rejected.node.state).toBe('working')
    const afterReject = await treeNode(taskId)
    expect(afterReject.state).toBe('working')
    expect(afterReject.log.some((l: Any) => l.text.includes('Workflow output rejected') && l.actor.kind === 'system')).toBe(true)
    const waiting = await engine.getExecutionStatus(executionId)
    expect(waiting.execution.status).toBe('paused')
    expect(waiting.steps.find((s) => s.nodeId === 'n_action')!.status).toBe('running')
    expect(waiting.steps.some((s) => s.nodeId === 'n_end')).toBe(false)

    // The tree refuses an output of another shape than the expected one…
    await expect(
      call('set-output', { nodeId: taskId, output: { format: 'markdown', markdown: 'a report' } }),
    ).rejects.toMatchObject({ code: 'OUTPUT_MISMATCH' })
    // …and a form that lacks the required field passes neither.
    await expect(
      call('set-output', {
        nodeId: taskId,
        output: { format: 'form', fields: [afterReject.expectedOutput.fields[1]], values: { words: 3 } },
      }),
    ).rejects.toMatchObject({ code: 'OUTPUT_MISMATCH' })

    // A valid output, completed again: the workflow continues.
    await call('set-output', {
      nodeId: taskId,
      output: { format: 'form', fields: afterReject.expectedOutput.fields, values: { title: 'Fixed' } },
    })
    const accepted = await call('set-state', { nodeId: taskId, state: 'review' })
    expect(accepted.node.state).toBe('review')
    const finished = await engine.getExecutionStatus(executionId)
    expect(finished.execution.status).toBe('completed')
    expect(finished.steps.find((s) => s.nodeId === 'n_end')!.inputData).toEqual({ g_end_in: { title: 'Fixed' } })
  })

  it('the input gate holds: the task carries the upstream data as its input, and a wrong input creates no task', async () => {
    const flow = await storeFlow('flow_uttx_input', { inputs: [typed('g_action_in', REPORT)] })
    // The start node forwards the trigger data to the action's input gate.
    await db.collection('flows').updateOne(
      { flowId: flow.flowId },
      { $set: { 'nodes.0.outputs': [typed('g_start_out', REPORT)] } },
    )
    const engine = manager.getEngine(PROJECT)

    const ok = await engine.startExecution(flow.flowId, 'manual', { title: 'From upstream', words: 7 })
    expect(ok.pendingTaskIds).toHaveLength(1)
    const created = await treeNode(ok.pendingTaskIds[0])
    // The input artifact is the map of the node's input gates: kept whole as a JSON block.
    expect(created.input.format).toBe('markdown')
    expect(JSON.parse(created.input.markdown.replace(/^```json\n/, '').replace(/\n```$/, ''))).toEqual({
      g_action_in: { title: 'From upstream', words: 7 },
    })

    const before = await db.collection('todo_nodes').countDocuments({ workspaceId: WS })
    const bad = await engine.startExecution(flow.flowId, 'manual', { words: 7 })
    expect(bad.pendingTaskIds).toHaveLength(0)
    expect(bad.execution.status).toBe('failed')
    expect(await db.collection('todo_nodes').countDocuments({ workspaceId: WS })).toBe(before)
  })

  it('the target column of an action node is a state or a default column slug', async () => {
    const engine = manager.getEngine(PROJECT)
    for (const [target, state] of [
      ['todo', 'pending'],
      ['pending', 'pending'],
      [{ columnId: 'in_progress', name: 'In Progress' }, 'working'],
      ['backlog', 'planning'],
    ] as Array<[unknown, string]>) {
      const flow = await storeFlow(`flow_uttx_col_${JSON.stringify(target).replace(/\W/g, '')}`, { data: { targetColumn: target } })
      const started = await engine.startExecution(flow.flowId, 'manual', 'x')
      expect((await treeNode(started.pendingTaskIds[0])).state).toBe(state)
    }
    // A board column id names no state: the task is not created.
    const flow = await storeFlow('flow_uttx_col_unknown', { data: { targetColumn: 'col_0123456789abcdef' } })
    const before = await db.collection('todo_nodes').countDocuments({})
    await expect(engine.startExecution(flow.flowId, 'manual', 'x')).rejects.toThrow('is not a state a task can be created in')
    expect(await db.collection('todo_nodes').countDocuments({})).toBe(before)
  })

  it('a workflow creates tasks only under a project node of its own workspace', async () => {
    const flow = await storeFlow('flow_uttx_ws', {}, { projectId: OTHER_PROJECT })
    const before = await db.collection('todo_nodes').countDocuments({})
    await expect(manager.getEngine(OTHER_PROJECT).startExecution(flow.flowId, 'manual', 'x')).rejects.toThrow(
      `Project ${OTHER_PROJECT} not found in workspace ${WS}`,
    )
    expect(await db.collection('todo_nodes').countDocuments({})).toBe(before)
  })

  it('a task that came from a board keeps advancing the execution that waits on it', async () => {
    // What the unified-task-tree migration leaves for a workflow task in flight:
    // the node has the board task's id and its gates; the execution step still
    // points at that id; a list output became a JSON block in markdown.
    const flow = await storeFlow('flow_uttx_migrated', { outputs: [typed('g_action_out', LEADS)] })
    const executionId = 'exec_uttxmigrated01'
    const taskId = 'task_0123456789abcdef'
    const now = new Date()
    await db.collection('executions').insertOne({
      executionId,
      flowId: flow.flowId,
      workspaceId: WS,
      status: 'paused',
      triggeredBy: 'manual',
      currentNodes: ['n_action'],
      startedAt: now,
      flowSnapshot: flow,
      splitBranches: [],
      createdAt: now,
      updatedAt: now,
    } as Any)
    await db.collection('execution_steps').insertOne({
      stepId: 'step_uttxmigrated01',
      executionId,
      flowId: flow.flowId,
      workspaceId: WS,
      nodeId: 'n_action',
      status: 'running',
      taskId,
      inputData: {},
      startedAt: now,
      createdAt: now,
      updatedAt: now,
    } as Any)
    const leads = [{ email: 'a@example.com' }, { email: 'b@example.com' }]
    await db.collection('todo_nodes').insertOne({
      nodeId: taskId,
      parentId: PROJECT,
      workspaceId: WS,
      text: 'Collect the leads',
      description: '',
      instructions: 'Collect them',
      completed: false,
      collapsed: false,
      position: 0,
      log: [],
      createdAt: 1,
      updatedAt: 1,
      kind: 'task',
      state: 'working',
      blockedReason: null,
      progress: null,
      input: null,
      output: nodeIoOfArtifact({ schemaId: LEADS, data: leads }),
      tags: ['workflow'],
      dependencies: [],
      running: false,
      unarchivedAt: null,
      assignee: { kind: 'agent', id: AGENT },
      workflowExecutionId: executionId,
      workflowNodeId: 'n_action',
      workflowInputGate: { gateId: 'g_action_in', schemaId: null },
      workflowOutputGate: { gateId: 'g_action_out', schemaId: LEADS },
    } as Any)

    await call('set-state', { nodeId: taskId, state: 'review' })

    const status = await manager.getEngine(PROJECT).getExecutionStatus(executionId)
    expect(status.execution.status).toBe('completed')
    expect(status.steps.find((s) => s.nodeId === 'n_action')!.outputData).toEqual({ g_action_out: leads })
    expect((await treeNode(taskId)).state).toBe('review')
  })

  it('completing a task no workflow created touches no execution', async () => {
    const added = await call('add-node', { text: 'By hand', parentId: PROJECT, state: 'pending' })
    const done = await call('set-state', { nodeId: added.node.nodeId, state: 'done' })
    expect(done.node.state).toBe('done')
    expect(await db.collection('executions').countDocuments({})).toBe(0)
  })
})

describe('Board artifacts and the tree\'s input/output (UTTX-REQ-2)', () => {
  const schema = {
    properties: {
      title: { name: 'title', type: 'text', required: true },
      words: { name: 'words', type: 'number' },
    },
  }

  it('converts an artifact to a node input/output as the migration did, and back for the gates', () => {
    expect(nodeIoOfArtifact(undefined)).toBeNull()
    expect(nodeIoOfArtifact({ schemaId: null })).toBeNull()
    expect(nodeIoOfArtifact({ schemaId: 'markdown', data: '# Hi' })).toEqual({ format: 'markdown', markdown: '# Hi' })

    const form = nodeIoOfArtifact({ schemaId: REPORT, schema, data: { title: 'T', words: 2 } }) as Any
    expect(form.format).toBe('form')
    expect(form.fields.map((f: Any) => [f.id, f.type, f.label])).toEqual([
      ['title', 'text', 'title'],
      ['words', 'number', 'words'],
    ])
    expect(form.values).toEqual({ title: 'T', words: 2 })
    expect(artifactDataOfNodeIo(form, true)).toEqual({ title: 'T', words: 2 })

    // Does not fit the form (a key outside the schema, a nested value, a list): a JSON block, read back whole.
    for (const data of [{ title: 'T', extra: 1 }, { title: { nested: true } }, [{ title: 'a' }, { title: 'b' }]]) {
      const io = nodeIoOfArtifact({ schemaId: REPORT, schema, data }) as Any
      expect(io.format).toBe('markdown')
      expect(io.markdown.startsWith('```json\n')).toBe(true)
      expect(artifactDataOfNodeIo(io, true)).toEqual(data)
      // For a free-text gate the markdown is the value.
      expect(artifactDataOfNodeIo(io, false)).toBe(io.markdown)
    }
    expect(artifactDataOfNodeIo({ format: 'markdown', markdown: 'plain text' }, true)).toBe('plain text')
    expect(artifactDataOfNodeIo(null, true)).toBeUndefined()
  })

  it('declares the expected output only when the artifact is one object a form can hold', () => {
    expect(expectedOutputOfArtifact({ schemaId: REPORT, schema })).toEqual({
      format: 'form',
      fields: [
        { id: 'title', type: 'text', label: 'title', required: true },
        { id: 'words', type: 'number', label: 'words' },
      ],
    } as Any)
    expect(expectedOutputOfArtifact({ schemaId: LEADS, schema: { ...schema, isArray: true } })).toBeNull()
    expect(expectedOutputOfArtifact({ schemaId: 'markdown' })).toBeNull()
    expect(expectedOutputOfArtifact({ schemaId: REPORT, schema: { properties: { 'not an id': { type: 'text' } } } })).toBeNull()
  })

  it('names a column by its state or by the slug of one of the six default columns (UTTX-REQ-1)', () => {
    expect(
      ['backlog', 'todo', 'in_progress', 'blocked', 'review', 'done'].map((slug) => stateOfColumn(slug)),
    ).toEqual(['planning', 'pending', 'working', 'blocked', 'review', 'done'])
    for (const state of ['planning', 'pending', 'working', 'blocked', 'review', 'done', 'cancelled']) {
      expect(stateOfColumn(state)).toBe(state as Any)
    }
    for (const other of ['col_0123456789abcdef', 'To Do', 'TODO', '', 'constructor']) {
      expect(stateOfColumn(other)).toBeNull()
    }
  })
})
