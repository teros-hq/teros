/** The apps agents ask a person for (docs/specs/core/requests.md) against a real MongoDB. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test"
import { type Db, MongoClient } from "mongodb"
import { COLLECTIONS, ensureIndexesFor } from "../../src/db"
import { register } from "../../src/handlers/domains/app-request"
import { resumeBlockedTask } from "../../src/handlers/message/todo-running"
import { handleMcaAction, setMcaActionDeps } from "../../src/mca-actions"
import { registerBuiltinAppCapabilities } from "../../src/mca-actions/register-builtin"
import { REQUESTS_MCA_ID } from "../../src/mca-actions/requests"
import migration from "../../src/migrations/20261216_002_app_requests_from_awaiting_auth"
import prompts from "../../src/migrations/20261216_003_agent_prompts_request_app"
import { handleAppShowAuth } from "../../src/routes/mca-resources-handlers"
import { AppRequestService } from "../../src/services/app-requests/app-request-service"
import { blockTaskForApp, deliverAppAnswer } from "../../src/services/app-requests/app-request-task"
import { DecisionService } from "../../src/services/decisions/decision-service"
import { deliverDecisions } from "../../src/services/decisions/decision-task"
import { DeletionService } from "../../src/services/deletion-service"
import { McaService } from "../../src/services/mca-service"
import { waitingForAnswer } from "../../src/services/task-waits"

type Any = any

const uri = process.env.MONGODB_URI ?? "mongodb://127.0.0.1:27030"
const WS = "work_owning"
const PABLO = "user_pablo"
const SARA = "user_sara"
const READER = "user_reader"
const IRIS = "agent_iris"
const MAYA = "agent_maya"
const SECRET = "sk-live-do-not-show"

let client: MongoClient
let db: Db
let requests: AppRequestService
let mcas: McaService
let connected: Set<string>
let replies: Any[]
let blocked: Any[]
let installed: string[]
let events: Any[]
let installFails: string | null

const autoplay = {
  broadcastNodeChanged: async () => {},
  deliverReply: async (channelId: string, userId: string, text: string, task: Any, notice: Any) => {
    replies.push({ channelId, userId, text, task, notice })
  },
} as Any

const mca = (mcaId: string, name: string, auth: string, availability = {}) => ({
  mcaId,
  name,
  description: name,
  status: "active",
  testAuth: auth,
  availability: {
    enabled: true,
    multi: true,
    system: false,
    hidden: false,
    role: "user",
    ...availability,
  },
})
const channel = (channelId: string, userId: string, agentId: string, scope = "personal") =>
  db
    .collection("channels")
    .insertOne({ channelId, userId, agentId, scope, workspaceId: WS, status: "active" })
const task = (nodeId: string, channelId: string, agentId: string) =>
  db.collection("todo_nodes").insertOne({
    nodeId,
    channelId,
    workspaceId: WS,
    parentId: null,
    text: `Task ${nodeId}`,
    kind: "task",
    state: "working",
    assignee: { kind: "agent", id: agentId },
    log: [],
    createdAt: 1,
    updatedAt: 1,
  })
const app = (appId: string, mcaId: string, installedBy: string, scope: string, name = appId) =>
  db.collection("apps").insertOne({
    appId,
    mcaId,
    name,
    ownerId: WS,
    ownerType: "workspace",
    installedBy,
    scope,
    status: "active",
    createdAt: appId,
  })
const give = (agentId: string, appId: string) =>
  db.collection("agent_app_access").insertOne({ agentId, appId, grantedBy: PABLO })
const state = async (nodeId: string) => (await db.collection("todo_nodes").findOne({ nodeId })) as Any
const ask = (channelId: string, agentId: string, name = "Gmail", reason = "To write to customers.") =>
  requests.ask({ channelId, agentId }, { app: name, reason })
const open = async (channelId: string, agentId: string, name?: string, reason?: string) => {
  const asked = await ask(channelId, agentId, name, reason)
  if (asked.status !== "requested") throw new Error(asked.status)
  return asked.request
}
const card = async (requestId: string, userId = PABLO) =>
  requests.card(await requests.get(WS, requestId, userId), userId)
const all = () => db.collection("app_requests").find().toArray() as Promise<Any[]>
const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e) => e.code,
  )
const connect = async (appId: string) => {
  connected.add(appId)
  await requests.appChanged(appId)
}

beforeAll(async () => {
  client = await MongoClient.connect(uri)
  db = client.db(`app_requests_test_${process.pid}`)
  registerBuiltinAppCapabilities()
})
afterAll(async () => {
  setMcaActionDeps({ appRequests: undefined })
  await db.dropDatabase()
  await client.close()
})

const service = () =>
  new AppRequestService(db, {
    mcas,
    authOf: async (_user: string, appId: string, entry: Any) => {
      const authType = entry.testAuth
      if (authType === "none") return { status: "not_required", authType }
      const status = connected.has(appId) ? "ready" : "needs_user_auth"
      const fields = [
        { name: "APIKEY", label: "API Key", type: "password", required: true, value: SECRET },
      ]
      return { status, authType, ...(authType === "apikey" ? { apikey: { fields } } : {}) }
    },
    needsSetup: (entry: Any) => entry.mcaId === "mca.unset",
    canWrite: async (_ws: string, userId: string) => userId !== READER,
    canAccessChannel: async (channelId: string, userId: string) => {
      const c = await db.collection("channels").findOne({ channelId })
      return c?.userId === userId || c?.scope === "shared"
    },
    blockTask: async (request: Any, asker: Any) => {
      blocked.push(asker.nodeId)
      await blockTaskForApp(db, autoplay, request, asker)
    },
    taskWaits: async (ws: string, nodeId: string) =>
      (await waitingForAnswer(db, ws, [nodeId])).size > 0,
    deliver: (request: Any, asker: Any) => deliverAppAnswer(db, autoplay, request, asker),
    installed: async (_ws: string, a: Any) => void installed.push(a.appId),
    broadcast: (_ws: string, event: Any) => void events.push(event),
    changedIn: () => {},
    now: () => new Date(),
  } as Any)

beforeEach(async () => {
  await db.dropDatabase()
  await ensureIndexesFor(db, [COLLECTIONS.appRequests, COLLECTIONS.apps, COLLECTIONS.decisions])
  await db.collection("workspaces").insertOne({
    workspaceId: WS,
    ownerId: PABLO,
    status: "active",
    name: "Owning",
    volumeId: "vol_1",
  })
  await db.collection("workspace_members").insertMany([
    { workspaceId: WS, userId: SARA, role: "write" },
    { workspaceId: WS, userId: READER, role: "read" },
  ])
  await db.collection("agents").insertMany([
    { agentId: IRIS, workspaceId: WS, fullName: "Iris Vidal", role: "customers", status: "active" },
    { agentId: MAYA, workspaceId: WS, fullName: "Maya Chen", role: "sales", status: "active" },
  ])
  await db.collection("mca_catalog").insertMany([
    mca("mca.google.gmail", "Gmail", "oauth2"),
    mca("mca.google.calendar", "Google Calendar", "oauth2"),
    mca("mca.google.drive", "Google Drive", "oauth2"),
    mca("mca.holded", "Holded", "apikey"),
    mca("mca.plain", "Plain", "none"),
    mca("mca.off", "Off", "oauth2", { enabled: false }),
    mca("mca.admin", "Admin", "oauth2", { role: "admin" }),
    mca("mca.unset", "Unset", "oauth2"),
  ])
  await Promise.all([
    channel("ch_iris", PABLO, IRIS),
    channel("ch_maya", PABLO, MAYA),
    channel("ch_sara", SARA, MAYA),
    channel("ch_reader", READER, MAYA),
    channel("ch_shared", PABLO, MAYA, "shared"),
    task("t_iris", "ch_iris", IRIS),
    task("t_maya", "ch_maya", MAYA),
  ])
  connected = new Set()
  replies = []
  blocked = []
  installed = []
  events = []
  installFails = null
  mcas = new McaService(db)
  mcas.setWorkspaceService({
    canWrite: async (_ws: string, userId: string) => userId !== READER && !installFails,
    canAdmin: async () => true,
    getWorkspace: async () => ({ workspaceId: WS, volumeId: "vol_1", ownerId: PABLO }),
  } as Any)
  requests = service()
})

describe("asking for an app", () => {
  it("[PREQ-AC-2] each state of the app gives its card or its message", async () => {
    expect((await card((await open("ch_iris", IRIS)).requestId)).step).toEqual({
      kind: "install",
      connects: true,
      inWindow: true,
    })
    expect((await card((await open("ch_iris", IRIS, "Plain")).requestId)).step).toEqual({
      kind: "install",
      connects: false,
      inWindow: false,
    })
    // Only the private app of another member: for this person it is not there.
    await app("app_sara", "mca.google.drive", SARA, "personal")
    expect((await open("ch_iris", IRIS, "Google Drive")).step).toBe("install")

    await app("app_cal", "mca.google.calendar", PABLO, "personal")
    const calendar = await open("ch_iris", IRIS, "mca.google.calendar")
    expect((await card(calendar.requestId)).step).toEqual({
      kind: "connect",
      appId: "app_cal",
      keys: null,
      via: null,
    })
    connected.add("app_cal")
    expect((await card(calendar.requestId)).step).toEqual({
      kind: "access",
      accounts: [{ appId: "app_cal", name: "app_cal" }],
    })
    await give(MAYA, "app_cal")
    expect(await ask("ch_maya", MAYA, "Google Calendar")).toEqual({
      status: "usable",
      app: "Google Calendar",
    })
    for (const name of ["Stripe", "Off", "Admin", "Unset"])
      expect(await ask("ch_iris", IRIS, name)).toEqual({ status: "unavailable" })
    expect(await all()).toHaveLength(4)
  })

  it("[PREQ-AC-2] an ambiguous name is refused with the ids, and the reason is short", async () => {
    const said = await ask("ch_iris", IRIS, "google").catch((e) => e)
    expect(said.code).toBe("AMBIGUOUS_APP")
    expect(said.message).toContain("mca.google.calendar, mca.google.drive")
    expect((await open("ch_iris", IRIS, "calendar")).mcaId).toBe("mca.google.calendar")
    expect(await code(ask("ch_iris", IRIS, "Gmail", ""))).toBe("INVALID_REQUEST")
    expect(await code(ask("ch_iris", IRIS, "Gmail", "x".repeat(241)))).toBe("INVALID_REQUEST")
  })

  it("[PREQ-AC-3] it stops its task and no other, and only the answer moves it", async () => {
    const request = await open("ch_iris", IRIS)
    expect((await state("t_iris")).state).toBe("blocked")
    expect((await state("t_iris")).blockedReason).toContain("Gmail")
    expect((await state("t_maya")).state).toBe("working")
    // Writing in the conversation.
    await resumeBlockedTask(db, autoplay, "ch_iris", "the person wrote")
    expect((await state("t_iris")).state).toBe("blocked")
    // Another process finds the same.
    requests = service()
    await requests.sweep()
    expect((await requests.waitingFor(WS, PABLO)).map((r) => r.requestId)).toEqual([
      request.requestId,
    ])
    await requests.refuse(WS, request.requestId, PABLO)
    expect((await state("t_iris")).state).toBe("working")
  })

  it("[PREQ-AC-3] a task that also waits for a decision goes on when it has both", async () => {
    const decisions = new DecisionService(db, {
      blockTask: async () => {},
      deliver: (d: Any) => deliverDecisions(db, autoplay, d),
      broadcast: () => {},
      emit: () => {},
      canAccessChannel: async () => true,
      now: () => new Date(),
    } as Any)
    const request = await open("ch_iris", IRIS)
    const yesNo = { label: "Yes", result: "Done." }
    const decision = await decisions.propose(
      { workspaceId: WS, channelId: "ch_iris", messageId: null },
      { kind: "agent", id: IRIS },
      {
        question: "Do we write today?",
        context: "It matters.",
        ask: { kind: "yes-no", yes: yesNo, no: yesNo, recommended: "yes" },
      },
    )
    await requests.refuse(WS, request.requestId, PABLO)
    expect(replies).toEqual([])
    expect((await state("t_iris")).state).toBe("blocked")
    await db
      .collection("decisions")
      .updateOne({ decisionId: decision.decisionId }, { $set: { status: "rejected" } })
    await requests.sweep()
    expect(replies).toHaveLength(1)
    expect((await state("t_iris")).state).toBe("working")
    await requests.sweep()
    expect(replies).toHaveLength(1)
  })

  it("[PREQ-AC-4] two agents that need the same app are one request, and one answer sends both on", async () => {
    const [a, b] = await Promise.all([
      open("ch_iris", IRIS, "Gmail", "To write to customers."),
      open("ch_maya", MAYA, "Gmail", "To write to three sellers."),
    ])
    expect(a.requestId).toBe(b.requestId)
    await open("ch_iris", IRIS, "Gmail", "Again.")
    const [only, ...rest] = await all()
    expect(rest).toEqual([])
    expect((await card(only.requestId)).askers.map((x) => x.reason).sort()).toEqual([
      "To write to customers.",
      "To write to three sellers.",
    ])
    expect(blocked.sort()).toEqual(["t_iris", "t_maya"])
    await requests.refuse(WS, only.requestId, PABLO)
    expect(replies.map((r) => r.channelId).sort()).toEqual(["ch_iris", "ch_maya"])
  })
})

describe("who answers", () => {
  it("[PREQ-AC-5] another member does not see it, and only who can write installs", async () => {
    const mine = await open("ch_iris", IRIS)
    expect(await requests.waitingFor(WS, SARA)).toEqual([])
    expect(await code(requests.get(WS, mine.requestId, SARA))).toBe("ACCESS_DENIED")
    expect(await code(requests.press(WS, mine.requestId, SARA))).toBe("ACCESS_DENIED")
    expect(await code(requests.refuse(WS, mine.requestId, SARA))).toBe("ACCESS_DENIED")
    const theirs = await open("ch_reader", MAYA)
    expect(await code(requests.press(WS, theirs.requestId, READER))).toBe("NO_WRITE_ACCESS")
    expect(await db.collection("apps").countDocuments()).toBe(0)
    expect((await card(theirs.requestId, READER)).step?.kind).toBe("install")
  })

  it("[PREQ-AC-5] connecting a shared app waits for its installer, then everybody goes on", async () => {
    await app("app_gmail", "mca.google.gmail", SARA, "shared")
    const asked = await open("ch_iris", IRIS)
    expect(asked.userId).toBe(SARA)
    expect(await requests.waitingFor(WS, PABLO)).toEqual([])
    // Connected from its own window: who asked can now give access.
    await connect("app_gmail")
    expect((await requests.waitingFor(WS, SARA)).length).toBe(0)
    const [now] = await requests.waitingFor(WS, PABLO)
    expect(now.step).toBe("access")
    // The card of the conversation follows it.
    expect((await card(asked.askers[0].asked)).requestId).toBe(now.requestId)
    await requests.press(WS, now.requestId, PABLO)
    expect((await card(now.requestId)).status).toBe("done")
    expect(replies).toHaveLength(1)
  })
})

describe("doing it", () => {
  it("[PREQ-AC-7] one press installs and goes on to the connection, and both agents end with access", async () => {
    const { requestId } = await open("ch_iris", IRIS)
    await open("ch_maya", MAYA)
    await requests.press(WS, requestId, PABLO)
    const [created] = (await db.collection("apps").find().toArray()) as Any[]
    expect(created).toMatchObject({ installedBy: PABLO, scope: "personal" })
    expect(installed).toEqual([created.appId])
    const half = await card(requestId)
    expect(half.step).toEqual({ kind: "connect", appId: created.appId, keys: null, via: null })
    expect(half).toMatchObject({ status: "open", halfDone: true, sharesAccount: false })
    expect(replies).toEqual([])
    await connect(created.appId)
    expect((await card(requestId)).status).toBe("done")
    for (const agentId of [IRIS, MAYA])
      expect(await mcas.hasAccess(agentId, created.appId)).toBe(true)
    expect(replies).toHaveLength(2)
    expect(replies[0].notice.eventData).toMatchObject({ app: "Gmail", status: "done" })
  })

  it("[PREQ-AC-7] two presses at once install one app", async () => {
    const { requestId } = await open("ch_iris", IRIS)
    const pressed = await Promise.all([
      code(requests.press(WS, requestId, PABLO)),
      code(requests.press(WS, requestId, PABLO)),
    ])
    expect(pressed).toContain("ok")
    expect(await db.collection("apps").countDocuments()).toBe(1)
  })

  it("[PREQ-AC-7] an agent that joins after the press is not given access without asking", async () => {
    const { requestId } = await open("ch_iris", IRIS)
    await requests.press(WS, requestId, PABLO)
    await Bun.sleep(5)
    await open("ch_maya", MAYA)
    const { appId } = (await db.collection("apps").findOne({})) as Any
    await connect(appId)
    expect(await mcas.hasAccess(IRIS, appId)).toBe(true)
    expect(await mcas.hasAccess(MAYA, appId)).toBe(false)
    expect((await card(requestId)).step?.kind).toBe("access")
    await requests.press(WS, requestId, PABLO)
    expect(await mcas.hasAccess(MAYA, appId)).toBe(true)
    expect((await card(requestId)).status).toBe("done")
  })

  it("[PREQ-AC-7] with two connected accounts the card asks which", async () => {
    await app("app_work", "mca.google.gmail", PABLO, "personal", "gmail-work")
    await app("app_home", "mca.google.gmail", PABLO, "personal", "gmail-home")
    connected = new Set(["app_work", "app_home"])
    const { requestId } = await open("ch_iris", IRIS)
    const { step } = await card(requestId)
    expect(step?.kind === "access" && step.accounts.map((a) => a.name).sort()).toEqual([
      "gmail-home",
      "gmail-work",
    ])
    expect(await code(requests.press(WS, requestId, PABLO))).toBe("CHOOSE_ACCOUNT")
    await requests.press(WS, requestId, PABLO, "app_work")
    expect(await mcas.hasAccess(IRIS, "app_work")).toBe(true)
    expect(await mcas.hasAccess(IRIS, "app_home")).toBe(false)
  })

  it("[PREQ-AC-7] from a shared conversation the card warns first and the app is shared", async () => {
    const { requestId } = await open("ch_shared", MAYA)
    expect((await card(requestId)).sharesAccount).toBe(true)
    // Another member already has a private one with that name.
    await app("app_sara", "mca.google.gmail", SARA, "personal", "gmail")
    await requests.press(WS, requestId, PABLO)
    expect(await db.collection("apps").findOne({ installedBy: PABLO })).toMatchObject({
      scope: "shared",
    })
    const plain = await open("ch_shared", MAYA, "Plain")
    expect((await card(plain.requestId)).sharesAccount).toBe(false)
  })

  it("[PREQ-AC-7] the card has the fields of the key and never its value", async () => {
    const { requestId } = await open("ch_iris", IRIS, "Holded")
    await requests.press(WS, requestId, PABLO)
    const { step } = await card(requestId)
    expect(step).toMatchObject({ keys: [{ name: "APIKEY", label: "API Key", required: true }] })
    const { appId } = (await db.collection("apps").findOne({})) as Any
    await connect(appId)
    expect((await card(requestId)).status).toBe("done")
    const kept = JSON.stringify([step, await all(), replies, events])
    expect(kept).not.toContain(SECRET)
  })

  it("[PREQ-AC-8] a failed install says why and can be tried again", async () => {
    const { requestId } = await open("ch_iris", IRIS)
    installFails = "down"
    expect(await code(requests.press(WS, requestId, PABLO))).toBe("INSTALL_FAILED")
    expect((await card(requestId)).step?.kind).toBe("install")
    installFails = null
    await requests.press(WS, requestId, PABLO)
    expect((await card(requestId)).step?.kind).toBe("connect")
  })

  it("[PREQ-AC-8] what is done elsewhere moves it on or closes it", async () => {
    const { requestId } = await open("ch_iris", IRIS)
    await app("app_gmail", "mca.google.gmail", PABLO, "personal")
    await requests.sweep()
    expect((await requests.waitingFor(WS, PABLO))[0].step).toBe("connect")
    await connect("app_gmail")
    expect((await requests.waitingFor(WS, PABLO))[0].step).toBe("access")
    await give(IRIS, "app_gmail")
    await requests.sweep()
    expect((await card(requestId)).status).toBe("done")
    expect(replies).toHaveLength(1)
  })
})

describe("the answer", () => {
  it("[PREQ-AC-9] after a 'Not now' the task goes on and cannot ask for it again", async () => {
    const { requestId } = await open("ch_iris", IRIS)
    await requests.refuse(WS, requestId, PABLO)
    expect(replies[0].notice.prompt).toContain("will not give you Gmail")
    expect(await code(ask("ch_iris", IRIS))).toBe("ALREADY_REFUSED")
    expect((await ask("ch_iris", IRIS, "Holded")).status).toBe("requested")
    expect((await ask("ch_maya", MAYA)).status).toBe("requested")
    expect(await code(requests.refuse(WS, requestId, PABLO))).toBe("CLOSED")
  })

  it("[PREQ-AC-9] the person's words reach every agent, and the app can be asked for again", async () => {
    const { requestId } = await open("ch_iris", IRIS)
    await open("ch_maya", MAYA)
    expect(await code(requests.say(WS, requestId, PABLO, { text: " ", files: [] }))).toBe(
      "INVALID_REQUEST",
    )
    await requests.say(WS, requestId, PABLO, { text: "Only Maya.", files: [] })
    expect(replies).toHaveLength(2)
    for (const r of replies) expect(r.notice.prompt).toContain("Only Maya.")
    expect((await state("t_iris")).state).toBe("working")
    expect((await ask("ch_maya", MAYA)).status).toBe("requested")
  })

  it("[PREQ-AC-9] a deleted conversation asks no more", async () => {
    const { requestId } = await open("ch_iris", IRIS)
    await open("ch_maya", MAYA)
    const deletion = new DeletionService(db)
    await deletion.deleteChannel("ch_iris", PABLO)
    expect((await card(requestId)).askers.map((a) => a.agent.name)).toEqual(["Maya Chen"])
    await deletion.deleteChannel("ch_maya", PABLO)
    expect(await requests.waitingFor(WS, PABLO)).toEqual([])
  })
})

describe("the app of the agents", () => {
  const call = (action: string, body: object, caller?: object, mcaId = REQUESTS_MCA_ID) => {
    setMcaActionDeps({ appRequests: requests })
    return handleMcaAction({ mcaId, caller } as Any, db, `requests/${action}`, body as Any)
  }

  it("[PREQ-AC-1] asks as the agent of the call, and cannot answer for a person", async () => {
    const caller = { userId: PABLO, agentId: IRIS, channelId: "ch_iris" }
    const body = { app: "Gmail", reason: "To write.", agentId: MAYA, channelId: "ch_maya" }
    const asked = (await call("request-app", body, caller)) as Any
    expect(asked.body).toMatchObject({ status: "requested", workspaceId: WS, app: "Gmail" })
    expect((await all())[0].askers.map((a: Any) => a.agentId)).toEqual([IRIS])
    expect((await card(asked.body.requestId)).status).toBe("open")
    for (const action of ["press", "refuse", "say", "answer"])
      expect((await call(action, { requestId: asked.body.requestId }, caller)).status).toBe(404)
    expect((await call("request-app", body)).status).toBe(403)
    expect((await call("request-app", body, caller, "mca.other")).status).toBe(403)
    const unknown = (await call("request-app", { ...body, app: "Stripe" }, caller)) as Any
    expect(unknown.body.status).toBe("unavailable")
  })

  it("[PREQ-AC-10] show-app-auth gives the same request, not a second one", async () => {
    await app("app_gmail", "mca.google.gmail", PABLO, "personal")
    await db.collection("channels").updateMany({}, { $set: { workspaceId: WS } })
    const { requestId } = await open("ch_iris", IRIS)
    let sent: Any
    const res = { writeHead: () => {}, setHeader: () => {}, end: (b: string) => (sent = JSON.parse(b)) }
    const show = (channelId: string, agentId: string) =>
      handleAppShowAuth(
        res as Any,
        { userId: PABLO, channelId: "app_core", callerChannelId: channelId, callerAgentId: agentId },
        db,
        "app_gmail",
        { getAuthStatus: async () => ({ status: "needs_user_auth", authType: "oauth2" }) } as Any,
        requests,
      )
    await show("ch_iris", IRIS)
    await show("ch_maya", MAYA)
    expect(await all()).toHaveLength(1)
    expect(sent).toMatchObject({ displayed: true, workspaceId: WS })
    expect((await card(sent.requestId)).requestId).toBe(requestId)
    expect((await card(requestId)).askers).toHaveLength(2)
  })

  it("[PREQ-AC-5] the person's actions check the workspace and the request", async () => {
    const handlers = new Map<string, Any>()
    register({ register: (n: string, h: Any) => handlers.set(n, h) } as Any, {
      db,
      requests,
      keepVoiceNote: async () => ({ url: "u", text: "Use mine" }),
    })
    const { requestId } = await open("ch_iris", IRIS)
    const run = (action: string, userId: string, data: object = {}) =>
      handlers.get(`app-request.${action}`)({ userId }, { workspaceId: WS, requestId, ...data })
    expect(await code(run("get", "user_stranger"))).toBe("ACCESS_DENIED")
    expect(await code(run("say", SARA, { text: "x", files: [] }))).toBe("ACCESS_DENIED")
    expect((await run("of-task", PABLO, { nodeId: "t_iris" })).requestIds).toEqual([requestId])
    expect((await run("of-task", SARA, { nodeId: "t_iris" })).requestIds).toEqual([])
    const { request } = await run("get", PABLO)
    expect(request).toMatchObject({ workspaceName: "Owning", canAnswer: true })
    expect(request.askers[0].origin).toEqual({ kind: "task", nodeId: "t_iris" })
    const audio = { data: "AA", mimeType: "audio/webm", seconds: 2 }
    const said = await run("say", PABLO, { text: "", audio, files: [] })
    expect(said.request).toMatchObject({ status: "said", said: "Use mine" })
  })
})

describe("the migrations", () => {
  it("[PREQ-AC-10] the connections that waited become requests", async () => {
    await app("app_gmail", "mca.google.gmail", PABLO, "personal")
    const entry = { userId: PABLO, appId: "app_gmail", registeredAt: 1000 }
    await db.collection("awaiting_auth").insertMany([
      { ...entry, channelId: "ch_iris" },
      { ...entry, channelId: "ch_maya" },
      { ...entry, channelId: "ch_gone" },
      { ...entry, appId: "app_gone", channelId: "ch_iris" },
    ])
    await migration.up(db)
    await migration.up(db)
    expect(await db.listCollections({ name: "awaiting_auth" }).toArray()).toEqual([])
    const [waiting, ...rest] = await requests.waitingFor(WS, PABLO)
    expect(rest).toEqual([])
    expect((await card(waiting.requestId)).askers.map((a) => a.agent.name)).toEqual([
      "Iris Vidal",
      "Maya Chen",
    ])
  })

  const failingDrop = (error: { code?: number; message: string }) =>
    new Proxy(db, {
      get(target, prop) {
        if (prop !== "collection") return Reflect.get(target, prop)
        return (name: string) => {
          const col = target.collection(name)
          if (name !== "awaiting_auth") return col
          return new Proxy(col, {
            get(c, p) {
              if (p === "drop") return async () => Promise.reject(Object.assign(new Error(error.message), error))
              const value = Reflect.get(c, p)
              return typeof value === "function" ? value.bind(c) : value
            },
          })
        }
      },
    }) as Db

  it("[PREQ-AC-10] a run that stopped before dropping the old rows is run again without a second request", async () => {
    await app("app_gmail", "mca.google.gmail", PABLO, "personal")
    const entry = { userId: PABLO, appId: "app_gmail", registeredAt: 1000 }
    await db.collection("awaiting_auth").insertMany([
      { ...entry, channelId: "ch_iris" },
      { ...entry, channelId: "ch_maya", registeredAt: 2000 },
    ])
    expect(await code(migration.up(failingDrop({ code: 13, message: "not authorized" })))).toBe(13)
    expect(await db.collection("awaiting_auth").countDocuments()).toBe(2)
    await migration.up(db)
    const stored = await all()
    expect(stored).toHaveLength(1)
    expect(stored[0].askers.map((a: Any) => a.channelId)).toEqual(["ch_iris", "ch_maya"])
    expect(await db.listCollections({ name: "awaiting_auth" }).toArray()).toEqual([])
  })

  it("[PREQ-AC-10] a request half written by an earlier run gets the askers it lacks, once each", async () => {
    await app("app_gmail", "mca.google.gmail", PABLO, "personal")
    await app("app_drive", "mca.google.drive", PABLO, "personal")
    const at = new Date(1000)
    await db.collection("app_requests").insertOne({
      workspaceId: WS,
      requestId: "areq_earlier",
      userId: PABLO,
      mcaId: "mca.google.gmail",
      appName: "Gmail",
      onlyAppId: "app_gmail",
      status: "open",
      askers: [
        { agentId: IRIS, channelId: "ch_iris", nodeId: null, reason: null, asked: "areq_a", at, told: false },
      ],
      step: "connect",
      connects: true,
      pressed: null,
      by: null,
      said: null,
      undelivered: false,
      busyUntil: at,
      createdAt: at,
      updatedAt: at,
      resolvedAt: null,
    })
    const entry = { userId: PABLO, appId: "app_gmail", registeredAt: 1000 }
    await db.collection("awaiting_auth").insertMany([
      { ...entry, channelId: "ch_iris" },
      { ...entry, channelId: "ch_maya" },
      { ...entry, channelId: "ch_maya", registeredAt: 3000 },
      { ...entry, appId: "app_drive", channelId: "ch_iris" },
    ])
    await migration.up(db)
    const stored = await all()
    expect(stored).toHaveLength(2)
    const gmail = stored.find((r) => r.onlyAppId === "app_gmail")
    expect(gmail.requestId).toBe("areq_earlier")
    expect(gmail.askers.map((a: Any) => a.channelId)).toEqual(["ch_iris", "ch_maya"])
    const drive = stored.find((r) => r.onlyAppId === "app_drive")
    expect(drive.askers.map((a: Any) => a.channelId)).toEqual(["ch_iris"])
  })

  const openRequest = (requestId: string, onlyAppId: string | null, channels: string[]) => {
    const at = new Date(1000)
    return db.collection("app_requests").insertOne({
      workspaceId: WS,
      requestId,
      userId: PABLO,
      mcaId: "mca.google.gmail",
      appName: "Gmail",
      onlyAppId,
      status: "open",
      askers: channels.map((channelId) => ({
        agentId: IRIS,
        channelId,
        nodeId: null,
        reason: null,
        asked: `asked_${channelId}`,
        at,
        told: false,
      })),
      step: "connect",
      connects: true,
      pressed: null,
      by: null,
      said: null,
      undelivered: false,
      busyUntil: at,
      createdAt: at,
      updatedAt: at,
      resolvedAt: null,
    })
  }

  it("[PREQ-AC-10] joining an open request for any account of the app narrows it to that installation", async () => {
    await app("app_gmail", "mca.google.gmail", PABLO, "personal")
    await openRequest("areq_any", null, ["ch_iris"])
    await db.collection("awaiting_auth").insertMany([
      { userId: PABLO, appId: "app_gmail", channelId: "ch_iris", registeredAt: 1000 },
      { userId: PABLO, appId: "app_gmail", channelId: "ch_maya", registeredAt: 2000 },
    ])
    await migration.up(db)
    const stored = await all()
    expect(stored).toHaveLength(1)
    expect(stored[0]).toMatchObject({ requestId: "areq_any", onlyAppId: "app_gmail" })
    expect(stored[0].askers.map((a: Any) => a.channelId)).toEqual(["ch_iris", "ch_maya"])
    expect(stored[0].updatedAt.getTime()).toBeGreaterThan(1000)
  })

  it("[PREQ-AC-10] a conversation already in one open request of the app is not added to another", async () => {
    await app("app_gmail", "mca.google.gmail", PABLO, "personal")
    await openRequest("areq_any", null, ["ch_iris"])
    await openRequest("areq_this", "app_gmail", ["ch_maya"])
    await db.collection("awaiting_auth").insertMany([
      { userId: PABLO, appId: "app_gmail", channelId: "ch_iris", registeredAt: 1000 },
      { userId: PABLO, appId: "app_gmail", channelId: "ch_maya", registeredAt: 2000 },
    ])
    await migration.up(db)
    const channels = (await all()).flatMap((r) => r.askers.map((a: Any) => a.channelId)).sort()
    expect(channels).toEqual(["ch_iris", "ch_maya"])
  })

  it("[PREQ-AC-10] a database with no pending connections, like a stock 1.6.2 one, is left as it was", async () => {
    await migration.up(db)
    await migration.up(db)
    expect(await all()).toEqual([])
    expect(await db.listCollections({ name: "awaiting_auth" }).toArray()).toEqual([])
  })

  it("[PREQ-AC-10] the old rows stay when they cannot be dropped, and the next run finishes", async () => {
    await app("app_gmail", "mca.google.gmail", PABLO, "personal")
    await db
      .collection("awaiting_auth")
      .insertOne({ userId: PABLO, appId: "app_gmail", channelId: "ch_iris", registeredAt: 1000 })
    expect(await code(migration.up(failingDrop({ code: 13, message: "not authorized" })))).toBe(13)
    expect(await db.collection("awaiting_auth").countDocuments()).toBe(1)
    expect(await code(migration.up(failingDrop({ code: 26, message: "ns not found" })))).toBe("ok")
    await migration.up(db)
    expect(await all()).toHaveLength(1)
  })

  it("[PREQ-AC-13] the stored prompts say it, and undoing it restores them", async () => {
    const before =
      "check the catalog first (`list-catalog-apps`). If it is there, propose it; if not, say Teros has no integration for it."
    await db.collection("agent_cores").insertMany([
      { coreId: "agent", systemPrompt: `Mine. ${before} End.` },
      { coreId: "super-agent", systemPrompt: "Rewritten by an operator." },
    ])
    const read = async () =>
      (await db.collection("agent_cores").find().sort({ coreId: 1 }).toArray()).map(
        (c) => c.systemPrompt,
      )
    const original = await read()
    await prompts.up(db)
    const [agent, superAgent] = await read()
    expect(agent).toContain("ask the user for it with `request-app`, never as text or as a decision")
    expect(superAgent).toBe("Rewritten by an operator.")
    await prompts.down?.(db)
    expect(await read()).toEqual(original)
  })
})
