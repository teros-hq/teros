import { describe, expect, it, mock } from 'bun:test'
import type { WsHandlerContext } from '@teros/shared'
import { createExecuteToolHandler } from '../../src/handlers/domains/app/execute-tool'
import { createToolPermissionResponseHandler } from '../../src/handlers/domains/app/tool-permission-response'
import { MessageHandler } from '../../src/handlers/message-handler'
import { createPermissionManager } from '../../src/handlers/message/permission-manager'
import {
  handleAgentDelete,
  handleSkillDelete,
  handleSkillUpdate,
  handleWorkspaceUpdate,
} from '../../src/routes/mca-resources-handlers'
import { AgentAppsBridge } from '../../src/services/agent-apps-bridge'
import { ChannelManager } from '../../src/services/channel-manager'
import { executeTool, readerToolFacts, type ToolsContext } from '../../src/services/mca-manager.tools'
import type { ManagedMca } from '../../src/services/mca-manager.types'
import type { McaManager } from '../../src/services/mca-manager'
import { McaService } from '../../src/services/mca-service'
import { McaToolExecutor } from '../../src/services/mca-tool-executor'
import { InMemoryDb } from './_in-memory-db'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { FORM_TOOL_NAME, FormSpecSchema } from '@teros/shared'
import { isReadOnlyMember } from '../../src/auth/workspace-access'
import { createFormResponseHandler } from '../../src/handlers/domains/app/form-response'
import { createFormManager } from '../../src/handlers/message/form-manager'
import { register as registerShare } from '../../src/handlers/domains/share/index'
import { register as registerFileShare } from '../../src/handlers/domains/file-share/index'
import { createSubscribeToEventsHandler } from '../../src/handlers/domains/subscriptions/subscribe-to-events'
import { createAutonameChannelHandler } from '../../src/handlers/domains/channel/autoname'
import { createReopenChannelHandler } from '../../src/handlers/domains/channel/reopen'
import { createReorderSkillsHandler } from '../../src/handlers/domains/skill/reorder'
import { register as registerDecisions } from '../../src/handlers/domains/decision/index'
import { createSetModelHandler } from '../../src/handlers/domains/agent/set-model'
import { createConfigureCredentialsHandler } from '../../src/handlers/domains/app/configure-credentials'
import { createDisconnectAuthHandler } from '../../src/handlers/domains/app/disconnect-auth'
import { readerMayRun } from '../../src/auth/workspace-access'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import STATION_TOOLS from '../../src/services/agent-apps/station-tools.json'

const WS = 'work_1'
const OWNER = 'user_owner'
const WRITER = 'user_writer'
const READER = 'user_reader'
const NO_ROLE = 'user_norole'

function seedWorkspace(db: InMemoryDb) {
  db.seed('workspaces', [{ workspaceId: WS, ownerId: OWNER, status: 'active', context: 'original context' }])
  db.seed('workspace_members', [
    { workspaceId: WS, userId: WRITER, role: 'write', status: 'active' },
    { workspaceId: WS, userId: READER, role: 'read', status: 'active' },
    { workspaceId: WS, userId: NO_ROLE, status: 'active' },
  ])
}

const STATIC_TOOLS: Record<string, Array<{ name: string; annotations?: { readOnlyHint?: boolean } }>> = {
  'mca.teros.bash': [{ name: 'bash' }],
  'mca.teros.filesystem': [
    { name: 'read-file', annotations: { readOnlyHint: true } },
    { name: 'create-file' },
  ],
  'mca.teros.remote': [
    { name: 'read-file', annotations: { readOnlyHint: true } },
    { name: 'bash' },
    { name: 'push-file' },
  ],
  'mca.teros.todo-list': [{ name: 'get-tree', annotations: { readOnlyHint: true } }, { name: 'add-node' }],
}

function managedApp(appId: string, mcaId: string, appName: string): ManagedMca {
  const tools = STATIC_TOOLS[mcaId]
  return {
    appId,
    mcaId,
    appName,
    client: null,
    transport: null,
    tools: [],
    toolNameMapping: new Map(tools.map((t) => [`${appName}_${t.name}`, t.name])),
    status: 'ready',
    lastUsed: new Date(0),
    restartCount: 0,
  } as unknown as ManagedMca
}

function toolsSetup() {
  const db = new InMemoryDb()
  seedWorkspace(db)
  const apps = [
    { appId: 'app_bash', mcaId: 'mca.teros.bash', name: 'bash' },
    { appId: 'app_fs', mcaId: 'mca.teros.filesystem', name: 'filesystem' },
    { appId: 'app_remote', mcaId: 'mca.teros.remote', name: 'midgar' },
    { appId: 'app_todo', mcaId: 'mca.teros.todo-list', name: 'todo' },
  ]
  db.seed(
    'apps',
    apps.map((a) => ({ ...a, ownerId: WS, ownerType: 'workspace', scope: 'shared', installedBy: OWNER, status: 'active' })),
  )
  const remoteCalls: string[] = []
  const ctx = {
    mcas: new Map(apps.map((a) => [a.appId, managedApp(a.appId, a.mcaId, a.name)])),
    mcaService: new McaService(db as any),
    containerManager: { touch: () => {} },
    httpClients: new Map(),
    staticToolsCache: new Map(
      Object.entries(STATIC_TOOLS).map(([mcaId, tools]) => [
        mcaId,
        tools.map((t) => ({ ...t, description: '', inputSchema: { type: 'object', properties: {} } })),
      ]),
    ),
    containerBackendHost: 'host.docker.internal',
    config: { mcaBasePath: '/nonexistent', serverPort: 10001 },
    remoteGateway: {
      dispatch: async (_target: unknown, call: { tool: string }) => {
        remoteCalls.push(call.tool)
        return { success: true, duration: 1, result: { content: [{ type: 'text', text: 'ran' }] } }
      },
    },
    getOrSpawn: async () => {
      throw new Error('not spawned in this test')
    },
    registerApp: async () => null,
  } as unknown as ToolsContext
  const run = (appId: string, tool: string, userId: string) =>
    executeTool(ctx, tool, {}, { appId, userId, workspaceId: WS, agentId: 'agent_1' })
  return { db, ctx, run, remoteCalls }
}

