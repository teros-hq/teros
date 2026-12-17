/**
 * The live work app.teros.core gives to other apps, through its route, against
 * a real MongoDB (MONGODB_URI, throwaway database).
 *
 * Spec: docs/specs/agent-apps/20261213_agent-app-live-work.md
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test"
import { createServer, type Server } from "node:http"
import { type Db, MongoClient } from "mongodb"
import { COLLECTIONS, ensureIndexesFor } from "../../src/db"
import { createAgentAppsRoutes } from "../../src/routes/agent-apps-routes"
import { DecisionService } from "../../src/services/decisions/decision-service"

type Any = any

const uri = process.env.MONGODB_URI ?? "mongodb://127.0.0.1:27030"
const TOKEN = "station-token-test"
const WS = "work_a"
const OWNER = "user_owner"
const MEMBER = "user_member"
const DAY = 24 * 60 * 60 * 1000

let client: MongoClient
let db: Db
let server: Server
let base: string
let decisions: DecisionService

const ask = (question: string) => ({
  question,
  context: "Why it matters.",
  ask: {
    kind: "yes-no",
    yes: { label: "Yes, go", result: "It goes." },
    no: { label: "No", result: "It does not." },
    recommended: "yes",
  },
})

const task = (nodeId: string, extra: object = {}) => ({
  nodeId,
  workspaceId: WS,
  parentId: null,
  text: `Task ${nodeId}`,
  description: "secret description",
  instructions: "secret instructions",
  output: { format: "markdown", markdown: "secret delivery" },
  log: [],
  position: 0,
  state: "pending",
  completed: false,
  createdAt: 1_000,
  updatedAt: 2_000,
  ...extra,
})
const agent = { kind: "agent", id: "agent_1" }
const user = (id: string) => ({ kind: "user", id })
const put = (...tasks: object[]) => db.collection(COLLECTIONS.todoNodes).insertMany(tasks as Any)

async function work(body: object, token: string | null = TOKEN): Promise<{ status: number; body: Any }> {
  const res = await fetch(`${base}/api/agent-apps/work`, {
    method: "POST",
    headers: token ? { authorization: `Bearer ${token}` } : {},
    body: JSON.stringify(body),
  })
  return { status: res.status, body: await res.json() }
}
const ids = (items: Any[]) => items.map((i) => i.id)

beforeAll(async () => {
  client = new MongoClient(uri)
  await client.connect()
  db = client.db(`teros_live_work_test_${Date.now()}`)
  await ensureIndexesFor(db, [COLLECTIONS.decisions, COLLECTIONS.decisionTopics] as Any)
  decisions = new DecisionService(db, {
    blockTask: async () => {},
    deliver: async () => {},
    tellAgent: async () => {},
    canAccessChannel: async (_channel, userId) => userId === OWNER,
    broadcast: () => {},
    emit: () => {},
    now: () => new Date(),
  })
  const routes = createAgentAppsRoutes({
    db,
    bridge: {} as Any,
    announceToken: TOKEN,
    decisions: () => decisions,
    appUrl: "https://teros.test",
  })
  server = createServer((req, res) => void routes(req, res, req.url ?? ""))
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
})
afterAll(async () => {
  server.close()
  await db.dropDatabase()
  await client.close()
})
beforeEach(async () => {
  for (const name of [
    COLLECTIONS.todoNodes,
    COLLECTIONS.decisions,
    COLLECTIONS.workspaces,
    COLLECTIONS.workspaceMembers,
    COLLECTIONS.channels,
    COLLECTIONS.agents,
    COLLECTIONS.users,
  ]) {
    await db.collection(name).deleteMany({})
  }
  await db.collection(COLLECTIONS.workspaces).insertMany([
    { workspaceId: WS, ownerId: OWNER, status: "active" },
    { workspaceId: "work_b", ownerId: "user_other", status: "active" },
  ])
  await db
    .collection(COLLECTIONS.workspaceMembers)
    .insertOne({ workspaceId: WS, userId: MEMBER, role: "write", status: "active" })
  await db.collection(COLLECTIONS.agents).insertOne({ agentId: "agent_1", name: "Clara", workspaceId: WS } as Any)
  await db
    .collection(COLLECTIONS.users)
    .insertOne({ userId: OWNER, profile: { displayName: "Ana", email: "secret@example.com" } } as Any)
  await db.collection(COLLECTIONS.channels).insertOne({ channelId: "ch_1", workspaceId: WS, agentId: "agent_1" })
})

describe("AAWORK-REQ-1 — who may read it", () => {
  it("[AAWORK-AC-1] only the Station, and only the workspace it asks for", async () => {
    await put(task("here"), task("there", { workspaceId: "work_b" }))
    expect((await work({ workspaceId: WS }, null)).status).toBe(401)
    expect((await work({ workspaceId: WS }, "wrong")).status).toBe(401)
    expect((await work({})).status).toBe(400)
    expect((await work({ workspaceId: "work_zzz" })).status).toBe(404)
    expect(ids((await work({ workspaceId: WS })).body.tasks)).toEqual(["here"])
  })
})

describe("AAWORK-REQ-2 — the tasks", () => {
  it("[AAWORK-AC-2] the open ones and those closed since the date, and no private content", async () => {
    const now = Date.now()
    const closed = (id: string, ago: number) =>
      task(id, { state: "done", completed: true, completedAt: now - ago * DAY })
    await put(
      task("open", {
        assignee: agent,
        reviewer: user(OWNER),
        state: "blocked",
        blockedReason: "Needs a key",
        expectedOutput: { format: "markdown", description: "A plan" },
        log: [
          { id: "1", timestamp: 1_500, text: "working → blocked: Needs a key" },
          { id: "2", timestamp: 1_700, text: "secret note" },
        ],
      }),
      closed("yesterday", 1),
      closed("last-week", 8),
      closed("long-ago", 40),
      task("archived", { archived: true }),
      task("group", { kind: "group", archived: true, state: undefined }),
      task("inside-archived", { parentId: "group" }),
    )
    const all = (await work({ workspaceId: WS })).body
    expect(ids(all.tasks)).toEqual(["open"])
    expect(all.tasks[0]).toMatchObject({
      title: "Task open",
      assignee: { kind: "agent", id: "agent_1", name: "Clara" },
      reviewer: { kind: "user", id: OWNER, name: "Ana" },
      blockedReason: "Needs a key",
      expectedOutput: "A plan",
      stateChangedAt: 1_500,
      closedAt: null,
      link: "https://teros.test/workspace/work_a?task=open",
    })
    expect(JSON.stringify(all)).not.toContain("secret")
    expect(ids((await work({ workspaceId: WS, closedSince: now - 2 * DAY })).body.tasks).sort()).toEqual([
      "open",
      "yesterday",
    ])
    // At most 31 days back, however far it asks.
    expect(ids((await work({ workspaceId: WS, closedSince: 0 })).body.tasks).sort()).toEqual([
      "last-week",
      "open",
      "yesterday",
    ])
  })

  it("[AAWORK-AC-4] marks what is in For you for that person, and nothing for an agent", async () => {
    await put(
      task("asks-anyone", { state: "blocked", assignee: agent }),
      task("asks-member", { state: "blocked", assignee: agent, reviewer: user(MEMBER) }),
      task("review-owner", { state: "review", assignee: agent, reviewer: user(OWNER) }),
      task("own", { assignee: user(OWNER) }),
      task("agents", { state: "working", assignee: agent, running: true }),
    )
    const waiting = async (userId?: string) =>
      Object.fromEntries(
        (await work({ workspaceId: WS, ...(userId ? { userId } : {}) })).body.tasks
          .filter((t: Any) => t.waitsForViewer)
          .map((t: Any) => [t.id, t.waitsForViewer]),
      )
    expect(await waiting(OWNER)).toEqual({ "asks-anyone": "asking", "review-owner": "review", own: "mine" })
    expect(await waiting(MEMBER)).toEqual({ "asks-anyone": "asking", "asks-member": "asking" })
    expect(await waiting()).toEqual({})
    // Somebody from outside the workspace is nobody.
    expect(await waiting("user_other")).toEqual({})
  })

  it("[AAWORK-AC-7] fits in one answer, what waits first, and says how many are missing", async () => {
    await put(
      ...Array.from({ length: 599 }, (_, i) => task(`t${i}`, { createdAt: 10_000 + i })),
      task("oldest-but-mine", { assignee: user(OWNER), createdAt: 1 }),
    )
    const { body } = await work({ workspaceId: WS, userId: OWNER })
    const { tasks, leftOut } = body
    // The SDK of the apps cuts a longer answer in half, and then it cannot be read.
    expect(JSON.stringify(body).length).toBeLessThan(50_000)
    expect(tasks.length).toBeGreaterThan(90)
    expect(tasks[0].id).toBe("oldest-but-mine")
    expect(tasks[1].id).toBe("t598")
    expect(leftOut).toEqual({ tasks: 600 - tasks.length, decisions: 0 })
  })
})

describe("AAWORK-REQ-3 — the decisions", () => {
  const place = { workspaceId: WS, channelId: "ch_1", messageId: null }
  const by = { kind: "agent", id: "agent_1" } as const

  it("[AAWORK-AC-3] the open ones with the task they stop, and those in force without the replaced", async () => {
    await put(task("stopped", { channelId: "ch_1", state: "working" }))
    const old = await decisions.propose(place, by, ask("Old rule?"))
    await decisions.answer(WS, old.decisionId, OWNER, { value: "yes", timeZone: "Europe/Madrid" })
    await db.collection(COLLECTIONS.decisions).updateOne(
      { decisionId: old.decisionId },
      { $set: { status: "approved", resolvedAt: new Date(5_000) } },
    )
    const inForce = (await work({ workspaceId: WS, userId: OWNER })).body.decisions
    expect(inForce).toHaveLength(1)
    expect(inForce[0]).toMatchObject({
      status: "in-force",
      question: "Old rule?",
      decided: { answer: "Yes, go", result: "It goes.", by: { kind: "user", id: OWNER, name: "Ana" } },
      waitsForViewer: false,
      resolvedAt: 5_000,
    })

    await db.collection(COLLECTIONS.decisions).updateOne(
      { decisionId: old.decisionId },
      { $set: { status: "replaced" } },
    )
    const open = await decisions.propose(place, by, ask("New rule?"))
    const seen = async (userId?: string) =>
      (await work({ workspaceId: WS, ...(userId ? { userId } : {}) })).body.decisions
    const mine = await seen(OWNER)
    expect(ids(mine)).toEqual([open.decisionId])
    expect(mine[0]).toMatchObject({
      status: "open",
      proposedBy: { kind: "agent", id: "agent_1", name: "Clara" },
      recommended: "Yes, go",
      decided: null,
      taskId: "stopped",
      waitsForViewer: true,
      link: `https://teros.test/workspace/work_a?decision=${open.decisionId}`,
    })
    // A member who can neither answer it nor open where it comes from.
    expect((await seen(MEMBER))[0]).toMatchObject({ taskId: null, waitsForViewer: false })
    expect((await seen())[0]).toMatchObject({ taskId: null, waitsForViewer: false })

    // Answered, it waits for nobody.
    await decisions.answer(WS, open.decisionId, OWNER, { value: "no", timeZone: "Europe/Madrid" })
    expect((await seen(OWNER))[0]).toMatchObject({ waitsForViewer: false, decided: { answer: "No" } })
  })
})
