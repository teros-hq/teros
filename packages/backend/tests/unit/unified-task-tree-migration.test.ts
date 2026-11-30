/**
 * 20261126_001_unified_task_tree — every project and board task moves into
 * the Tasks tree (docs/specs/tasks/20261126_unified-task-tree.md,
 * UTT-REQ-17..22, UTT-REQ-24, UTT-NFR-1, UTT-NFR-2, and the completion time
 * of UTT-REQ-23).
 *
 * Against a real MongoDB (MONGODB_URI, throwaway db) seeded with the edge
 * cases measured in production: boards without `workspaceId`, a board without
 * the `blocked` column, a custom column, tasks with a parent, dependencies,
 * tags in mixed case, running tasks, workflow tasks, archived projects and
 * tasks, priorities in several spellings, agent settings with play on/off.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Db, MongoClient } from 'mongodb';
import { Tokens } from '../../src/container/tokens';
import { getMcaActionDeps, setMcaActionDeps } from '../../src/mca-actions';
import { autoArchiveDoneTasks, todoCapability } from '../../src/mca-actions/todo';
import migration, {
  BOARD_EVENT_TO_TREE_EVENTS,
  COLUMN_STATES,
  migrateBoardsIntoTree,
} from '../../src/migrations/20261126_001_unified_task_tree';
import { MIGRATIONS, runMigrations } from '../../src/migrations/runner';
import { TodoAutoplayService } from '../../src/services/todo-autoplay-service';
import { gateDataOfTask } from '../../src/services/tree-task-port';
import { validateArtifactSchema } from '@teros/workflows/validator';
import { recordedEventOf } from '../../src/services/todo-event-recorder';
import { TodoSubscriptionService } from '../../src/services/todo-subscription-service';

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017';
const DB_NAME = `teros_utt_migration_test_${Date.now()}`;
const PERF_DB_NAME = `teros_utt_migration_perf_${Date.now()}`;

const MCA_ID = 'mca.teros.todo-list';
const WS1 = 'ws_utt_mig_1';
const WS2 = 'ws_utt_mig_2';
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
const iso = (daysAgo: number, extraMs = 0) => new Date(NOW - daysAgo * DAY + extraMs).toISOString();

const OLD_COLLECTIONS = ['projects', 'boards', 'tasks', 'agent_project_relationships'];

let client: MongoClient;
let db: Db;

type Any = any;

function columns(prefix: string, slugs: Array<[string, string]>): Any[] {
  return slugs.map(([name, slug], position) => ({ columnId: `${prefix}_${slug}`, name, slug, position }));
}

const DEFAULT: Array<[string, string]> = [
  ['Backlog', 'backlog'], ['To Do', 'todo'], ['In Progress', 'in_progress'], ['Blocked', 'blocked'], ['Review', 'review'], ['Done', 'done'],
];

function task(overrides: Record<string, unknown>): Any {
  return {
    position: 0,
    title: 'Task',
    priority: 'medium',
    archived: false,
    tags: [],
    running: false,
    dependencies: [],
    progressNotes: [],
    activity: [],
    createdBy: 'user_mig_owner',
    createdAt: iso(60),
    updatedAt: iso(50),
    ...overrides,
  };
}

/** Everything the board side holds, as production holds it. */
async function seed(): Promise<void> {
  await db.collection('workspaces').insertMany([
    { workspaceId: WS1, ownerId: 'user_mig_owner', name: 'One', status: 'active' },
    { workspaceId: WS2, ownerId: 'user_mig_owner2', name: 'Two', status: 'active' },
  ]);
  await db.collection('agents').insertMany([
    { agentId: 'agent_a1', workspaceId: WS1, name: 'Ada' },
    { agentId: 'agent_a2', workspaceId: WS1, name: 'Bo' },
    { agentId: 'agent_a3', workspaceId: WS1, name: 'Cy' },
    { agentId: 'agent_b1', workspaceId: WS2, name: 'Di' },
  ]);

  // Nodes already in the tree of WS1 (written before tags / unarchivedAt existed).
  await db.collection('todo_nodes').insertMany([
    { workspaceId: WS1, nodeId: 'tn_existing_group', parentId: null, kind: 'group', text: 'Home', description: '', instructions: '', completed: false, collapsed: false, position: 0, log: [], createdAt: 1, updatedAt: 1 },
    { workspaceId: WS1, nodeId: 'tn_existing_task', parentId: null, kind: 'task', state: 'pending', text: 'Buy milk', description: '', instructions: '', completed: false, collapsed: false, position: 1, log: [], createdAt: 2, updatedAt: 2 },
    { workspaceId: WS1, nodeId: 'tn_existing_child', parentId: 'tn_existing_group', text: 'Legacy child', description: '', instructions: '', completed: false, collapsed: false, position: 0, log: [], createdAt: 3, updatedAt: 3 },
  ]);

  await db.collection('projects').insertMany([
    { projectId: 'proj_one', workspaceId: WS1, name: 'One', description: 'First', context: 'Context of One.', createdBy: 'user_mig_owner', boardId: 'board_one', status: 'active', createdAt: iso(100), updatedAt: iso(90) },
    { projectId: 'proj_old', workspaceId: WS1, name: 'Old', createdBy: 'user_mig_owner', boardId: 'board_old', status: 'archived', createdAt: iso(200), updatedAt: iso(150) },
    { projectId: 'proj_two', workspaceId: WS2, name: 'Two', createdBy: 'user_mig_owner2', boardId: 'board_two', status: 'active', createdAt: iso(80), updatedAt: iso(70) },
  ]);
  await db.collection('boards').insertMany([
    // The board of proj_one has its workspace.
    { boardId: 'board_one', projectId: 'proj_one', workspaceId: WS1, columns: columns('c1', DEFAULT), createdAt: iso(100), updatedAt: iso(100) },
    // Boards created before 2026-10-17 lack workspaceId; this one also lacks the blocked column.
    { boardId: 'board_old', projectId: 'proj_old', columns: columns('c0', DEFAULT.filter(([, s]) => s !== 'blocked')), createdAt: iso(200), updatedAt: iso(200) },
    // No workspaceId, and a custom column.
    { boardId: 'board_two', projectId: 'proj_two', columns: columns('c2', [...DEFAULT, ['QA pass', 'qa_pass']]), createdAt: iso(80), updatedAt: iso(80) },
  ]);

  await db.collection('tasks').insertMany([
    // One task in each default column.
    task({ taskId: 'task_backlog', boardId: 'board_one', columnId: 'c1_backlog', title: 'In backlog', priority: 'low' }),
    task({ taskId: 'task_todo', boardId: 'board_one', columnId: 'c1_todo', title: 'To do', position: 1, priority: 'Medium' }),
    task({ taskId: 'task_blocked', boardId: 'board_one', columnId: 'c1_blocked', title: 'Blocked', priority: 'urgent' }),
    task({ taskId: 'task_review', boardId: 'board_one', columnId: 'c1_review', title: 'In review', priority: 'alta' }),
    // The full one: everything a task carries.
    task({
      taskId: 'task_full', boardId: 'board_one', columnId: 'c1_in_progress', position: 0,
      title: 'Full task', description: 'Its description', instructions: '- [ ] step one', priority: 'High',
      tags: [' Design ', 'design', 'QA'], assignedAgentId: 'agent_a1', channelId: 'ch_full', originChannelId: 'ch_origin',
      running: true, autoWakeCount: 3, stopRequested: true, stopRequestedAt: iso(1), stopRequestedBy: 'user_mig_owner',
      reviewClaims: { agent_a1: { agentId: 'agent_a1', channelId: 'ch_full', claimedAt: iso(1), expiresAt: iso(0) } },
      dependencies: ['task_todo', 'task_gone', 'task_qa'],
      progressNotes: [
        { text: 'Started the draft', actor: 'agent_a1', timestamp: iso(20) },
        { text: 'Looks good so far', actor: 'user_mig_owner', timestamp: iso(19) },
      ],
      activity: [
        { eventType: 'created', actor: 'user_mig_owner', timestamp: iso(30) },
        { eventType: 'assigned', actor: 'user_mig_owner', timestamp: iso(29), details: { agentId: 'agent_a1' } },
        { eventType: 'moved', actor: 'system:autoplay', timestamp: iso(21), details: { fromColumn: 'To Do', toColumn: 'In Progress' } },
        { eventType: 'progress_note', actor: 'agent_a1', timestamp: iso(20), details: { note: 'Started the draft' } },
      ],
      input: { schemaId: 'markdown', data: 'The brief.' },
      output: {
        schemaId: 'art_report',
        schema: { name: 'Report', title: 'Report', type: 'object', properties: { summary: { name: 'summary', type: 'textarea', label: 'Summary', required: true }, score: { name: 'score', type: 'number' } } },
        data: { summary: 'All good', score: 7 },
      },
      createdAt: iso(30), updatedAt: iso(5),
    }),
    // A subtask and an archived task.
    task({ taskId: 'task_child', boardId: 'board_one', columnId: 'c1_todo', title: 'Child', parentTaskId: 'task_full', position: 0 }),
    task({ taskId: 'task_archived', boardId: 'board_one', columnId: 'c1_done', title: 'Archived', archived: true, archiveNote: 'obsolete', updatedAt: iso(45) }),
    // Done 40 days ago (the move is in the embedded activity), last touched 10 days ago.
    task({
      taskId: 'task_done_40', boardId: 'board_one', columnId: 'c1_done', title: 'Done long ago',
      activity: [{ eventType: 'moved', actor: 'agent_a1', timestamp: iso(40), details: { fromColumn: 'Review', toColumn: 'Done' } }],
      updatedAt: iso(10),
    }),
    // Done; the move is only in board_events.
    task({ taskId: 'task_done_events', boardId: 'board_one', columnId: 'c1_done', title: 'Done per events', position: 1, updatedAt: iso(3) }),
    // Done; the moment is recorded nowhere: its last update counts.
    task({ taskId: 'task_done_unknown', boardId: 'board_one', columnId: 'c1_done', title: 'Done, no record', position: 2, updatedAt: iso(7) }),
    // A workflow task.
    task({
      taskId: 'task_wf', boardId: 'board_one', columnId: 'c1_todo', title: 'Workflow task', position: 2,
      workflowExecutionId: 'exec_1', workflowNodeId: 'node_1',
      workflowInputGate: { gateId: 'g_in', schemaId: 'evt_x', label: 'In' }, workflowOutputGate: { gateId: 'g_out', schemaId: 'art_report', label: 'Out' },
      input: { schemaId: 'evt_x', data: { nested: { a: 1 }, list: [1, 2] } },
      output: { schemaId: 'art_report', schema: { name: 'Report', title: 'Report', type: 'object', properties: { summary: { name: 'summary', type: 'textarea', label: 'Summary' } } } },
    }),
    // The archived project's board: a task in a board without the blocked column.
    task({ taskId: 'task_old', boardId: 'board_old', columnId: 'c0_in_progress', title: 'Old work' }),
    // WS2: a custom column, and a task in a column the board no longer has.
    task({ taskId: 'task_qa', boardId: 'board_two', columnId: 'c2_qa_pass', title: 'In QA', tags: ['Release'] }),
    task({ taskId: 'task_lost_column', boardId: 'board_two', columnId: 'c2_deleted', title: 'Lost column', position: 5 }),
    task({ taskId: 'task_two_done', boardId: 'board_two', columnId: 'c2_done', title: 'Two done', updatedAt: iso(2) }),
    // A task of a board that no longer exists belongs to no workspace.
    task({ taskId: 'task_orphan', boardId: 'board_gone', columnId: 'x', title: 'Orphan' }),
  ]);
  await db.collection('board_events').insertMany([
    { eventId: 'bevt_1', boardId: 'board_one', projectId: 'proj_one', workspaceId: WS1, taskId: 'task_done_events', taskTitle: 'Done per events', eventType: 'task.moved', actor: 'agent_a1', timestamp: iso(25), details: { fromColumn: 'Review', toColumn: 'Done' } },
    { eventId: 'bevt_2', boardId: 'board_one', projectId: 'proj_one', workspaceId: WS1, taskId: 'task_done_events', taskTitle: 'Done per events', eventType: 'task.moved', actor: 'agent_a1', timestamp: iso(35), details: { fromColumn: 'To Do', toColumn: 'In Progress' } },
  ]);

  await db.collection('agent_project_relationships').insertMany([
    { agentId: 'agent_a1', projectId: 'proj_one', slots: 2, playEnabled: true },
    { agentId: 'agent_a1', projectId: 'proj_old', slots: 3, playEnabled: false },
    { agentId: 'agent_a2', projectId: 'proj_one', slots: 4, playEnabled: false },
    { agentId: 'agent_a3', projectId: 'proj_one', slots: 5, playEnabled: true },
    { agentId: 'agent_b1', projectId: 'proj_two', slots: 1, playEnabled: true },
  ]);
  await db.collection('todo_autoplay_runners').insertOne({
    workspaceId: WS1, agentId: 'agent_a3', slots: 1, playEnabled: false, scopeNodeId: 'tn_existing_group', pickUnassigned: true,
    createdAt: new Date(NOW - DAY), updatedAt: new Date(NOW - DAY),
  });

  await db.collection('apps').insertMany([
    { appId: 'app_bm_1', mcaId: 'mca.teros.board-manager', ownerId: WS1, ownerType: 'workspace', installedBy: 'user_mig_owner', scope: 'shared', name: 'board-manager', status: 'active' },
    { appId: 'app_br_1', mcaId: 'mca.teros.board-runner', ownerId: WS1, ownerType: 'workspace', installedBy: 'user_mig_owner', scope: 'shared', name: 'board-runner', status: 'active' },
    { appId: 'app_todo_1', mcaId: MCA_ID, ownerId: WS1, ownerType: 'workspace', installedBy: 'user_mig_owner', scope: 'shared', name: 'todo-list', status: 'active' },
    { appId: 'app_bash_1', mcaId: 'mca.teros.bash', ownerId: WS1, ownerType: 'workspace', installedBy: 'user_mig_owner', scope: 'shared', name: 'bash', status: 'active' },
    // WS2 has a board app and no todo-list yet.
    { appId: 'app_br_2', mcaId: 'mca.teros.board-runner', ownerId: WS2, ownerType: 'workspace', installedBy: 'user_mig_owner2', scope: 'shared', name: 'board-runner', status: 'active' },
  ]);
  await db.collection('agent_app_access').insertMany([
    { agentId: 'agent_a1', appId: 'app_bm_1', grantedBy: 'system', grantedAt: iso(50) },
    { agentId: 'agent_a1', appId: 'app_br_1', grantedBy: 'system', grantedAt: iso(50) },
    { agentId: 'agent_a2', appId: 'app_br_1', grantedBy: 'system', grantedAt: iso(50) },
    { agentId: 'agent_a2', appId: 'app_todo_1', grantedBy: 'user_mig_owner', grantedAt: iso(50) },
    { agentId: 'agent_a1', appId: 'app_bash_1', grantedBy: 'system', grantedAt: iso(50) },
    { agentId: 'agent_b1', appId: 'app_br_2', grantedBy: 'system', grantedAt: iso(50) },
  ]);

  await db.collection('user_desktop_state').insertMany([
    {
      userId: 'user_mig_owner', workspaceId: WS1, updatedAt: new Date(),
      state: {
        teros_workspace_layout: JSON.stringify({
          desktops: [{
            windows: [
              { id: 'w1', type: 'board', props: { boardId: 'board_one', view: 'kanban' }, history: [{ type: 'board', props: { boardId: 'board_old' } }] },
              { id: 'w2', type: 'board', props: { projectId: 'proj_one' } },
              { id: 'w3', type: 'todo', props: { boardId: 'not-a-board-window' } },
              { id: 'w4', type: 'board', props: { boardId: 'board_unknown' } },
            ],
          }],
        }),
        teros_theme: 'dark',
      },
    },
    { userId: 'user_other', workspaceId: WS2, updatedAt: new Date(), state: { teros_workspace_layout: JSON.stringify({ desktops: [] }) } },
  ]);
}