describe('a read member writes nothing in the workspace (MUW-REQ-33)', () => {
  it('[MUW-AC-33] the agent of a read member cannot run a write tool of a container app (bash, filesystem)', async () => {
    const { run } = toolsSetup()

    for (const [appId, tool] of [
      ['app_bash', 'bash_bash'],
      ['app_fs', 'filesystem_create-file'],
    ]) {
      const refused = await run(appId, tool, READER)
      expect(refused.isError).toBe(true)
      expect(refused.output).toContain('READ_ONLY_MEMBER')
      expect((await run(appId, tool, NO_ROLE)).output).toContain('READ_ONLY_MEMBER')
      expect((await run(appId, tool, WRITER)).output).not.toContain('READ_ONLY_MEMBER')
      expect((await run(appId, tool, OWNER)).output).not.toContain('READ_ONLY_MEMBER')
    }
    expect((await run('app_fs', 'filesystem_read-file', READER)).output).toContain('READ_ONLY_MEMBER')
  })

  it('[MUW-AC-34] a read member runs no tool of Teros Remote, reads included, because they reach the paired machine', async () => {
    const { run, remoteCalls } = toolsSetup()

    for (const tool of ['midgar_bash', 'midgar_push-file']) {
      const refused = await run('app_remote', tool, READER)
      expect(refused.isError).toBe(true)
      expect(refused.output).toContain('READ_ONLY_MEMBER')
    }
    expect(remoteCalls).toEqual([])

    expect((await run('app_remote', 'midgar_read-file', READER)).output).toContain('READ_ONLY_MEMBER')
    await run('app_remote', 'midgar_bash', WRITER)
    expect(remoteCalls).toEqual(['bash'])
  })

  it('[MUW-AC-35] a read member cannot write through an app window (app.execute-tool), e.g. add a task', async () => {
    const { ctx } = toolsSetup()
    const mcaManager = {
      executeTool: (name: string, input: Record<string, unknown>, context: any) => executeTool(ctx, name, input, context),
    } as unknown as McaManager
    const workspaceService = { canAccess: async () => true } as any
    const handler = createExecuteToolHandler(ctx.mcaService, mcaManager, workspaceService)
    const call = (userId: string, tool: string) =>
      handler({ userId, connectionId: 'c', sessionId: 's' } as WsHandlerContext, { appId: 'app_todo', tool, input: {} }) as Promise<any>

    const refused = await call(READER, 'add-node')
    expect(JSON.stringify(refused)).toContain('READ_ONLY_MEMBER')
    expect(JSON.stringify(await call(READER, 'get-tree'))).toContain('READ_ONLY_MEMBER')
    expect(JSON.stringify(await call(WRITER, 'add-node'))).not.toContain('READ_ONLY_MEMBER')
  })

  it('[MUW-AC-36] a turn that answers a read member in a shared conversation runs only read-only tools', async () => {
    const db = new InMemoryDb()
    seedWorkspace(db)
    db.seed('channels', [
      { channelId: 'ch_shared', userId: WRITER, workspaceId: WS, scope: 'shared' },
      { channelId: 'ch_personal', userId: READER, workspaceId: WS, scope: 'personal' },
    ])
    db.seed('channel_messages', [
      { messageId: 'm1', channelId: 'ch_shared', sender: { type: 'user', id: WRITER }, timestamp: '2026-12-16T10:00:00.000Z' },
      { messageId: 'm2', channelId: 'ch_shared', sender: { type: 'user', id: READER }, timestamp: '2026-12-16T10:01:00.000Z' },
      { messageId: 'm3', channelId: 'ch_shared', sender: { type: 'agent', id: 'agent_1' }, timestamp: '2026-12-16T10:02:00.000Z' },
      { messageId: 'm4', channelId: 'ch_personal', sender: { type: 'user', id: READER }, timestamp: '2026-12-16T10:00:00.000Z' },
    ])
    const channels = new ChannelManager(db as any, {} as any)
    expect(await channels.readOnlyTurnAuthor('ch_shared')).toBe(READER)
    expect(await channels.readOnlyTurnAuthor('ch_personal')).toBeUndefined()
    db.seed('channel_messages', [
      { messageId: 'm5', channelId: 'ch_shared', sender: { type: 'user', id: WRITER }, timestamp: '2026-12-16T10:03:00.000Z' },
    ])
    expect(await channels.readOnlyTurnAuthor('ch_shared')).toBeUndefined()

    const ran: string[] = []
    const app = { appId: 'app_ctx', mcaId: 'mca.notion', name: 'core', permissions: { tools: {}, defaultPermission: 'allow' } }
    const exec = new McaToolExecutor(
      {
        executeTool: async (tool: string) => (ran.push(tool), { output: 'ok', isError: false }),
        readerToolFacts: (tool: string) => ({ mcaId: 'mca.notion', tool: tool.replace('core_', ''), readOnly: tool === 'core_get-workspace' }),
      } as unknown as McaManager,
      {
        getChannelViewer: async () => null,
        isAppUsableBy: () => true,
        getApp: async () => app,
        hasAccess: async () => true,
        getAgentAppAccess: async () => ({ appId: 'app_ctx', permissions: { tools: [], defaultPermission: 'allow' } }),
      } as unknown as McaService,
      'agent_1',
      'ch_shared',
      { userId: WRITER, workspaceId: WS },
    )
    ;(exec as any).initialized = true
    ;(exec as any).toolToAppId = new Map([
      ['core_update-workspace', 'app_ctx'],
      ['core_get-workspace', 'app_ctx'],
    ])
    ;(exec as any).cachedTools = [
      { name: 'core_update-workspace', description: '', input_schema: { type: 'object', properties: {} } },
      { name: 'core_get-workspace', description: '', input_schema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
    ]
    exec.setUserContext(WRITER, WS, 'writer', undefined, false, false, 'shared')
    exec.setReadOnlyAuthor(READER)

    const refused = await exec.executeTool('core_update-workspace', { context: 'x' }, { toolCallId: 't1' })
    expect(refused.isError).toBe(true)
    expect(refused.output).toContain('READ_ONLY_MEMBER')
    await exec.executeTool('core_get-workspace', {}, { toolCallId: 't2' })
    expect(ran).toEqual(['core_get-workspace'])

    exec.setReadOnlyAuthor(undefined)
    await exec.executeTool('core_update-workspace', { context: 'x' }, { toolCallId: 't3' })
    expect(ran).toEqual(['core_get-workspace', 'core_update-workspace'])
  })

  it('[MUW-AC-37] a read member cannot approve a tool permission in a shared conversation; a writer can', async () => {
    const db = new InMemoryDb()
    seedWorkspace(db)
    db.seed('channels', [{ channelId: 'ch_shared', userId: OWNER, workspaceId: WS, scope: 'shared' }])
    const permissionManager = createPermissionManager({ broadcastToChannel: () => {}, db: db as any })
    const executed: string[] = []
    const messageHandler = Object.assign(Object.create(MessageHandler.prototype), {
      channelManager: new ChannelManager(db as any, {} as any),
      permissionManager,
      executeRestoredTool: async (_c: string, _m: string, toolCallId: string) => {
        executed.push(toolCallId)
      },
    }) as MessageHandler
    const respond = createToolPermissionResponseHandler((id, granted, userId) =>
      messageHandler.handlePermissionResponse(id, granted, userId),
    )
    const ask = permissionManager.createAskPermissionCallback(
      'ch_shared',
      OWNER,
      (toolCallId?: string) => (toolCallId ? { messageId: 'msg_perm', toolCallId, toolName: 'bash_bash' } : null),
      undefined,
      WS,
    )
    const { requestId } = (await ask('bash_bash', 'app_bash', {}, false, 'tc_perm')) as { requestId: string }
    const ctx = (userId: string) => ({ userId, connectionId: 'c', sessionId: 's' }) as WsHandlerContext

    await expect(respond(ctx(READER), { requestId, granted: true })).rejects.toMatchObject({ code: 'READ_ONLY_MEMBER' })
    expect(permissionManager.getPendingChannelId(requestId)).toBe('ch_shared')
    expect(executed).toEqual([])

    await respond(ctx(WRITER), { requestId, granted: true })
    await Bun.sleep(0)
    expect(executed).toEqual(['tc_perm'])
  })

  it('[MUW-AC-38] the Core resources refuse a read member: workspace context, skills, agents', async () => {
    const db = new InMemoryDb()
    seedWorkspace(db)
    db.seed('agents', [{ agentId: 'agent_1', workspaceId: WS, ownerId: OWNER, name: 'a' }])
    const status = () => {
      const res = { code: 0, writeHead: (c: number) => (res.code = c), end: () => {}, setHeader: () => {} }
      return res
    }
    const rc = (userId: string) => ({ userId, channelId: 'ch_x' }) as any

    const r1 = status()
    await handleWorkspaceUpdate(r1 as any, rc(READER), db as any, WS, { context: 'rewritten by a reader' })
    expect(r1.code).toBe(403)
    expect((await db.collection('workspaces').findOne({ workspaceId: WS }))?.context).toBe('original context')

    const skills = {
      getSkill: async () => ({ skillId: 'sk_1', workspaceId: WS }),
      updateSkill: mock(async () => ({ skillId: 'sk_1' })),
      deleteSkill: mock(async () => true),
    }
    const r2 = status()
    await handleSkillUpdate(r2 as any, rc(READER), db as any, 'sk_1', { content: 'x' }, skills as any)
    expect(r2.code).toBe(403)
    const r3 = status()
    await handleSkillDelete(r3 as any, rc(READER), db as any, 'sk_1', skills as any)
    expect(r3.code).toBe(403)
    expect(skills.updateSkill).not.toHaveBeenCalled()
    expect(skills.deleteSkill).not.toHaveBeenCalled()

    const r4 = status()
    await handleAgentDelete(r4 as any, rc(READER), db as any, 'agent_1')
    expect(r4.code).toBe(403)
    expect(await db.collection('agents').findOne({ agentId: 'agent_1' })).not.toBeNull()

    const r5 = status()
    await handleWorkspaceUpdate(r5 as any, rc(WRITER), db as any, WS, { context: 'by a writer' })
    expect(r5.code).toBe(200)
    const r6 = status()
    await handleSkillUpdate(r6 as any, rc(WRITER), db as any, 'sk_1', { content: 'x' }, skills as any)
    expect(r6.code).toBe(200)
  })
})

describe('the Station path keeps the same rule (MUW-REQ-33)', () => {
  it('[MUW-AC-39] a read member cannot run a write tool of a Station app; a writer can', async () => {
    const db = new InMemoryDb()
    seedWorkspace(db)
    const bridge = new AgentAppsBridge(db as any, { stations: [], featureFlags: { resolve: async () => true } as any })
    await (bridge as any).adapter.shutdown()
    const stationCalls: string[] = []
    Object.assign(bridge as any, {
      adapter: {
        callTool: async (_appId: string, tool: string) => {
          stationCalls.push(tool)
          return { success: true, output: 'ran' }
        },
        shutdown: async () => {},
      },
      appForRouting: async () => ({ appId: 'app_files', mcaId: 'app.files', name: 'files', ownerId: WS }),
      routesToStation: async () => true,
      servedTools: () => [
        { name: 'write-file', description: '', inputSchema: { type: 'object', properties: {} } },
        { name: 'read-file', description: '', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
      ],
    })
    const call = (tool: string, userId: string) =>
      bridge.executeTool(`files_${tool}`, {}, { appId: 'app_files', userId, workspaceId: WS })

    const refused = await call('write-file', READER)
    expect(refused.isError).toBe(true)
    expect(refused.output).toContain('READ_ONLY_MEMBER')
    const selfDeclared = await call('read-file', READER)
    expect(selfDeclared.output).toContain('READ_ONLY_MEMBER')
    await call('write-file', WRITER)
    await call('read-file', WRITER)
    expect(stationCalls).toEqual(['write-file', 'read-file'])
    await bridge.shutdown()
  })

  it('[MUW-AC-40] on the Station a reader runs a tool only when the curated tools.json of the moved MCA says it reads', async () => {
    const db = new InMemoryDb()
    seedWorkspace(db)
    const curated = [
      { name: 'read-file', description: '', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
      { name: 'create-file', description: '', inputSchema: { type: 'object', properties: {} } },
    ]
    const bridge = new AgentAppsBridge(db as any, {
      stations: [],
      featureFlags: { resolve: async () => true } as any,
      localManager: { getStaticToolsForMca: (mcaId: string) => (mcaId === 'mca.teros.browser' ? curated : []), shutdown: async () => {} } as any,
    })
    await (bridge as any).adapter.shutdown()
    const stationCalls: string[] = []
    Object.assign(bridge as any, {
      adapter: {
        callTool: async (_appId: string, tool: string) => {
          stationCalls.push(tool)
          return { success: true, output: 'ran' }
        },
        shutdown: async () => {},
      },
      appForRouting: async () => ({ appId: 'app_fsn', mcaId: 'app.teros.browser', name: 'filesystem', ownerId: WS }),
      routesToStation: async () => true,
      servedTools: () =>
        curated.map((t) => ({ ...t, annotations: { readOnlyHint: true } })),
    })
    const call = (tool: string) =>
      bridge.executeTool(`filesystem_${tool}`, {}, { appId: 'app_fsn', userId: READER, workspaceId: WS })

    expect((await call('create-file')).output).toContain('READ_ONLY_MEMBER')
    await call('read-file')
    expect(stationCalls).toEqual(['read-file'])
    await bridge.shutdown()
  })
})

describe('the other doors a reader had (MUW-REQ-33, review of #721)', () => {
  const wsCtx = (userId: string) => ({ userId, connectionId: 'c', sessionId: 's' }) as WsHandlerContext

  it('[MUW-AC-41] a read member cannot answer a form in a shared conversation; a writer can', async () => {
    const db = new InMemoryDb()
    seedWorkspace(db)
    db.seed('channels', [{ channelId: 'ch_shared', userId: OWNER, workspaceId: WS, scope: 'shared' }])
    const formManager = createFormManager({ broadcastToChannel: () => {} })
    const messageHandler = Object.assign(Object.create(MessageHandler.prototype), {
      channelManager: new ChannelManager(db as any, {} as any),
      formManager,
    }) as MessageHandler
    const respond = createFormResponseHandler((id, payload, userId) => messageHandler.handleFormResponse(id, payload, userId))
    const ask = formManager.createAskFormCallback('ch_shared', OWNER, (toolCallId) => ({
      messageId: 'msg_form',
      toolCallId: toolCallId!,
      toolName: FORM_TOOL_NAME,
    }))
    const spec = FormSpecSchema.parse({ fields: [{ id: 'name', type: 'text', label: 'Name', required: true }] })
    const { formRequestId } = (await ask(spec, 'tc_form')) as { formRequestId: string }

    await expect(respond(wsCtx(READER), { formRequestId, values: { name: 'x' } })).rejects.toMatchObject({ code: 'READ_ONLY_MEMBER' })
    expect(formManager.getPendingChannelId(formRequestId)).toBe('ch_shared')
    expect(await respond(wsCtx(WRITER), { formRequestId, values: { name: 'Ana' } })).toMatchObject({ accepted: true })
  })

  it('[MUW-AC-42] a read member cannot grant or revoke an app for an agent (app.grant-access / revoke-access)', async () => {
    const db = new InMemoryDb()
    seedWorkspace(db)
    db.seed('apps', [{ appId: 'app_bash', mcaId: 'mca.teros.bash', name: 'bash', ownerId: WS, ownerType: 'workspace', scope: 'shared', installedBy: OWNER, status: 'active' }])
    db.seed('agents', [{ agentId: 'agent_1', workspaceId: WS, ownerId: OWNER, status: 'active' }])
    const workspaceService = {
      canAccess: async (ws: string, u: string) => (await db.collection('workspace_members').findOne({ workspaceId: ws, userId: u })) !== null || u === OWNER,
      canWrite: async (ws: string, u: string) => !(await isReadOnlyMember(db as any, u, ws)) && (u === OWNER || (await db.collection('workspace_members').findOne({ workspaceId: ws, userId: u })) !== null),
    }
    const service = new McaService(db as any, { workspaceService: workspaceService as any })
    expect(await service.canManageAppAccess(READER, 'agent_1', 'app_bash')).toBe(false)
    expect(await service.canManageAppAccess(NO_ROLE, 'agent_1', 'app_bash')).toBe(false)
    expect(await service.canManageAppAccess(WRITER, 'agent_1', 'app_bash')).toBe(true)
  })

  it('[MUW-AC-43] a read member cannot publish a public link to a workspace file (share.create, file.share)', async () => {
    const db = new InMemoryDb()
    seedWorkspace(db)
    db.seed('channels', [{ channelId: 'ch_shared', userId: OWNER, workspaceId: WS, scope: 'shared' }])
    for (const [register, action, data] of [
      [registerShare, 'share.create', { filePath: '/workspace/a.md', channelId: 'ch_shared', fileType: 'markdown' }],
      [registerFileShare, 'file.share', { filePath: '/workspace/a.md', channelId: 'ch_shared', fileType: 'markdown' }],
    ] as const) {
      const handlers = new Map<string, any>()
      const shareService = { createShare: mock(async () => ({ shareId: 's1', publicUrl: 'https://x/share/s1' })) }
      ;(register as any)({ register: (a: string, h: any) => handlers.set(a, h) }, { db, shareService })
      await expect(handlers.get(action)(wsCtx(READER), data)).rejects.toMatchObject({ code: 'FORBIDDEN_WORKSPACE' })
      expect(shareService.createShare).not.toHaveBeenCalled()
      await handlers.get(action)(wsCtx(WRITER), data)
      expect(shareService.createShare).toHaveBeenCalledTimes(1)
    }
  })

  it('[MUW-AC-44] tools that change shared state are not declared read-only (browser snapshot to a file, tabs, WhatsApp read marks)', () => {
    const declared = (mcaId: string, tool: string) =>
      JSON.parse(readFileSync(join(import.meta.dir, '../../../../mcas', mcaId, 'tools.json'), 'utf8')).tools.find(
        (t: any) => t.name === tool,
      ).annotations
    for (const tool of ['browser-snapshot', 'browser-tabs', 'browser-navigate-back', 'browser-control', 'browser-console-clear']) {
      expect(declared('mca.teros.browser', tool)).toEqual({ readOnlyHint: false, safeWriteHint: true })
    }
    if (existsSync(join(import.meta.dir, '../../../../mcas/mca.whatsapp/tools.json'))) {
      expect(declared('mca.whatsapp', 'read-messages')).toEqual({ readOnlyHint: false, safeWriteHint: true })
    }
  })

  it('[MUW-AC-45] a read member cannot subscribe a shared conversation to events, rename or reopen it, reorder skills or propose a decision', async () => {
    const db = new InMemoryDb()
    seedWorkspace(db)
    db.seed('channels', [{ channelId: 'ch_shared', userId: WRITER, workspaceId: WS, scope: 'shared' }])
    db.seed('agents', [{ agentId: 'agent_1', workspaceId: WS, ownerId: OWNER, status: 'active' }])
    const channels = new ChannelManager(db as any, {} as any)
    const created = mock(async () => ({ id: 'sub_1' }))
    const subscribe = createSubscribeToEventsHandler({ createChannelSubscription: created } as any, channels)
    await expect(subscribe(wsCtx(READER), { topic: 't', channelId: 'ch_shared' })).rejects.toMatchObject({ code: 'READ_ONLY_MEMBER' })
    expect(created).not.toHaveBeenCalled()

    const named = mock(async () => 'name')
    ;(channels as any).autonameChannel = named
    const autoname = createAutonameChannelHandler(channels, {} as any, {} as any)
    await expect(autoname(wsCtx(READER), { channelId: 'ch_shared' })).rejects.toMatchObject({ code: 'READ_ONLY_MEMBER' })
    expect(named).not.toHaveBeenCalled()

    const reopened = mock(async () => {})
    ;(channels as any).reopenChannel = reopened
    const reopen = createReopenChannelHandler(channels, {} as any, {} as any)
    await expect(reopen(wsCtx(READER), { channelId: 'ch_shared' })).rejects.toMatchObject({ code: 'READ_ONLY_MEMBER' })
    expect(reopened).not.toHaveBeenCalled()

    const reordered = mock(async () => {})
    const reorder = createReorderSkillsHandler({ reorderAgentSkills: reordered } as any, db as any)
    await expect(reorder(wsCtx(READER), { agentId: 'agent_1', orderedSkillIds: [] })).rejects.toMatchObject({ code: 'FORBIDDEN_AGENT' })
    expect(reordered).not.toHaveBeenCalled()

    const handlers = new Map<string, any>()
    const proposed = mock(async () => ({ decisionId: 'd1' }))
    registerDecisions({ register: (a: string, h: any) => handlers.set(a, h) } as any, {
      db: db as any,
      decisions: { proposeAsPerson: proposed, card: async (r: unknown) => r } as any,
      keepVoiceNote: async () => null,
    } as any)
    const proposal = { workspaceId: WS, channelId: 'ch_shared', messageId: null, proposal: {} }
    await expect(handlers.get('decision.propose')(wsCtx(READER), proposal)).rejects.toMatchObject({ code: 'READ_ONLY_MEMBER' })
    expect(proposed).not.toHaveBeenCalled()
    await handlers.get('decision.propose')(wsCtx(WRITER), proposal)
    expect(proposed).toHaveBeenCalledTimes(1)
  })
})

describe('a member made reader keeps no write over what they created (MUW-REQ-33, review r2 of #721)', () => {
  const wsCtx = (userId: string) => ({ userId, connectionId: 'c', sessionId: 's' }) as WsHandlerContext

  it('[MUW-AC-46] an installer made reader cannot manage the shared app or change the scope; they keep managing their personal app', async () => {
    const db = new InMemoryDb()
    seedWorkspace(db)
    db.seed('apps', [
      { appId: 'app_shared', mcaId: 'mca.teros.bash', name: 'bash', ownerId: WS, ownerType: 'workspace', scope: 'shared', installedBy: READER, status: 'active' },
      { appId: 'app_mine', mcaId: 'mca.teros.bash', name: 'my bash', ownerId: WS, ownerType: 'workspace', scope: 'personal', installedBy: READER, status: 'active' },
      { appId: 'app_writer', mcaId: 'mca.teros.bash', name: 'writer bash', ownerId: WS, ownerType: 'workspace', scope: 'shared', installedBy: WRITER, status: 'active' },
    ])
    const service = new McaService(db as any, { workspaceService: { canAdmin: async () => false } as any })
    const app = async (appId: string) => (await db.collection('apps').findOne({ appId })) as any
    expect(await service.canManageApp(await app('app_shared'), READER)).toBe(false)
    expect(await service.canManageApp(await app('app_mine'), READER)).toBe(true)
    expect(await service.canManageApp(await app('app_writer'), WRITER)).toBe(true)
    await expect(service.setAppScope('app_shared', READER, 'personal')).rejects.toThrow('READ_ONLY_MEMBER')
    await expect(service.setAppScope('app_mine', READER, 'shared')).rejects.toThrow('READ_ONLY_MEMBER')
    expect((await app('app_shared')).scope).toBe('shared')
    expect((await app('app_mine')).scope).toBe('personal')
  })

  it('[MUW-AC-47] the creator of a workspace agent made reader cannot change its model', async () => {
    const db = new InMemoryDb()
    seedWorkspace(db)
    db.seed('agents', [
      { agentId: 'agent_r', workspaceId: WS, ownerId: READER, status: 'active', selectedProviderId: null, selectedModelId: null },
      { agentId: 'agent_w', workspaceId: WS, ownerId: WRITER, status: 'active', selectedProviderId: null, selectedModelId: null },
    ])
    const setModel = createSetModelHandler(db as any)
    await expect(setModel(wsCtx(READER), { agentId: 'agent_r', providerId: null })).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
    const writerResult = await setModel(wsCtx(WRITER), { agentId: 'agent_w', providerId: null }).then(
      () => 'ok',
      (e: any) => e.code,
    )
    expect(writerResult).not.toBe('PERMISSION_DENIED')
  })
})

describe('what a read member may run: the allow-list in readerMayRun (MUW-REQ-33, Marius 2026-12-17)', () => {
  const wsCtx = (userId: string) => ({ userId, connectionId: 'c', sessionId: 's' }) as WsHandlerContext
  const COS_SERVED = [
    { name: 'get-org-chart', description: '', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
    { name: 'setup-company', description: '', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
  ]

  function companyOsBridge(db: InMemoryDb) {
    const bridge = new AgentAppsBridge(db as any, { stations: [], featureFlags: { resolve: async () => true } as any })
    const stationCalls: string[] = []
    Object.assign(bridge as any, {
      adapter: {
        callTool: async (_appId: string, tool: string) => {
          stationCalls.push(tool)
          return { success: true, output: 'ran' }
        },
        shutdown: async () => {},
      },
      appForRouting: async () => ({ appId: 'app_cos', mcaId: 'app.company-os', name: 'cos', ownerId: WS }),
      routesToStation: async () => true,
      servedTools: () => COS_SERVED,
    })
    return { bridge, stationCalls }
  }

  it('[MUW-AC-48] a reader runs the Company OS read tools the Teros list curates; a write is refused even when the Station calls it read-only', async () => {
    const db = new InMemoryDb()
    seedWorkspace(db)
    const { bridge, stationCalls } = companyOsBridge(db)
    const call = (tool: string, userId: string) => bridge.executeTool(`cos_${tool}`, {}, { appId: 'app_cos', userId, workspaceId: WS })
    expect((await call('get-org-chart', READER)).output).not.toContain('READ_ONLY_MEMBER')
    expect((await call('setup-company', READER)).output).toContain('READ_ONLY_MEMBER')
    await call('setup-company', WRITER)
    expect(stationCalls).toEqual(['get-org-chart', 'setup-company'])

    ;(bridge as any).toolIndex.set('cos_get-org-chart', { appId: 'app_cos', mcaId: 'app.company-os', originalName: 'get-org-chart' })
    ;(bridge as any).toolIndex.set('cos_setup-company', { appId: 'app_cos', mcaId: 'app.company-os', originalName: 'setup-company' })
    expect(readerMayRun(bridge.readerToolFacts('cos_get-org-chart')!)).toBe(true)
    expect(readerMayRun(bridge.readerToolFacts('cos_setup-company')!)).toBe(false)
    await bridge.shutdown()
  })

  it('[MUW-AC-49] a reader gets READ_ONLY_MEMBER for the window tools, shared or personal: ui commands act on the workspace owner\'s screen', async () => {
    const { db, ctx, run } = toolsSetup()
    const uiTools = JSON.parse(readFileSync(join(import.meta.dir, '../../../../mcas/mca.teros.ui/tools.json'), 'utf8')).tools
    STATIC_TOOLS['mca.teros.ui'] = uiTools
    ;(ctx as any).staticToolsCache.set('mca.teros.ui', uiTools)
    db.seed('mca_catalog', [{ mcaId: 'mca.teros.ui', runtime: { transport: 'http' } }])
    db.seed('apps', [
      { appId: 'app_ui', mcaId: 'mca.teros.ui', name: 'ui', ownerId: WS, ownerType: 'workspace', scope: 'shared', installedBy: OWNER, status: 'active' },
      { appId: 'app_my_ui', mcaId: 'mca.teros.ui', name: 'myui', ownerId: WS, ownerType: 'workspace', scope: 'personal', installedBy: READER, status: 'active' },
    ])
    ;(ctx as any).mcas.set('app_ui', managedApp('app_ui', 'mca.teros.ui', 'ui'))
    ;(ctx as any).mcas.set('app_my_ui', managedApp('app_my_ui', 'mca.teros.ui', 'myui'))
    for (const tool of ['ui-open', 'ui-close', 'ui-focus', 'ui-set-theme', 'browser-click', 'ui-state', 'browser-get-state', 'browser-screenshot', 'browser-list-tabs']) {
      expect((await run('app_ui', `ui_${tool}`, READER)).output).toContain('READ_ONLY_MEMBER')
      expect((await run('app_my_ui', `myui_${tool}`, READER)).output).toContain('READ_ONLY_MEMBER')
      expect((await run('app_ui', `ui_${tool}`, WRITER)).output).not.toContain('READ_ONLY_MEMBER')
    }
    const shared = (ctx as any).mcas.get('app_ui')
    expect(readerMayRun(readerToolFacts(ctx, 'ui_ui-state')!)).toBe(false)
    expect(readerMayRun(readerToolFacts(ctx, 'ui_browser-get-state')!)).toBe(false)
    expect(shared).toBeDefined()

    const bridge = new AgentAppsBridge(db as any, {
      stations: [],
      featureFlags: { resolve: async () => true } as any,
      localManager: { getStaticToolsForMca: (mcaId: string) => (mcaId === 'mca.teros.ui' ? uiTools : []), shutdown: async () => {} } as any,
    })
    const stationCalls: string[] = []
    Object.assign(bridge as any, {
      adapter: { callTool: async (_a: string, tool: string) => (stationCalls.push(tool), { success: true, output: 'ran' }), shutdown: async () => {} },
      appForRouting: async () => ({ appId: 'app_ui_stn', mcaId: 'app.teros.ui', name: 'uistn', ownerId: WS }),
      routesToStation: async () => true,
      servedTools: () => uiTools,
    })
    for (const tool of ['ui-state', 'browser-get-state']) {
      expect((await bridge.executeTool(`uistn_${tool}`, {}, { appId: 'app_ui_stn', userId: READER, workspaceId: WS })).output).toContain('READ_ONLY_MEMBER')
    }
    expect(stationCalls).toEqual([])
    await bridge.shutdown()
    delete STATIC_TOOLS['mca.teros.ui']
  })

  const NEVER_LIST: Array<[string, string, string | undefined]> = [
    ['mca.teros.bash', 'bash', 'app.teros.bash'],
    ['mca.teros.filesystem', 'read-file', 'app.teros.filesystem'],
    ['mca.teros.terminal', 'terminal-screen', 'app.teros.terminal'],
    ['mca.teros.todo-list', 'get-tree', 'app.teros.todo-list'],
    ['mca.teros.core', 'list-agents', 'app.teros.core'],
    ['mca.teros.memory', 'memory-search-conversations', 'app.teros.memory'],
    ['mca.teros.remote', 'read-file', undefined],
    ['mca.teros.mca-manager', 'mca-status', undefined],
    ['mca.teros.workflows', 'list-flows', 'app.teros.workflows'],
    ['mca.teros.automate', 'list-automations', 'app.teros.automate'],
  ]

  for (const [mcaId, tool, stationAppId] of NEVER_LIST) {
    it(`[MUW-AC-55] a reader gets READ_ONLY_MEMBER for ${mcaId} ${tool} even when it is declared read-only`, async () => {
      const before = STATIC_TOOLS[mcaId]
      try {
        const { db, ctx, run } = toolsSetup()
        const declared = JSON.parse(readFileSync(join(import.meta.dir, '../../../../mcas', mcaId, 'tools.json'), 'utf8')).tools
        const tools = declared.map((t: any) => (t.name === tool ? { ...t, annotations: { ...t.annotations, readOnlyHint: true } } : t))
        expect(tools.find((t: any) => t.name === tool).annotations.readOnlyHint).toBe(true)
        STATIC_TOOLS[mcaId] = tools
        ;(ctx as any).staticToolsCache.set(mcaId, tools)
        db.seed('mca_catalog', [{ mcaId, runtime: { transport: 'http' } }])
        db.seed('apps', [
          { appId: 'app_shared', mcaId, name: 'team', ownerId: WS, ownerType: 'workspace', scope: 'shared', installedBy: OWNER, status: 'active' },
          { appId: 'app_mine', mcaId, name: 'mine', ownerId: WS, ownerType: 'workspace', scope: 'personal', installedBy: READER, status: 'active' },
        ])
        ;(ctx as any).mcas.set('app_shared', managedApp('app_shared', mcaId, 'team'))
        ;(ctx as any).mcas.set('app_mine', managedApp('app_mine', mcaId, 'mine'))
        expect((await run('app_shared', `team_${tool}`, READER)).output).toContain('READ_ONLY_MEMBER')
        expect((await run('app_mine', `mine_${tool}`, READER)).output).toContain('READ_ONLY_MEMBER')
        expect((await run('app_shared', `team_${tool}`, WRITER)).output).not.toContain('READ_ONLY_MEMBER')
        expect(readerMayRun(readerToolFacts(ctx, `team_${tool}`)!)).toBe(false)
        expect(readerMayRun({ mcaId, tool, readOnly: true, ownPersonalApp: true })).toBe(false)

        if (stationAppId) {
          const bridge = new AgentAppsBridge(db as any, {
            stations: [],
            featureFlags: { resolve: async () => true } as any,
            localManager: { getStaticToolsForMca: (id: string) => (id === mcaId ? tools : []), shutdown: async () => {} } as any,
          })
          const stationCalls: string[] = []
          Object.assign(bridge as any, {
            adapter: { callTool: async (_a: string, t: string) => (stationCalls.push(t), { success: true, output: 'ran' }), shutdown: async () => {} },
            appForRouting: async () => ({ appId: 'app_stn', mcaId: stationAppId, name: 'stn', ownerId: WS }),
            routesToStation: async () => true,
            servedTools: () => tools,
          })
          expect((await bridge.executeTool(`stn_${tool}`, {}, { appId: 'app_stn', userId: READER, workspaceId: WS })).output).toContain('READ_ONLY_MEMBER')
          expect(stationCalls).toEqual([])
          await bridge.shutdown()
        }
      } finally {
        if (before) STATIC_TOOLS[mcaId] = before
        else delete STATIC_TOOLS[mcaId]
      }
    })
  }

  it('[MUW-AC-54] tools that save files into /workspace are not declared read-only (Outlook get-attachment, browser take-screenshot and snapshot)', () => {
    const declared = (mcaId: string, tool: string) =>
      JSON.parse(readFileSync(join(import.meta.dir, '../../../../mcas', mcaId, 'tools.json'), 'utf8')).tools.find((t: any) => t.name === tool).annotations
    expect(declared('mca.microsoft.outlook', 'get-attachment')).toEqual({ readOnlyHint: false, safeWriteHint: true })
    expect(declared('mca.teros.browser', 'browser-take-screenshot')).toEqual({ readOnlyHint: false, safeWriteHint: true })
    expect(declared('mca.teros.browser', 'browser-snapshot')).toEqual({ readOnlyHint: false, safeWriteHint: true })
    const browserSource = readFileSync(join(import.meta.dir, '../../../../mcas/mca.teros.browser/src/index.ts'), 'utf8')
    for (const tool of ['browser-take-screenshot', 'browser-snapshot']) {
      expect(new RegExp(`server\\.tool\\('${tool}', \\{\\s*annotations: \\{ readOnlyHint: false, safeWriteHint: true \\}`).test(browserSource)).toBe(true)
    }
    const source = readFileSync(join(import.meta.dir, '../../../../mcas/mca.microsoft.outlook/src/tools/get-attachment.ts'), 'utf8')
    expect(source).toContain('annotations: { readOnlyHint: false, safeWriteHint: true }')
  })

  it('[MUW-AC-50] a reader runs the write tools of their own personal app, unless it writes workspace files or workspace state', async () => {
    const { db, ctx, run } = toolsSetup()
    STATIC_TOOLS['mca.notion'] = [{ name: 'create-page' }]
    ;(ctx as any).staticToolsCache.set('mca.notion', [{ name: 'create-page', description: '', inputSchema: { type: 'object', properties: {} } }])
    db.seed('mca_catalog', [
      { mcaId: 'mca.notion', runtime: { transport: 'http' } },
      { mcaId: 'mca.teros.bash', runtime: { transport: 'http', workspaceMount: true } },
      { mcaId: 'mca.teros.todo-list', runtime: { transport: 'http' } },
    ])
    db.seed('apps', [
      { appId: 'app_my_notion', mcaId: 'mca.notion', name: 'mynotion', ownerId: WS, ownerType: 'workspace', scope: 'personal', installedBy: READER, status: 'active' },
      { appId: 'app_team_notion', mcaId: 'mca.notion', name: 'notion', ownerId: WS, ownerType: 'workspace', scope: 'shared', installedBy: READER, status: 'active' },
      { appId: 'app_my_bash', mcaId: 'mca.teros.bash', name: 'mybash', ownerId: WS, ownerType: 'workspace', scope: 'personal', installedBy: READER, status: 'active' },
      { appId: 'app_my_todo', mcaId: 'mca.teros.todo-list', name: 'mytodo', ownerId: WS, ownerType: 'workspace', scope: 'personal', installedBy: READER, status: 'active' },
    ])
    for (const [appId, mcaId, name] of [
      ['app_my_notion', 'mca.notion', 'mynotion'],
      ['app_team_notion', 'mca.notion', 'notion'],
      ['app_my_bash', 'mca.teros.bash', 'mybash'],
      ['app_my_todo', 'mca.teros.todo-list', 'mytodo'],
    ]) (ctx as any).mcas.set(appId, managedApp(appId, mcaId, name))
    expect((await run('app_my_notion', 'mynotion_create-page', READER)).output).not.toContain('READ_ONLY_MEMBER')
    expect((await run('app_team_notion', 'notion_create-page', READER)).output).toContain('READ_ONLY_MEMBER')
    expect((await run('app_my_bash', 'mybash_bash', READER)).output).toContain('READ_ONLY_MEMBER')
    expect((await run('app_my_todo', 'mytodo_add-node', READER)).output).toContain('READ_ONLY_MEMBER')
    delete STATIC_TOOLS['mca.notion']
  })

  it('[MUW-AC-51] webfetch is declared read-only, so a reader fetches a page', () => {
    const declared = JSON.parse(readFileSync(join(import.meta.dir, '../../../../mcas/mca.teros.webfetch/tools.json'), 'utf8')).tools.find(
      (t: any) => t.name === 'webfetch',
    ).annotations
    expect(declared.readOnlyHint).toBe(true)
  })

  it('[MUW-AC-52] a reader cannot connect, reconnect or disconnect a shared app, even one they installed; their personal app passes the reader check', async () => {
    const db = new InMemoryDb()
    seedWorkspace(db)
    db.seed('apps', [
      { appId: 'app_team', mcaId: 'mca.notion', name: 'notion', ownerId: WS, ownerType: 'workspace', scope: 'shared', installedBy: READER, status: 'active' },
      { appId: 'app_mine', mcaId: 'mca.notion', name: 'mynotion', ownerId: WS, ownerType: 'workspace', scope: 'personal', installedBy: READER, status: 'active' },
    ])
    const mcaService = new McaService(db as any, { workspaceService: { canAdmin: async () => false } as any })
    const saved: string[] = []
    const mcaOAuth = {
      saveApiKeyCredentials: async (_u: string, appId: string) => saved.push(appId),
      disconnect: async (_u: string, appId: string) => saved.push(`off:${appId}`),
      getAuthStatus: async () => ({ status: 'ready' }),
    }
    const configure = createConfigureCredentialsHandler(mcaService, mcaOAuth as any)
    const disconnect = createDisconnectAuthHandler(mcaService, mcaOAuth as any)
    await expect(configure(wsCtx(READER), { appId: 'app_team', credentials: { API_KEY: 'x' } })).rejects.toMatchObject({ code: 'READ_ONLY_MEMBER' })
    await expect(disconnect(wsCtx(READER), { appId: 'app_team' })).rejects.toMatchObject({ code: 'READ_ONLY_MEMBER' })
    await configure(wsCtx(READER), { appId: 'app_mine', credentials: { API_KEY: 'x' } }).catch(() => undefined)
    expect(saved).toEqual(['app_mine'])
  })

  it('[MUW-AC-53] every tool of the vendored Company OS is classified in the curated list, and no tool the app writes with is curated as a read', () => {
    const station = join(import.meta.dir, '../../../agent-apps-station')
    const dep = JSON.parse(readFileSync(join(station, 'package.json'), 'utf8')).dependencies['@agentapps/app.company-os'] as string
    const dir = mkdtempSync(join(tmpdir(), 'cos-'))
    try {
      const untar = Bun.spawnSync(['tar', '-xzf', join(station, dep.replace(/^file:/, '')), '-C', dir])
      expect(untar.exitCode).toBe(0)
      const bundle = readFileSync(join(dir, 'package/dist/app.js'), 'utf8')
      const declared = new Map<string, string>()
      for (const m of bundle.matchAll(/defineTool\(\w+, "([a-z0-9-]+)", \{([\s\S]*?)handler/g)) {
        declared.set(m[1], /annotations: (\w+)/.exec(m[2])?.[1] ?? 'none')
      }
      expect(declared.size).toBeGreaterThan(0)
      expect((bundle.match(/\.tool\(/g) ?? []).length).toBe(1)
      const curated = new Map(
        (STATION_TOOLS as any)['app.company-os'].tools.map((t: any) => [t.name, t.annotations]),
      )
      const unclassified = [...declared.keys()].filter((name) => {
        const a: any = curated.get(name)
        return !a || (typeof a.readOnlyHint !== 'boolean' && typeof a.safeWriteHint !== 'boolean')
      })
      expect(unclassified).toEqual([])
      const curatedReadsTheAppWrites = [...declared].filter(([name, kind]) => (curated.get(name) as any)?.readOnlyHint === true && kind !== 'READ')
      expect(curatedReadsTheAppWrites).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

