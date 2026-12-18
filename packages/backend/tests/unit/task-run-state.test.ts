import { afterAll, beforeAll, beforeEach, describe, expect, it, mock } from "bun:test"
import { type Db, MongoClient } from "mongodb"
import { COLLECTIONS } from "../../src/db"
import { ensureCollectionIndexes } from "../../src/db/indexes"
import { MessageHandler } from "../../src/handlers/message-handler"
import {
  approvalReason,
  blockTaskForApproval,
  conversationTurnPolicy,
  resumeBlockedTask,
  settleTaskApproval,
} from "../../src/handlers/message/todo-running"
import { writeStateTransition, type TodoNode } from "../../src/mca-actions/todo"
import { TASKS_MCA_ID } from "../../src/services/mca-service"
import { McaToolExecutor } from "../../src/services/mca-tool-executor"
import type { McaManager } from "../../src/services/mca-manager"
import type { McaService } from "../../src/services/mca-service"

const MONGODB_URI = process.env.MONGODB_URI || "mongodb://localhost:27017"
const DB_NAME = `teros_task_run_state_test_${Date.now()}`
const WS = "ws_trs"
const CH = "ch_task"
const KAI = "agent_kai"

let client: MongoClient
let db: Db
const broadcasts: Array<{ nodeId: string; action: string; state?: string }> = []
const autoplay = {
  broadcastNodeChanged: async (_ws: string, node: TodoNode, action: string) => {
    broadcasts.push({ nodeId: node.nodeId, action, state: node.state })
  },
} as any

function handlerThis(extra: Record<string, unknown> = {}) {
  return {
    db,
    todoAutoplayService: autoplay,
    todoRunningWrites: new Map(),
    enqueueTodoRunning: (MessageHandler.prototype as any).enqueueTodoRunning,
    mcaManager: {
      getMcaIdForTool: (tool: string) => (tool.startsWith("todo-list_") ? TASKS_MCA_ID : "mca.teros.terminal"),
    },
    ...extra,
  }
}

const proto = MessageHandler.prototype as any

async function raw(): Promise<TodoNode> {
  return (await db.collection<TodoNode>("todo_nodes").findOne({ nodeId: "t_bench" })) as TodoNode
}

async function until(check: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (await check()) return
    await new Promise((r) => setTimeout(r, 10))
  }
  throw new Error("condition not reached")
}

async function seedTask(fields: Partial<TodoNode>): Promise<void> {
  const now = Date.now()
  await db.collection("todo_nodes").insertOne({
    nodeId: "t_bench",
    workspaceId: WS,
    parentId: null,
    kind: "task",
    text: "Implementar herramienta de terminal: hardware-bench",
    description: "",
    instructions: "",
    completed: false,
    collapsed: false,
    position: 0,
    log: [],
    createdAt: now,
    updatedAt: now,
    assignee: { kind: "agent", id: KAI },
    channelId: CH,
    reviewChannelId: null,
    state: "working",
    blockedReason: null,
    blockedFrom: null,
    running: true,
    ...fields,
  } as any)
}

beforeAll(async () => {
  client = new MongoClient(MONGODB_URI)
  await client.connect()
  db = client.db(DB_NAME)
  await ensureCollectionIndexes(db.collection(COLLECTIONS.todoNodes), COLLECTIONS.todoNodes)
  await db.collection("channels").insertOne({ channelId: CH, workspaceId: WS, agentId: KAI, headless: true })
})

beforeEach(async () => {
  await db.collection("todo_nodes").deleteMany({})
  broadcasts.length = 0
})

afterAll(async () => {
  await db.dropDatabase()
  await client.close()
})

