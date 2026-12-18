/** What waits for a person (docs/specs/client/waiting-for-you.md) against a real MongoDB. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test"
import { type Db, MongoClient } from "mongodb"
import { COLLECTIONS, ensureIndexesFor } from "../../src/db"
import { register } from "../../src/handlers/domains/waiting"
import { assignedLog, logEntry } from "../../src/mca-actions/todo-log"
import { AppRequestService } from "../../src/services/app-requests/app-request-service"
import { DecisionService } from "../../src/services/decisions/decision-service"
import { WaitingService } from "../../src/services/waiting/waiting-service"

type Any = any

const WS = "work_noting"
const OTHER = "work_hilo"
const PABLO = "user_pablo"
const SARA = "user_sara"
const STRANGER = "user_stranger"
const BRUNO = "agent_bruno"
const uri = process.env.MONGODB_URI ?? "mongodb://127.0.0.1:27030"

let client: MongoClient
let db: Db
let decisions: DecisionService
let appRequests: AppRequestService
let waiting: WaitingService
let answered: Set<string>

beforeAll(async () => {
  client = await MongoClient.connect(uri)
  db = client.db(`waiting_test_${process.pid}`)
})
afterAll(async () => {
  await db.dropDatabase()
  await client.close()
})

const CALENDAR = {
  mcaId: "mca.calendar",
  name: "Calendar",
  availability: { enabled: true, hidden: false, role: "user" },
}
const needsApp = (channelId: string, agentId = BRUNO) =>
  appRequests.ask({ channelId, agentId }, { app: "Calendar", reason: "To see the dates." })

let clock = 0
const user = (id: string) => ({ kind: "user", id })
const agent = (id = BRUNO) => ({ kind: "agent", id })
const at = () => ++clock * 1000

const task = async (nodeId: string, extra: object, workspaceId = WS) => {
  const now = at()
  await db.collection(COLLECTIONS.todoNodes).insertOne({
    nodeId,
    workspaceId,
    parentId: null,
    text: `Task ${nodeId}`,
    kind: "task",
    state: "working",
    log: [],
    position: 0,
    createdAt: now,
    updatedAt: now,
    ...extra,
  })
}
const channel = (channelId: string, userId: string, workspaceId = WS) =>
  db
    .collection(COLLECTIONS.channels)
    .insertOne({ channelId, userId, workspaceId, agentId: BRUNO, status: "active" })
const asks = (messageId: string, channelId: string, content: object) =>
  db.collection(COLLECTIONS.channelMessages).insertOne({
    messageId,
    channelId,
    timestamp: new Date(at()).toISOString(),
    content: { type: "tool_execution", toolCallId: `tc_${messageId}`, input: {}, ...content },
  })
const permission = (messageId: string, channelId: string) =>
  asks(messageId, channelId, {
    toolName: "gmail_send-message",
    appId: "app_gmail",
    status: "pending_permission",
    permissionRequestId: `req_${messageId}`,
    permissionRequestedAt: new Date(at()).toISOString(),
    irreversible: true,
  })
const form = (messageId: string, channelId: string, output: object) =>
  asks(messageId, channelId, {
    toolName: "request-user-input",
    status: "completed",
    input: { title: "The address", fields: [{ id: "a", type: "text", label: "Street" }] },
    output: JSON.stringify(output),
  })
const propose = (question: string, channelId: string) =>
  decisions.propose({ workspaceId: WS, channelId, messageId: null }, agent() as Any, {
    question,
    context: "Because it matters.",
    ask: {
      kind: "yes-no",
      yes: { label: "Yes, today", result: "Done." },
      no: { label: "No", result: "Not done." },
      recommended: "yes",
    },
  })
const ids = async (userId = PABLO, workspaceId = WS) =>
  (await waiting.list(workspaceId, userId)).map((i) => `${i.kind}:${i.title}`)

beforeEach(async () => {
  clock = 0
  await db.dropDatabase()
  await ensureIndexesFor(db, [COLLECTIONS.decisions, COLLECTIONS.channelMessages, COLLECTIONS.appRequests])
  await db.collection(COLLECTIONS.workspaces).insertMany([
    { workspaceId: WS, ownerId: PABLO, status: "active", name: "Noting" },
    { workspaceId: OTHER, ownerId: PABLO, status: "active", name: "Hilo" },
  ])
  await db
    .collection(COLLECTIONS.workspaceMembers)
    .insertMany([{ workspaceId: WS, userId: SARA, role: "write" }])
  await db
    .collection(COLLECTIONS.agents)
    .insertOne({ agentId: BRUNO, workspaceId: WS, fullName: "Bruno Vidal", role: "product" })
  await db.collection(COLLECTIONS.apps).insertOne({ appId: "app_cal", name: "Calendar" })
  await Promise.all([
    channel("ch_pablo", PABLO),
    channel("ch_sara", SARA),
    channel("ch_hilo", PABLO, OTHER),
  ])
  decisions = new DecisionService(db, {
    blockTask: async () => {},
    deliver: async () => {},
    tellAgent: async () => {},
    canAccessChannel: async () => true,
    broadcast: () => {},
    emit: () => {},
    now: () => new Date(at()),
  } as Any)
  appRequests = new AppRequestService(db, {
    mcas: {
      listCatalog: async () => [CALENDAR],
      getMcaFromCatalog: async () => CALENDAR,
      hasAccess: async () => false,
      liveRelayOf: async () => null,
      isAppUsableBy: () => true,
    },
    authOf: async () => ({ status: "needs_user_auth", authType: "oauth2" }),
    needsSetup: () => false,
    blockTask: async () => {},
    broadcast: () => {},
    changedIn: () => {},
    now: () => new Date(at()),
  } as Any)
  answered = new Set()
  waiting = new WaitingService(db, { decisions, appRequests, answered: (id) => answered.has(id) })
})

describe("what waits for a person", () => {
  it("[WAIT-AC-1] has one of each thing once, for whom it is and only of its workspace", async () => {
    await task("asked", {
      state: "blocked",
      channelId: "ch_task",
      assignee: agent(),
      blockedReason: "x",
    })
    await channel("ch_task", PABLO)
    await propose("Do we stop it?", "ch_task")
    await permission("m1", "ch_pablo")
    await task("allowed", {
      state: "blocked",
      assignee: agent(),
      blockedReason: "Waiting for approval",
      pendingApprovals: [{ requestId: "req_m1", toolName: "send-message" }],
    })
    await form("m2", "ch_pablo", { status: "form_displayed", formRequestId: "f1" })
    await form("m3", "ch_pablo", { submitted: true, values: {} })
    await needsApp("ch_pablo")
    await task("stuck", {
      state: "blocked",
      assignee: agent(),
      blockedReason: "Which logo do I use?",
      blockedFrom: "working",
    })
    await task("review", { state: "review", assignee: agent() })
    await task("mine", { state: "pending", assignee: user(PABLO) })
    await permission("m4", "ch_sara")
    await permission("m5", "ch_hilo")
    await task("hers", { state: "review", assignee: agent(), reviewer: user(SARA) })
    await task("other", { state: "pending", assignee: user(PABLO) }, OTHER)

    expect((await ids()).sort()).toEqual([
      "app:Calendar",
      "decision:Do we stop it?",
      "form:The address",
      "permission:gmail_send-message",
      "question:Which logo do I use?",
      "review:Task review",
      "task:Task mine",
    ])
    expect(await ids(PABLO, OTHER)).toEqual(["permission:gmail_send-message", "task:Task other"])
    // Sara is neither the owner nor an admin: the decision is not hers.
    expect(await ids(SARA)).toEqual([
      "question:Which logo do I use?",
      "permission:gmail_send-message",
      "review:Task review",
      "review:Task hers",
    ])
  })

  it("[WAIT-AC-1] leaves out the person's tasks that are archived or have an unfinished one before", async () => {
    const mine = { state: "pending", assignee: user(PABLO) }
    await task("folder", { kind: "group", state: undefined, archived: true })
    await task("archived", { ...mine, parentId: "folder" })
    await task("before", { state: "working", assignee: agent() })
    await task("after", { ...mine, dependencies: ["before"] })
    await task("now", { ...mine, dependencies: ["over"] })
    await task("over", { state: "done", assignee: agent() })
    expect(await ids()).toEqual(["task:Task now"])
  })

  it("[WAIT-AC-2] puts first who is stopped, and then what has waited longest", async () => {
    await task("old review", { state: "review", assignee: agent() })
    await task("new question", { state: "blocked", assignee: agent(), blockedReason: "B?" })
    await task("new task", { state: "pending", assignee: user(PABLO) })
    await permission("m1", "ch_pablo")
    expect(await ids()).toEqual([
      "question:B?",
      "permission:gmail_send-message",
      "review:Task old review",
      "task:Task new task",
    ])
  })

  it("[WAIT-AC-12] an answered permission or form is out at once, before its message says so", async () => {
    await permission("m1", "ch_pablo")
    await permission("m2", "ch_pablo")
    await form("m3", "ch_pablo", { status: "form_displayed", formRequestId: "f1" })
    answered.add("req_m1")
    answered.add("f1")
    expect((await waiting.list(WS, PABLO)).map((i) => i.id)).toEqual(["m2"])
  })

  it("[WAIT-AC-13] [PREQ-AC-10] several agents may ask for the same app: it is one item of both", async () => {
    await channel("ch_second", PABLO)
    await needsApp("ch_pablo")
    await needsApp("ch_second", "agent_iris")
    expect(await ids()).toEqual(["app:Calendar"])
    const [item] = (await waiting.list(WS, PABLO)) as Any[]
    expect(item).toMatchObject({ step: "install", connects: true, stopped: true })
    expect(item.agents.map((a: Any) => a.agentId)).toEqual([BRUNO, "agent_iris"])
    expect(await waiting.counts([WS], PABLO)).toEqual({ [WS]: 1 })
  })

  it("[WAIT-AC-14] says what each conversation waits for", async () => {
    await permission("m1", "ch_pablo")
    await needsApp("ch_pablo")
    await form("m2", "ch_hilo", { status: "form_displayed", formRequestId: "f1" })
    await permission("m3", "ch_sara")
    const waits = await waiting.inChannels(["ch_pablo", "ch_hilo", "ch_idle"])
    expect(Object.fromEntries(waits)).toEqual({
      ch_pablo: [
        { kind: "permission", pointer: "req_m1" },
        { kind: "auth", pointer: expect.stringMatching(/^areq_/), title: "Calendar" },
      ],
      ch_hilo: [{ kind: "form", pointer: "f1" }],
    })
  })

  it("[WAIT-AC-5] knows which agent gave a task to the person", async () => {
    const given = (by: object) => ({
      state: "pending",
      assignee: user(PABLO),
      log: [logEntry({ text: assignedLog("Pablo"), actor: by as Any })],
    })
    await task("by agent", given(agent()))
    await task("by person", given(user(SARA)))
    const items = await waiting.list(WS, PABLO)
    expect(items.map((i) => i.agent?.name ?? null)).toEqual(["Bruno Vidal", null])
  })

  it("[WAIT-AC-8] counts each workspace of the person, and refuses the list of another's", async () => {
    await task("mine", { state: "pending", assignee: user(PABLO) })
    await permission("m1", "ch_hilo")
    const actions = new Map<string, Any>()
    register({ register: (name: string, run: Any) => actions.set(name, run) } as Any, db, waiting)
    const as = (userId: string) => ({ userId }) as Any
    expect(await actions.get("waiting.counts")(as(PABLO))).toEqual({
      counts: { [WS]: 1, [OTHER]: 1 },
    })
    const refused = actions.get("waiting.list")(as(STRANGER), { workspaceId: WS })
    expect(refused).rejects.toThrow("access")
    expect((await actions.get("waiting.list")(as(PABLO), { workspaceId: WS })).items).toHaveLength(
      1,
    )
  })
})