async function node(nodeId: string): Promise<Any> {
  return db.collection('todo_nodes').findOne({ nodeId }, { projection: { _id: 0 } });
}

async function snapshot(database: Db): Promise<string> {
  const out: Record<string, unknown> = {};
  for (const name of OLD_COLLECTIONS) {
    out[name] = await database.collection(name).find({}).sort({ _id: 1 }).toArray();
  }
  return JSON.stringify(out);
}

/** Capture what the migration logs as errors. */
async function withErrorLog<T>(fn: () => Promise<T>): Promise<{ result: T | undefined; error: Any; lines: string[] }> {
  const original = console.error;
  const lines: string[] = [];
  console.error = (...args: unknown[]) => {
    lines.push(args.map(String).join(' '));
  };
  try {
    return { result: await fn(), error: null, lines };
  } catch (error) {
    return { result: undefined, error, lines };
  } finally {
    console.error = original;
  }
}

beforeAll(async () => {
  client = new MongoClient(MONGODB_URI, { serverSelectionTimeoutMS: 3000 });
  await client.connect();
  db = client.db(DB_NAME);
});

afterAll(async () => {
  await db.dropDatabase();
  await client.close();
});

beforeEach(async () => {
  for (const col of [
    ...OLD_COLLECTIONS, 'todo_nodes', 'todo_autoplay_runners', 'apps', 'agent_app_access', 'user_desktop_state', 'board_events',
    'board_daily_stats', 'workspaces', 'agents', '_migrations', 'leader_locks', 'board_subscriptions', 'todo_subscriptions',
    'channels', 'workspace_members',
  ]) {
    await db.collection(col).deleteMany({});
  }
  await seed();
});