describe("a task run can ask for an approval (TODOAP-REQ-41)", () => {
  it("[TODOAP-AC-57] a task conversation can ask later and takes the person's messages at the next step", () => {
    expect(conversationTurnPolicy({ headless: true, originChannelId: null }, true)).toEqual({
      canAskLater: true,
      strategy: "boundary_aware",
    })
  })

  it("[TODOAP-AC-57] a headless conversation that runs no task and has no observer still cannot ask", () => {
    expect(conversationTurnPolicy({ headless: true, originChannelId: null }, false)).toEqual({
      canAskLater: false,
      strategy: "post_turn_fifo",
    })
    expect(conversationTurnPolicy({ headless: true, originChannelId: "ch_parent" }, false).canAskLater).toBe(true)
  })

  it("[TODOAP-AC-57] an 'ask' tool in a task run goes to the approval instead of an automatic denial", async () => {
    const app = { appId: "app_bash", mcaId: "mca.teros.bash", permissions: { tools: { bash: "ask" }, defaultPermission: "ask" } }
    const mcaService = {
      getApp: mock(async () => app),
      hasAccess: mock(async () => true),
      getChannelViewer: mock(async () => null),
    } as unknown as McaService
    const mcaManager = {
      executeTool: mock(async () => ({ output: "ok", isError: false })),
      getMcaIdForTool: mock(() => "mca.teros.bash"),
    } as unknown as McaManager
    const ask = mock(async () => ({ kind: "requested", requestId: "perm_1" }) as const)
    const exec = new McaToolExecutor(mcaManager, mcaService, KAI, CH, { userId: "user_iria", workspaceId: WS, onAskPermission: ask as any })
    ;(exec as any).initialized = true
    ;(exec as any).toolToAppId = new Map([["bash_bash", "app_bash"]])
    ;(exec as any).cachedTools = [{ name: "bash_bash", description: "", input_schema: { type: "object", properties: {} } }]
    const policy = conversationTurnPolicy({ headless: true, originChannelId: null }, true)
    exec.setUserContext("user_iria", WS, "Iria", undefined, true, policy.canAskLater)

    const result = await exec.executeTool("bash_bash", { command: "./hardware-bench.sh" }, { toolCallId: "tc_1" })

    expect(ask).toHaveBeenCalledTimes(1)
    expect(result.permissionDenied).toBeFalsy()
    expect(result.output).not.toContain("headless mode")
  })

  it("[TODOAP-AC-57] the approval blocks the task with the tool it waits for, and the card can answer it", async () => {
    await seedTask({})
    const ask = mock(async () => ({ kind: "requested", requestId: "perm_1" }))
    const wrapped = proto.withTaskApproval.call(handlerThis(), CH, true, ask)

    await wrapped("bash_bash", "app_bash", {}, false, "tc_1")

    const node = await raw()
    expect(node.state).toBe("blocked")
    expect(node.blockedFrom).toBe("working")
    expect(node.running).toBe(false)
    expect(node.blockedReason).toBe("Waiting for your approval to use bash_bash")
    expect(node.pendingApprovals).toEqual([{ requestId: "perm_1", toolName: "bash_bash" }])
  })

  it("[TODOAP-AC-57] a second approval in the same run joins the first", async () => {
    await seedTask({})
    await blockTaskForApproval(db, autoplay, CH, { requestId: "perm_1", toolName: "filesystem_create-file" })
    await blockTaskForApproval(db, autoplay, CH, { requestId: "perm_2", toolName: "bash_bash" })

    const node = await raw()
    expect(node.pendingApprovals?.map((a) => a.requestId)).toEqual(["perm_1", "perm_2"])
    expect(node.blockedReason).toBe(approvalReason(node.pendingApprovals ?? []))
    expect(node.blockedReason).toContain("filesystem_create-file, bash_bash")
  })

  it("[TODOAP-AC-57] a task blocked for something else is left alone", async () => {
    await seedTask({ state: "blocked", blockedFrom: "working", blockedReason: "Which client?", running: false })
    expect(await blockTaskForApproval(db, autoplay, CH, { requestId: "perm_1", toolName: "bash_bash" })).toBeNull()
    expect((await raw()).blockedReason).toBe("Which client?")
  })

  it("[TODOAP-AC-57] an answered approval leaves the card", async () => {
    await seedTask({})
    await blockTaskForApproval(db, autoplay, CH, { requestId: "perm_1", toolName: "bash_bash" })
    await blockTaskForApproval(db, autoplay, CH, { requestId: "perm_2", toolName: "terminal_terminal-create" })

    await settleTaskApproval(db, autoplay, CH, "perm_1")

    expect((await raw()).pendingApprovals).toEqual([{ requestId: "perm_2", toolName: "terminal_terminal-create" }])
  })

  it("[TODOAP-AC-57] a conversation that runs no task never blocks anything", async () => {
    const ask = mock(async () => ({ kind: "requested", requestId: "perm_1" }))
    const wrapped = proto.withTaskApproval.call(handlerThis(), "ch_chat", false, ask)
    expect(wrapped).toBe(ask)
  })
})