describe('20261126_001_unified_task_tree', () => {
  it('[UTT-AC-18] two workspaces, three projects and their tasks: one project node per project with its id at the root of the right workspace, one task node per task with its id', async () => {
    const result = await migrateBoardsIntoTree(db);
    expect(result).toMatchObject({ workspaces: 2, projects: 3, tasks: 15, projectNodesCreated: 3, taskNodesCreated: 15, orphanTasks: 1 });

    for (const [projectId, ws, name] of [['proj_one', WS1, 'One'], ['proj_old', WS1, 'Old'], ['proj_two', WS2, 'Two']] as const) {
      const p = await node(projectId);
      expect(p).toMatchObject({ nodeId: projectId, workspaceId: ws, parentId: null, kind: 'project', text: name });
      expect(await db.collection('todo_nodes').countDocuments({ nodeId: projectId })).toBe(1);
    }
    expect(await node('proj_one')).toMatchObject({ description: 'First', context: 'Context of One.', createdAt: Date.parse(iso(100)), updatedAt: Date.parse(iso(90)) });
    expect((await node('proj_old')).context).toBe('');

    // After the nodes already at the root of the workspace, oldest project first.
    expect((await node('proj_old')).position).toBe(2);
    expect((await node('proj_one')).position).toBe(3);
    expect((await node('proj_two')).position).toBe(0);

    // One task node per task, with the task's id, in the workspace of its project.
    const tasks = await db.collection('tasks').find({ taskId: { $ne: 'task_orphan' } }).toArray();
    for (const t of tasks) {
      const n = await node(t.taskId);
      const expectedWs = t.boardId === 'board_two' ? WS2 : WS1;
      expect(n).toMatchObject({ nodeId: t.taskId, kind: 'task', workspaceId: expectedWs, text: t.title });
    }
    expect(await db.collection('todo_nodes').countDocuments({ kind: 'task', nodeId: /^task_/ })).toBe(15);
    expect(await node('task_orphan')).toBeNull();
    // Every node the migration wrote carries its workspace.
    expect(await db.collection('todo_nodes').countDocuments({ workspaceId: { $nin: [WS1, WS2] } })).toBe(0);

    // The tree reads them: the project with its tasks, ordered by column and then by position.
    const tree = (await todoCapability.actions['get-tree']({ mcaId: MCA_ID, appId: 'app_todo_1' }, db, {})) as Any;
    expect(tree.tree.map((n: Any) => n.nodeId)).toEqual(['tn_existing_group', 'tn_existing_task', 'proj_one']);
    const one = tree.tree.find((n: Any) => n.nodeId === 'proj_one');
    expect(one.kind).toBe('project');
    expect(one.children.map((n: Any) => n.nodeId)).toEqual([
      'task_backlog', 'task_todo', 'task_wf', 'task_full', 'task_blocked', 'task_review', 'task_done_40', 'task_done_events', 'task_done_unknown',
    ]);
    expect(one.children.find((n: Any) => n.nodeId === 'task_full').project).toEqual({ nodeId: 'proj_one', name: 'One' });

    // The nodes that were already there gained the fields the tree reads as required.
    expect((await node('tn_existing_task')).tags).toEqual([]);
    expect((await node('tn_existing_child')).tags).toEqual([]);
    expect((await node('tn_existing_group')).tags).toBeUndefined();
    expect((await node('tn_existing_group')).unarchivedAt).toBeNull();
    expect((await node('tn_existing_task')).position).toBe(1);
  });

  it('[UTT-AC-19] a task with parentTaskId is a child of its parent node; an archived task and an archived project are archived nodes', async () => {
    await migrateBoardsIntoTree(db);
    expect(await node('task_child')).toMatchObject({ parentId: 'task_full', position: 0, kind: 'task' });
    expect(await node('task_full')).toMatchObject({ parentId: 'proj_one' });
    expect(await node('task_archived')).toMatchObject({ archived: true, archivedAt: Date.parse(iso(45)), state: 'done' });
    expect(await node('proj_old')).toMatchObject({ archived: true, archivedAt: Date.parse(iso(150)) });
    expect((await node('proj_one')).archived).toBeUndefined();
    expect((await node('task_todo')).archived).toBeUndefined();
    // The task of the archived project is not archived itself; it is hidden with its project.
    expect((await node('task_old')).archived).toBeUndefined();
    const tree = (await todoCapability.actions['get-tree']({ mcaId: MCA_ID, appId: 'app_todo_1' }, db, { includeArchived: true })) as Any;
    expect(tree.tree.map((n: Any) => n.nodeId)).toContain('proj_old');
  });

  it('[UTT-AC-20] one task in each default column migrates to the state of the mapping; a task in a column "QA pass" migrates to pending with the tag "qa pass"', async () => {
    await migrateBoardsIntoTree(db);
    expect(COLUMN_STATES).toEqual({ backlog: 'planning', todo: 'pending', in_progress: 'working', blocked: 'blocked', review: 'review', done: 'done' });
    expect((await node('task_backlog')).state).toBe('planning');
    expect((await node('task_todo')).state).toBe('pending');
    expect((await node('task_full')).state).toBe('working');
    expect((await node('task_blocked')).state).toBe('blocked');
    expect((await node('task_review')).state).toBe('review');
    expect((await node('task_done_40')).state).toBe('done');
    // completed mirrors done; review and done are at 100 %.
    expect(await node('task_done_40')).toMatchObject({ completed: true, progress: 100 });
    expect(await node('task_review')).toMatchObject({ completed: false, progress: 100 });
    expect(await node('task_todo')).toMatchObject({ completed: false, progress: null, blockedReason: null });
    // A board without the blocked column.
    expect((await node('task_old')).state).toBe('working');

    // Any other slug: pending, plus the column's name as a tag.
    expect(await node('task_qa')).toMatchObject({ state: 'pending', tags: ['release', 'qa pass'] });
    // A column the board no longer has: pending, no tag to add.
    expect(await node('task_lost_column')).toMatchObject({ state: 'pending', tags: [] });
  });

  it('[UTT-AC-21] a migrated task has its title, description, instructions, tags, assignee, conversation, dependencies, input and output; notes are log entries with their times; priority is one log entry; it is not running', async () => {
    const at = new Date();
    await migrateBoardsIntoTree(db, at);
    const full = await node('task_full');
    expect(full).toMatchObject({
      text: 'Full task',
      description: 'Its description',
      instructions: '- [ ] step one',
      tags: ['design', 'qa'],
      assignee: { kind: 'agent', id: 'agent_a1' },
      assignedAt: Date.parse(iso(29)),
      channelId: 'ch_full',
      createdAt: Date.parse(iso(30)),
      updatedAt: Date.parse(iso(5)),
      input: { format: 'markdown', markdown: 'The brief.' },
      running: false,
    });
    // Dependencies inside the workspace are kept; a missing task and a task of another workspace are not.
    expect(full.dependencies).toEqual(['task_todo']);
    // The output: a form, from the artifact's schema and data.
    expect(full.output.format).toBe('form');
    expect(full.output.values).toEqual({ summary: 'All good', score: 7 });
    expect(full.output.fields.map((f: Any) => [f.id, f.type])).toEqual([['summary', 'textarea'], ['score', 'number']]);
    expect(full.outputUpdatedAt).toBe(Date.parse(iso(5)));

    // Progress notes and activity are log entries with their original time and actor.
    expect(full.log.slice(0, -1)).toEqual([
      { timestamp: Date.parse(iso(30)), text: 'Created', actor: { kind: 'user', id: 'user_mig_owner' } },
      { timestamp: Date.parse(iso(29)), text: 'Assigned to Ada', actor: { kind: 'user', id: 'user_mig_owner' } },
      { timestamp: Date.parse(iso(21)), text: 'Moved: To Do → In Progress', actor: { kind: 'system' } },
      { timestamp: Date.parse(iso(20)), text: 'Started the draft', actor: { kind: 'agent', id: 'agent_a1' } },
      { timestamp: Date.parse(iso(19)), text: 'Looks good so far', actor: { kind: 'user', id: 'user_mig_owner' } },
    ]);
    // The priority: one log entry, as it was spelled, and nowhere else.
    expect(full.log.at(-1)).toEqual({ timestamp: at.getTime(), text: 'Priority at migration: High', actor: { kind: 'system' } });
    expect(full.log.filter((e: Any) => e.text.startsWith('Priority at migration')).length).toBe(1);
    expect(full.priority).toBeUndefined();
    expect((await node('task_review')).log.at(-1).text).toBe('Priority at migration: alta');

    // Not running: no running flag, stop request or review claim is carried.
    for (const field of ['stopRequested', 'stopRequestedAt', 'stopRequestedBy', 'reviewClaims', 'originChannelId', 'autoWakeCount', 'columnId', 'boardId']) {
      expect(full[field]).toBeUndefined();
    }
    // A task without an agent has no assignee.
    expect((await node('task_todo')).assignee).toBeUndefined();
    // A migrated task has no planned day (UTT-REQ-19).
    expect(await db.collection('todo_nodes').countDocuments({ nodeId: /^task_/ })).toBe(15);
    expect(await db.collection('todo_nodes').countDocuments({ nodeId: /^task_/, plannedFor: { $exists: true } })).toBe(0);
    expect(await db.collection('todo_nodes').countDocuments({ nodeId: /^task_/, dayOrder: { $exists: true } })).toBe(0);
    expect(await db.collection('todo_nodes').countDocuments({ nodeId: /^task_/, plannedTime: { $exists: true } })).toBe(0);

    // The workflow execution and gate fields, and an input that is not a form.
    const wf = await node('task_wf');
    expect(wf).toMatchObject({
      workflowExecutionId: 'exec_1',
      workflowNodeId: 'node_1',
      workflowInputGate: { gateId: 'g_in', schemaId: 'evt_x', label: 'In' },
      workflowOutputGate: { gateId: 'g_out', schemaId: 'art_report', label: 'Out' },
      output: null,
    });
    expect(wf.input.format).toBe('markdown');
    expect(JSON.parse(wf.input.markdown.replace(/^```json\n|\n```$/g, ''))).toEqual({ nested: { a: 1 }, list: [1, 2] });
    expect(wf.expectedOutput).toEqual({ format: 'form', fields: [{ id: 'summary', type: 'textarea', label: 'Summary' }] });
    expect((await node('task_todo')).workflowExecutionId).toBeUndefined();

    // The tree's own read of a migrated task.
    const read = ((await todoCapability.actions['get-node']({ mcaId: MCA_ID, appId: 'app_todo_1' }, db, { nodeId: 'task_full' })) as Any).node;
    expect(read).toMatchObject({ kind: 'task', state: 'working', tags: ['design', 'qa'], running: false, project: { nodeId: 'proj_one', name: 'One' } });
    expect(read.blockers.map((b: Any) => b.nodeId)).toEqual(['task_todo']);
  });

  it('[UTT-AC-22] 2 slots with play on in A and 3 slots with play off in B give one runner with play on, 3 slots and no scope; play off everywhere gives none; an existing runner is kept', async () => {
    const result = await migrateBoardsIntoTree(db);
    expect(result.runnersCreated).toBe(2);
    const runners = db.collection('todo_autoplay_runners');
    const a1 = await runners.find({ agentId: 'agent_a1' }).toArray();
    expect(a1.length).toBe(1);
    expect(a1[0]).toMatchObject({ workspaceId: WS1, agentId: 'agent_a1', playEnabled: true, slots: 3, scopeNodeId: null, pickUnassigned: false, pickUnplanned: true });
    expect(await runners.countDocuments({ agentId: 'agent_a2' })).toBe(0);
    // The agent that already had a Tasks runner keeps its slots, play and scope: the document is untouched.
    const a3 = await runners.findOne({ agentId: 'agent_a3' }, { projection: { _id: 0 } });
    expect(a3).toEqual({
      workspaceId: WS1, agentId: 'agent_a3', slots: 1, playEnabled: false, scopeNodeId: 'tn_existing_group', pickUnassigned: true,
      createdAt: new Date(NOW - DAY), updatedAt: new Date(NOW - DAY),
    });
    // The runner lives in the workspace of the project.
    expect(await runners.findOne({ agentId: 'agent_b1' })).toMatchObject({ workspaceId: WS2, playEnabled: true, slots: 1, scopeNodeId: null });
    expect(await runners.countDocuments({})).toBe(3);
  });

  it('[UTT-AC-23] no install or grant of the removed apps is left, the agents that had one can call the todo-list of the same workspace, and a saved board window names the project', async () => {
    const result = await migrateBoardsIntoTree(db);
    expect(result).toMatchObject({ appsRemoved: 3, grantsRemoved: 4, todoAppsCreated: 1, layoutsRewritten: 1 });
    const apps = db.collection('apps');
    const access = db.collection('agent_app_access');
    expect(await apps.countDocuments({ mcaId: { $in: ['mca.teros.board-manager', 'mca.teros.board-runner'] } })).toBe(0);
    expect(await access.countDocuments({ appId: { $in: ['app_bm_1', 'app_br_1', 'app_br_2'] } })).toBe(0);

    // WS1 already had a todo-list: the agents that had a board app are granted it.
    expect(await access.findOne({ agentId: 'agent_a1', appId: 'app_todo_1' })).toMatchObject({ grantedBy: 'system' });
    // An agent that already had the grant keeps it as it was.
    expect(await access.findOne({ agentId: 'agent_a2', appId: 'app_todo_1' })).toMatchObject({ grantedBy: 'user_mig_owner' });
    expect(await access.countDocuments({ appId: 'app_todo_1' })).toBe(2);
    // WS2 had none: one is installed there, owned by the workspace owner, and granted.
    const installed = await apps.find({ mcaId: MCA_ID, ownerId: WS2 }).toArray();
    expect(installed.length).toBe(1);
    expect(installed[0]).toMatchObject({ ownerType: 'workspace', installedBy: 'user_mig_owner2', scope: 'shared', name: 'todo-list', status: 'active' });
    expect(installed[0].permissions.tools['get-tree']).toBeDefined();
    expect(await access.findOne({ agentId: 'agent_b1', appId: installed[0].appId })).not.toBeNull();
    // The agent calls the todo-list of its workspace and sees the migrated project.
    const projects = (await todoCapability.actions['list-projects']({ mcaId: MCA_ID, appId: installed[0].appId }, db, { callerAgentId: 'agent_b1' })) as Any;
    expect(projects.projects.map((p: Any) => p.nodeId)).toEqual(['proj_two']);
    // Other apps and grants are untouched.
    expect(await apps.countDocuments({ appId: 'app_bash_1' })).toBe(1);
    expect(await access.countDocuments({ agentId: 'agent_a1', appId: 'app_bash_1' })).toBe(1);

    // The saved layout: board windows by board id now name the board's project.
    const desktop = await db.collection('user_desktop_state').findOne({ userId: 'user_mig_owner' });
    const layout = JSON.parse(desktop!.state.teros_workspace_layout);
    const [w1, w2, w3, w4] = layout.desktops[0].windows;
    expect(w1.props).toEqual({ view: 'kanban', projectId: 'proj_one' });
    expect(w1.history[0].props).toEqual({ projectId: 'proj_old' });
    expect(w2.props).toEqual({ projectId: 'proj_one' });
    expect(w3.props).toEqual({ boardId: 'not-a-board-window' });
    expect(w4.props).toEqual({ boardId: 'board_unknown' });
    expect(desktop!.state.teros_theme).toBe('dark');
    // The project it names is a node of the tree.
    expect((await node(w1.props.projectId)).kind).toBe('project');
  });

  it('[UTT-AC-24] running the migration twice leaves the same number of nodes, and the old collections are byte-identical before and after', async () => {
    const before = await snapshot(db);
    await migrateBoardsIntoTree(db);
    const nodesAfterFirst = JSON.stringify(await db.collection('todo_nodes').find({}).sort({ _id: 1 }).toArray());
    const counts = async () => ({
      nodes: await db.collection('todo_nodes').countDocuments({}),
      runners: await db.collection('todo_autoplay_runners').countDocuments({}),
      apps: await db.collection('apps').countDocuments({}),
      grants: await db.collection('agent_app_access').countDocuments({}),
      subscriptions: await db.collection('todo_subscriptions').countDocuments({}),
    });
    const first = await counts();
    expect(first.nodes).toBe(3 + 3 + 15);

    const second = await migrateBoardsIntoTree(db, new Date(Date.now() + 60_000));
    expect(second).toMatchObject({ projectNodesCreated: 0, taskNodesCreated: 0, runnersCreated: 0, appsRemoved: 0, todoAppsCreated: 0, todoGrantsCreated: 0, layoutsRewritten: 0 });
    expect(await counts()).toEqual(first);
    // Nothing the first run wrote was rewritten by the second.
    expect(JSON.stringify(await db.collection('todo_nodes').find({}).sort({ _id: 1 }).toArray())).toBe(nodesAfterFirst);

    expect(await snapshot(db)).toBe(before);
  });

  it('[UTT-AC-24] with one task whose node cannot be written the backend does not start and the log names the workspace and the two counts', async () => {
    // The id of a board task of WS2 is taken by a node that is not that task.
    await db.collection('todo_nodes').insertOne({
      workspaceId: WS2, nodeId: 'task_qa', parentId: null, kind: 'group', text: 'Not the task', description: '', instructions: '',
      completed: false, collapsed: false, position: 0, log: [], createdAt: 123, updatedAt: 123,
    });
    const before = await snapshot(db);

    // Through the runner, as the boot does.
    const entry = MIGRATIONS.find((m) => m.name === '20261126_001_unified_task_tree')!;
    expect(entry.migration).toBe(migration);
    const { error, lines } = await withErrorLog(() => runMigrations(db, { migrations: [entry] }));
    expect(error).toBeInstanceOf(Error);
    expect(String(error.message)).toContain('the backend must not start');
    expect(String(error.message)).toContain(`workspace ${WS2}: 1 project node(s) for 1 project(s), 2 task node(s) for 3 board task(s)`);
    expect(lines.some((l) => l.includes(`workspace ${WS2}: 1 project node(s) for 1 project(s), 2 task node(s) for 3 board task(s)`))).toBe(true);
    // The other workspace is not reported.
    expect(String(error.message)).not.toContain(WS1);
    // Not recorded as executed: the next boot runs it again.
    expect(await db.collection('_migrations').countDocuments({ name: '20261126_001_unified_task_tree' })).toBe(0);
    // Nothing after the verification ran.
    expect(await db.collection('apps').countDocuments({ mcaId: 'mca.teros.board-runner' })).toBe(2);
    expect(await db.collection('todo_autoplay_runners').countDocuments({ agentId: 'agent_a1' })).toBe(0);
    expect(await snapshot(db)).toBe(before);

    // Once the collision is gone, the next boot completes it and creates only what was missing.
    await db.collection('todo_nodes').deleteOne({ workspaceId: WS2, nodeId: 'task_qa' });
    await runMigrations(db, { migrations: [entry] });
    expect(await db.collection('_migrations').countDocuments({ name: '20261126_001_unified_task_tree' })).toBe(1);
    expect((await node('task_qa')).kind).toBe('task');
    expect(await db.collection('todo_nodes').countDocuments({})).toBe(3 + 3 + 15);
  });

  it('[UTT-AC-25] a board whose document has no workspaceId migrates into the workspace of its project', async () => {
    expect((await db.collection('boards').findOne({ boardId: 'board_two' }))!.workspaceId).toBeUndefined();
    expect((await db.collection('boards').findOne({ boardId: 'board_old' }))!.workspaceId).toBeUndefined();
    await migrateBoardsIntoTree(db);
    for (const id of ['task_qa', 'task_lost_column', 'task_two_done']) {
      expect(await node(id)).toMatchObject({ workspaceId: WS2, parentId: 'proj_two' });
    }
    expect(await node('task_old')).toMatchObject({ workspaceId: WS1, parentId: 'proj_old' });
    expect(await db.collection('todo_nodes').countDocuments({ workspaceId: { $exists: false } })).toBe(0);
    expect(await db.collection('todo_nodes').countDocuments({ workspaceId: null })).toBe(0);
  });

  it('[UTT-AC-29] a board task that reached done 40 days ago is in the tree as done and not archived; the first check archives it', async () => {
    await migrateBoardsIntoTree(db);
    const done = await node('task_done_40');
    expect(done.state).toBe('done');
    expect(done.archived).toBeUndefined();
    // Its completion is the moment it entered the done column, not its last update.
    expect(done.completedAt).toBe(Date.parse(iso(40)));
    // The move recorded only in the board's events.
    expect((await node('task_done_events')).completedAt).toBe(Date.parse(iso(25)));
    // No record of the move: its last update.
    expect((await node('task_done_unknown')).completedAt).toBe(Date.parse(iso(7)));
    expect((await node('task_todo')).completedAt).toBeUndefined();

    const { archived } = await autoArchiveDoneTasks(db, NOW);
    expect(archived).toBe(2);
    const after = await node('task_done_40');
    expect(after.archived).toBe(true);
    expect(after.log.at(-1)).toMatchObject({ text: 'Archived automatically: done for 15 days or more', actor: { kind: 'system' } });
    expect((await node('task_done_events')).archived).toBe(true);
    // Done 7 and 2 days ago: they stay.
    expect((await node('task_done_unknown')).archived).toBeUndefined();
    expect((await node('task_two_done')).archived).toBeUndefined();
  });

  it('[UTT-AC-30] the runner the migration leaves for an agent that played on a board has pickUnplanned on and starts a migrated pending task that has no planned day; a runner the agent already had gets pickUnplanned false', async () => {
    // A board task waiting in To Do for the agent that plays on the board.
    await db.collection('tasks').insertOne(
      task({ taskId: 'task_a1_todo', boardId: 'board_one', columnId: 'c1_todo', title: 'Next for Ada', position: 7, assignedAgentId: 'agent_a1' }),
    );

    // As the boot runs them: the unified tree first, then the backfill of the new runner field.
    const names = MIGRATIONS.map((m) => m.name);
    // The backfill runs after the tree migration; another migration may sit between them.
    expect(names.indexOf('20261126_003_runner_pick_unplanned')).toBeGreaterThan(names.indexOf('20261126_001_unified_task_tree'));
    const entries = MIGRATIONS.filter((m) => m.name.startsWith('20261126_'));
    // Later migrations of the same day may follow; these run first, in this order.
    expect(entries.map((m) => m.name).slice(0, 4)).toEqual([
      '20261126_001_unified_task_tree',
      '20261126_002_automate_columns_to_states',
      '20261126_003_runner_pick_unplanned',
      '20261126_004_tasks_app_everywhere',
    ]);
    await runMigrations(db, { migrations: entries });

    const runners = db.collection('todo_autoplay_runners');
    expect(await runners.findOne({ agentId: 'agent_a1' })).toMatchObject({ workspaceId: WS1, playEnabled: true, slots: 3, scopeNodeId: null, pickUnassigned: false, pickUnplanned: true });
    expect(await runners.findOne({ agentId: 'agent_b1' })).toMatchObject({ workspaceId: WS2, playEnabled: true, pickUnplanned: true });
    // The runner the agent already had: unchanged, plus the default of the new field.
    expect(await runners.findOne({ agentId: 'agent_a3' }, { projection: { _id: 0 } })).toEqual({
      workspaceId: WS1, agentId: 'agent_a3', slots: 1, playEnabled: false, scopeNodeId: 'tn_existing_group', pickUnassigned: true, pickUnplanned: false,
      createdAt: new Date(NOW - DAY), updatedAt: new Date(NOW - DAY),
    });
    expect(await runners.countDocuments({ pickUnplanned: { $exists: false } })).toBe(0);

    // The migrated task: pending, assigned, no planned day.
    const waiting = await node('task_a1_todo');
    expect(waiting).toMatchObject({ state: 'pending', assignee: { kind: 'agent', id: 'agent_a1' } });
    expect(waiting.plannedFor).toBeUndefined();

    // The Tasks autoplay starts it for that runner.
    let channelSeq = 0;
    const wake = mock(async () => {});
    const channelManager = {
      createChannel: mock(async (): Promise<Any> => ({ channelId: `ch_utt_ac30_${++channelSeq}` })),
      saveMessage: mock(async () => {}),
      createMessageId: () => `msg_${Date.now()}_${Math.random()}`,
      getChannel: mock(async (channelId: string): Promise<Any> => db.collection('channels').findOne({ channelId })),
      getUserSender: mock(async (userId: string): Promise<Any> => ({ type: 'user', id: userId, name: userId })),
    };
    const svc = new TodoAutoplayService(db, { broadcastToTopic: () => {} } as Any, channelManager as Any, 2);
    svc.setWakeUpCallback(wake as Any);
    try {
      await svc.scheduleAgentTasks(WS1, 'agent_a1');
    } finally {
      svc.stopPeriodicScheduler();
    }
    const started = await node('task_a1_todo');
    expect(started.state).toBe('working');
    expect(started.channelId).toMatch(/^ch_utt_ac30_/);
    expect(started.log.map((e: Any) => e.text)).toContain('Autoplay: started by Ada');
    // Starting it did not plan it.
    expect(started.plannedFor).toBeUndefined();
    // The same task is not started for a runner without the setting.
    await db.collection('todo_nodes').updateOne({ nodeId: 'task_a1_todo' }, { $set: { state: 'pending', running: false }, $unset: { channelId: '' } });
    await runners.updateOne({ agentId: 'agent_a1' }, { $set: { pickUnplanned: false } });
    const off = new TodoAutoplayService(db, { broadcastToTopic: () => {} } as Any, channelManager as Any, 2);
    off.setWakeUpCallback(wake as Any);
    await off.scheduleAgentTasks(WS1, 'agent_a1');
    expect((await node('task_a1_todo')).state).toBe('pending');
  });

  it('[UTT-AC-12] with the board autoplay removed, a Tasks runner starts a pending task that came from a board', async () => {
    // The board autoplay is gone: no module, no container token, nothing in the boot that starts it.
    const src = join(import.meta.dir, '../../src');
    expect(existsSync(join(src, 'services/autoplay-service.ts'))).toBe(false);
    expect(Object.keys(Tokens)).not.toContain('AutoplayService');
    for (const file of ['bootstrap/server-bootstrap.ts', 'bootstrap/container-setup.ts', 'container/bootstrap.ts', 'services/resume-service.ts']) {
      expect(readFileSync(join(src, file), 'utf8')).not.toMatch(/services\/autoplay-service|\bAutoplayService\b(?<!TodoAutoplayService)/);
    }

    await db.collection('tasks').insertOne(
      task({ taskId: 'task_ac12', boardId: 'board_one', columnId: 'c1_todo', title: 'Waiting on the board', position: 7, assignedAgentId: 'agent_a1' }),
    );
    await runMigrations(db, { migrations: MIGRATIONS.filter((m) => m.name.startsWith('20261126_')) });
    expect((await node('task_ac12')).state).toBe('pending');

    const channelManager = {
      createChannel: mock(async (): Promise<Any> => ({ channelId: 'ch_utt_ac12' })),
      saveMessage: mock(async () => {}),
      createMessageId: () => `msg_${Date.now()}_${Math.random()}`,
      getChannel: mock(async (channelId: string): Promise<Any> => db.collection('channels').findOne({ channelId })),
      getUserSender: mock(async (userId: string): Promise<Any> => ({ type: 'user', id: userId, name: userId })),
    };
    const svc = new TodoAutoplayService(db, { broadcastToTopic: () => {} } as Any, channelManager as Any, 2);
    svc.setWakeUpCallback(mock(async () => {}) as Any);
    await svc.scheduleAgentTasks(WS1, 'agent_a1');
    const started = await node('task_ac12');
    expect(started.state).toBe('working');
    expect(started.channelId).toBe('ch_utt_ac12');
  });

  it('[UTT-AC-33] a migrated workflow task whose output schema is a list and has no output yet accepts a list as its output and its gate passes', async () => {
    const leadsSchema = {
      name: 'Leads',
      title: 'Leads',
      type: 'object',
      isArray: true,
      properties: { email: { name: 'email', type: 'text', label: 'Email', required: true } },
    };
    await db.collection('tasks').insertOne(
      task({
        taskId: 'task_leads', boardId: 'board_one', columnId: 'c1_in_progress', title: 'Find leads', position: 9,
        output: { schemaId: 'art_leads', schema: leadsSchema },
        workflowExecutionId: 'exec_leads', workflowNodeId: 'n_action',
        workflowOutputGate: { gateId: 'g_action_out', schemaId: 'art_leads' },
      }),
    );
    await migrateBoardsIntoTree(db, new Date());

    // The list is not turned into one form.
    const migrated = await node('task_leads');
    expect(migrated.expectedOutput).toBeUndefined();
    expect(migrated.output).toBeNull();

    // The task accepts a list as its output…
    const leads = [{ email: 'a@x.io' }, { email: 'b@x.io' }];
    const res: Any = await todoCapability.actions['set-output'](
      { mcaId: MCA_ID, appId: 'app_todo_1' } as Any,
      db,
      { nodeId: 'task_leads', output: { format: 'markdown', markdown: `\`\`\`json\n${JSON.stringify(leads, null, 2)}\n\`\`\`` }, callerUserId: 'user_mig_owner' },
    );
    expect(res.node.output.format).toBe('markdown');

    // …and its output gate (a list of Leads) passes.
    const delivered = await node('task_leads');
    const data = gateDataOfTask(delivered);
    expect(data).toEqual(leads);
    expect(validateArtifactSchema(data, leadsSchema as Any).valid).toBe(true);
  });

  it('[UTT-AC-31] an archived board task with the note "duplicate" has a log entry "Archive note: duplicate"', async () => {
    await db.collection('tasks').insertMany([
      task({ taskId: 'task_dup', boardId: 'board_one', columnId: 'c1_todo', title: 'Duplicate', position: 8, archived: true, archiveNote: 'duplicate', priority: 'low' }),
      // A note left on a task that is not archived (restored since) is not an archive note of an archived task.
      task({ taskId: 'task_restored', boardId: 'board_one', columnId: 'c1_todo', title: 'Restored', position: 9, archived: false, archiveNote: 'by mistake' }),
    ]);
    const at = new Date();
    await migrateBoardsIntoTree(db, at);

    const dup = await node('task_dup');
    expect(dup.archived).toBe(true);
    const notes = dup.log.filter((e: Any) => e.text.startsWith('Archive note'));
    expect(notes).toEqual([{ timestamp: at.getTime(), text: 'Archive note: duplicate', actor: { kind: 'system' } }]);
    expect(dup.archiveNote).toBeUndefined();
    // The seeded archived task carries its own note.
    expect((await node('task_archived')).log.map((e: Any) => e.text)).toContain('Archive note: obsolete');
    // No note, or not archived: no entry.
    expect((await node('task_restored')).log.some((e: Any) => e.text.startsWith('Archive note'))).toBe(false);
    expect((await node('task_todo')).log.some((e: Any) => e.text.startsWith('Archive note'))).toBe(false);
    expect(await db.collection('todo_nodes').countDocuments({ 'log.text': /^Archive note/ })).toBe(2);

    // A second run adds no second entry.
    await migrateBoardsIntoTree(db, new Date(at.getTime() + 60_000));
    expect((await node('task_dup')).log.filter((e: Any) => e.text.startsWith('Archive note')).length).toBe(1);
  });

  it('[UTT-AC-32] a board subscription to task completion becomes a tree subscription of the same subscriber limited to the project node, and completing a task of that project calls it; a second run creates no second subscription', async () => {
    const created = new Date(NOW - 5 * DAY);
    const later = new Date(NOW - 4 * DAY);
    await db.collection('channels').insertMany([
      { channelId: 'ch_sub_done', userId: 'user_mig_owner', workspaceId: WS1, agentId: 'agent_a1' },
      { channelId: 'ch_sub_all', userId: 'user_mig_owner2', workspaceId: WS2, agentId: 'agent_b1' },
    ]);
    await db.collection('board_subscriptions').insertMany([
      // Task completion on the board: a move into the done column.
      { subscriptionId: 'bsub_done', boardId: 'board_one', channelId: 'ch_sub_done', agentId: 'agent_a1', filter: { eventTypes: ['board.task_moved'], columnIds: ['c1_done'] }, createdAt: created, updatedAt: later },
      // No filter: every board event.
      { subscriptionId: 'bsub_all', boardId: 'board_two', channelId: 'ch_sub_all', agentId: 'agent_b1', filter: {}, createdAt: created, updatedAt: created },
      // Only an event with no equivalent in the tree.
      { subscriptionId: 'bsub_archived', boardId: 'board_one', channelId: 'ch_sub_arch', agentId: 'agent_a2', filter: { eventTypes: ['board.task_archived'] }, createdAt: created, updatedAt: created },
      // Mixed events and the other filters.
      {
        subscriptionId: 'bsub_filters', boardId: 'board_one', channelId: 'ch_sub_filters', agentId: 'agent_a2',
        filter: { eventTypes: ['board.task_assigned', 'board.task_archived', 'board.task_updated'], wakeUpOn: ['board.task_assigned'], agentIds: ['agent_a1'], taskIds: ['task_full'], tags: ['design'] },
        createdAt: created, updatedAt: created,
      },
      // The same conversation watching a second board of the workspace, subscribed later.
      { subscriptionId: 'bsub_second_board', boardId: 'board_old', channelId: 'ch_sub_done', agentId: 'agent_a1', filter: {}, createdAt: later, updatedAt: later },
      // A board that no longer exists.
      { subscriptionId: 'bsub_orphan', boardId: 'board_gone', channelId: 'ch_sub_orphan', agentId: 'agent_a1', filter: {}, createdAt: created, updatedAt: created },
    ]);
    const boardSubsBefore = JSON.stringify(await db.collection('board_subscriptions').find({}).sort({ _id: 1 }).toArray());

    const warnings: string[] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(' '));
    };
    let result: Any;
    try {
      result = await migrateBoardsIntoTree(db);
    } finally {
      console.warn = originalWarn;
    }
    expect(result).toMatchObject({ subscriptionsCreated: 3, subscriptionsWithoutEvents: 1, subscriptionsConflicting: 1, subscriptionsOrphan: 1 });

    const subs = db.collection('todo_subscriptions');
    const read = (subscriptionId: string) => subs.findOne({ subscriptionId }, { projection: { _id: 0 } });
    // The same subscriber, limited to the node of the board's project, with the tree's events of a column move.
    expect(await read('bsub_done')).toEqual({
      subscriptionId: 'bsub_done',
      workspaceId: WS1,
      channelId: 'ch_sub_done',
      agentId: 'agent_a1',
      filter: {
        groupNodeIds: ['proj_one'],
        eventTypes: ['task_started', 'task_completed', 'task_blocked', 'task_state_changed'],
        states: ['done'],
      },
      createdAt: created,
      updatedAt: later,
    });
    expect((await node('proj_one')).kind).toBe('project');
    // Every board event: the tree events that have a board name, in the workspace of the project.
    const all = await read('bsub_all');
    expect(all).toMatchObject({ workspaceId: WS2, channelId: 'ch_sub_all', agentId: 'agent_b1' });
    expect(all!.filter).toEqual({
      groupNodeIds: ['proj_two'],
      eventTypes: [
        'task_created', 'task_started', 'task_completed', 'task_blocked', 'task_state_changed', 'task_assigned', 'task_unassigned',
        'task_updated', 'task_output_delivered', 'task_progress', 'agent_play_changed', 'agent_slots_changed', 'dependency_added', 'dependency_removed',
      ],
    });
    // Events with no equivalent are left out; the filters the tree has are carried.
    expect((await read('bsub_filters'))!.filter).toEqual({
      groupNodeIds: ['proj_one'],
      eventTypes: ['task_assigned', 'task_unassigned', 'task_updated', 'task_output_delivered'],
      wakeUpOn: ['task_assigned', 'task_unassigned'],
      nodeIds: ['task_full'],
      assigneeIds: ['agent_a1'],
    });
    expect(warnings.some((w) => w.includes('bsub_filters') && w.includes('tag'))).toBe(true);
    // Left with no event: not created, and named in the log.
    expect(await read('bsub_archived')).toBeNull();
    expect(warnings.some((w) => w.includes('bsub_archived') && w.includes('no event with an equivalent in the tree'))).toBe(true);
    // Not created either: a second subscription of the same conversation, a board without a project.
    expect(await read('bsub_second_board')).toBeNull();
    expect(await read('bsub_orphan')).toBeNull();
    expect(await subs.countDocuments({})).toBe(3);

    // The mapping is the inverse of the names the tree's events are recorded under.
    for (const [boardEvent, treeEvents] of Object.entries(BOARD_EVENT_TO_TREE_EVENTS)) {
      for (const treeEvent of treeEvents) {
        const recorded = recordedEventOf(treeEvent as Any, { state: treeEvent === 'task_completed' ? 'done' : 'pending', fields: [] });
        expect(recorded).not.toBeNull();
        const expectedFamily: Record<string, string[]> = {
          'board.task_moved': ['task.started', 'task.completed', 'task.blocked', 'task.moved'],
          'board.task_assigned': ['task.assigned', 'task.unassigned'],
          'board.task_created': ['task.created'],
          'board.task_updated': ['task.updated'],
          'board.task_progress_note': ['task.progress_note'],
          'board.agent_play_changed': ['board.agent_play_changed'],
          'board.agent_slots_changed': ['board.agent_slots_changed'],
          'board.dependency_added': ['task.dependency_added'],
          'board.dependency_removed': ['task.dependency_removed'],
        };
        expect(expectedFamily[boardEvent]).toContain(recorded!.eventType);
      }
    }
    // The tree events with no board name are in no list.
    const mapped = new Set(Object.values(BOARD_EVENT_TO_TREE_EVENTS).flat());
    for (const none of ['task_planned', 'task_moved', 'global_play_changed', 'task_deleted']) expect(mapped.has(none)).toBe(false);

    // Completing a task of that project calls the subscriber; a task outside the project does not.
    const service = new TodoSubscriptionService(db);
    const injected: Any[] = [];
    service.setEventInjector(async (event) => {
      injected.push(event);
      return { success: true };
    });
    const previousDeps = { ...getMcaActionDeps() } as Any;
    setMcaActionDeps({ todoSubscriptions: service } as Any);
    try {
      const ctx = { mcaId: MCA_ID, appId: 'app_todo_1' };
      await todoCapability.actions['set-state'](ctx, db, { callerUserId: 'user_mig_owner', nodeId: 'task_review', state: 'done' });
      await todoCapability.actions['set-state'](ctx, db, { callerUserId: 'user_mig_owner', nodeId: 'tn_existing_task', state: 'done' });
      for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    } finally {
      setMcaActionDeps(previousDeps);
    }
    const delivered = injected.filter((e) => e.channelId === 'ch_sub_done');
    expect(delivered.length).toBe(1);
    expect(delivered[0].metadata).toMatchObject({ todoEventType: 'task_completed', nodeId: 'task_review', state: 'done' });
    expect(injected.some((e) => e.metadata.nodeId === 'tn_existing_task')).toBe(false);

    // A second run creates no second subscription and rewrites none.
    const subsAfterFirst = JSON.stringify(await subs.find({}).sort({ _id: 1 }).toArray());
    const second = await migrateBoardsIntoTree(db, new Date(Date.now() + 60_000));
    expect(second.subscriptionsCreated).toBe(0);
    expect(await subs.countDocuments({})).toBe(3);
    expect(JSON.stringify(await subs.find({}).sort({ _id: 1 }).toArray())).toBe(subsAfterFirst);
    // The board subscriptions are only read.
    expect(JSON.stringify(await db.collection('board_subscriptions').find({}).sort({ _id: 1 }).toArray())).toBe(boardSubsBefore);
  });

  it('[UTT-AC-24] the statistics index by board is dropped so the tree can key them by workspace and project', async () => {
    const stats = db.collection('board_daily_stats');
    await stats.createIndex({ boardId: 1, date: 1 }, { unique: true, name: 'boardId_date_unique' });
    await migrateBoardsIntoTree(db);
    expect((await stats.indexes()).map((i) => i.name)).not.toContain('boardId_date_unique');
    await migrateBoardsIntoTree(db);
  });
});

describe('20261126_001_unified_task_tree — production size (UTT-NFR-2)', () => {
  it('migrates a database of the size measured in production in under 60 seconds', async () => {
    const perf = client.db(PERF_DB_NAME);
    try {
      const WORKSPACES = 333;
      const PROJECTS = 667;
      const TASKS = 8492;
      const projects: Any[] = [];
      const boards: Any[] = [];
      for (let p = 0; p < PROJECTS; p++) {
        const ws = `ws_perf_${p % WORKSPACES}`;
        projects.push({ projectId: `proj_perf_${p}`, workspaceId: ws, name: `Project ${p}`, context: 'x'.repeat(500), boardId: `board_perf_${p}`, status: p % 4 === 0 ? 'archived' : 'active', createdAt: iso(300 - (p % 200)), updatedAt: iso(10) });
        boards.push({ boardId: `board_perf_${p}`, projectId: `proj_perf_${p}`, ...(p % 4 === 0 ? {} : { workspaceId: ws }), columns: columns(`cp${p}`, DEFAULT), createdAt: iso(300), updatedAt: iso(300) });
      }
      const tasks: Any[] = [];
      const events: Any[] = [];
      const slugs = DEFAULT.map(([, s]) => s);
      for (let t = 0; t < TASKS; t++) {
        const p = t % PROJECTS;
        const slug = slugs[t % slugs.length];
        tasks.push(task({
          taskId: `task_perf_${t}`, boardId: `board_perf_${p}`, columnId: `cp${p}_${slug}`, position: t, title: `Task ${t}`,
          description: 'd'.repeat(300), instructions: 'i'.repeat(1500), tags: ['Alpha', 'beta'], archived: t % 8 === 0,
          assignedAgentId: `agent_perf_${t % 50}`, dependencies: t >= PROJECTS && t % 7 === 0 ? [`task_perf_${t - PROJECTS}`] : [],
          ...(t >= PROJECTS && t % 28 === 0 ? { parentTaskId: `task_perf_${t - PROJECTS}` } : {}),
          progressNotes: Array.from({ length: 4 }, (_, i) => ({ text: `note ${i} ${'n'.repeat(200)}`, actor: `agent_perf_${t % 50}`, timestamp: iso(20 - i) })),
          activity: Array.from({ length: 8 }, (_, i) => ({ eventType: i % 2 ? 'moved' : 'updated', actor: 'user_perf', timestamp: iso(30 - i), details: { fromColumn: 'To Do', toColumn: 'Done', field: 'title' } })),
        }));
        for (let e = 0; e < 8; e++) {
          events.push({ eventId: `bevt_perf_${t}_${e}`, boardId: `board_perf_${p}`, projectId: `proj_perf_${p}`, workspaceId: `ws_perf_${p % WORKSPACES}`, taskId: `task_perf_${t}`, taskTitle: `Task ${t}`, eventType: e % 2 ? 'task.moved' : 'task.updated', actor: 'user_perf', timestamp: iso(30 - e), details: { toColumn: 'Done' } });
        }
      }
      const existing: Any[] = Array.from({ length: 1349 }, (_, i) => ({
        workspaceId: `ws_perf_${i % WORKSPACES}`, nodeId: `tn_perf_${i}`, parentId: null, text: `Node ${i}`, description: '', instructions: '', completed: false, collapsed: false, position: i, log: [], createdAt: i, updatedAt: i,
      }));
      const relationships: Any[] = Array.from({ length: 570 }, (_, i) => ({ agentId: `agent_perf_${i % 50}`, projectId: `proj_perf_${i}`, slots: 1 + (i % 3), playEnabled: i % 3 !== 0 }));
      await perf.collection('projects').insertMany(projects);
      await perf.collection('boards').insertMany(boards);
      await perf.collection('tasks').insertMany(tasks);
      await perf.collection('board_events').insertMany(events);
      await perf.collection('todo_nodes').insertMany(existing);
      await perf.collection('todo_nodes').createIndex({ workspaceId: 1, nodeId: 1 }, { unique: true });
      await perf.collection('agent_project_relationships').insertMany(relationships);

      const startedAt = Date.now();
      const result = await migrateBoardsIntoTree(perf);
      const elapsed = Date.now() - startedAt;
      console.log(`[unified-task-tree] production-sized migration: ${elapsed} ms (${result.projects} projects, ${result.tasks} tasks, ${result.workspaces} workspaces)`);
      expect(result).toMatchObject({ workspaces: WORKSPACES, projects: PROJECTS, tasks: TASKS, projectNodesCreated: PROJECTS, taskNodesCreated: TASKS });
      expect(elapsed).toBeLessThan(60_000);
      expect(await perf.collection('todo_nodes').countDocuments({})).toBe(1349 + PROJECTS + TASKS);

      const again = Date.now();
      const second = await migrateBoardsIntoTree(perf);
      expect(second).toMatchObject({ projectNodesCreated: 0, taskNodesCreated: 0 });
      expect(Date.now() - again).toBeLessThan(60_000);
    } finally {
      await perf.dropDatabase();
    }
  }, 180_000);
});