describe("a running task is never left Blocked (TODOAP-REQ-40)", () => {
  it("[TODOAP-AC-55] a new turn in the task conversation (the person's message) returns a blocked task to In progress", async () => {
    await seedTask({
      state: "blocked",
      blockedFrom: "working",
      blockedReason: "Permisos denegados para filesystem_create-file",
      running: false,
    })

    proto.startTodoTurn.call(handlerThis(), CH, true)

    await until(async () => (await raw()).running === true)
    const node = await raw()
    expect(node.state).toBe("working")
    expect(node.blockedReason).toBeNull()
    expect(node.log.at(-1)?.text).toBe("Unblocked: the conversation continued")
  })

  it("[TODOAP-AC-60] the end of an interrupted turn never overwrites the start of the next one", async () => {
    await seedTask({ running: true })
    const handler = handlerThis()
    for (let i = 0; i < 20; i++) {
      // A message interrupts a turn: it ends and the next one starts at once.
      proto.updateTodoRunning.call(handler, CH, false)
      proto.startTodoTurn.call(handler, CH, true)
    }
    await until(async () => handler.todoRunningWrites.size === 0)
    expect((await raw()).running).toBe(true)
  })

  it("[TODOAP-AC-55] the approval's answer wakes the agent and the task leaves Blocked with nothing pending", async () => {
    await seedTask({})
    await blockTaskForApproval(db, autoplay, CH, { requestId: "perm_1", toolName: "bash_bash" })
    await settleTaskApproval(db, autoplay, CH, "perm_1")

    proto.startTodoTurn.call(handlerThis(), CH, true)

    await until(async () => (await raw()).state === "working")
    expect((await raw()).pendingApprovals).toBeUndefined()
  })

  it("[TODOAP-AC-55] a task blocked from review stays for its reviewer", async () => {
    await seedTask({ state: "blocked", blockedFrom: "review", blockedReason: "?", running: false })
    expect(await resumeBlockedTask(db, autoplay, CH, "x")).toBeNull()
    expect((await raw()).state).toBe("blocked")
  })

  it("[TODOAP-AC-56] blocked mid-run by someone else, the agent's next work call returns it to In progress", async () => {
    await seedTask({})
    const before = await raw()
    await writeStateTransition(db, WS, before, "blocked", {
      reason: "The user wants to stop the current run",
      actor: { kind: "agent", id: "agent_dana" },
    })
    const executor = { getTool: () => ({ annotations: {} }) }

    proto.resumeWhenWorking.call(handlerThis(), CH, executor, "terminal_terminal-run")

    await until(async () => {
      const node = await raw()
      return node.state === "working" && node.running === true
    })
    const node = await raw()
    expect(node.running).toBe(true)
    expect(node.log.at(-1)?.text).toBe("Unblocked: the agent kept working (terminal_terminal-run)")
  })

  it("[TODOAP-AC-56] the agent's own bookkeeping after blocking, and read-only calls, keep the block", async () => {
    await seedTask({ state: "blocked", blockedFrom: "working", blockedReason: "Need the API key", running: true })
    const mutating = { getTool: () => ({ annotations: {} }) }
    const readOnly = { getTool: () => ({ annotations: { readOnlyHint: true } }) }

    proto.resumeWhenWorking.call(handlerThis(), CH, mutating, "todo-list_add-log-entry")
    proto.resumeWhenWorking.call(handlerThis(), CH, readOnly, "filesystem_read-file")
    await new Promise((r) => setTimeout(r, 100))

    expect((await raw()).state).toBe("blocked")
  })

  it("[TODOAP-AC-57] leaving blocked by hand drops the pending approvals", async () => {
    await seedTask({})
    const blocked = await blockTaskForApproval(db, autoplay, CH, { requestId: "perm_1", toolName: "bash_bash" })
    const back = await writeStateTransition(db, WS, blocked as TodoNode, "working", { actor: { kind: "user", id: "user_iria" } })
    expect(back?.pendingApprovals).toBeUndefined()
  })
})
