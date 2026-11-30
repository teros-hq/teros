import { describe, expect, it, mock } from "bun:test"
import type { WsHandlerContext } from "@teros/shared"
import { register } from "../../src/handlers/domains/terminal/index"
import { PtyManager } from "../../src/services/pty-manager"

function makeHost() {
  return {
    appId: "app_fakehost01",
    key: "app_fakehost01",
    container: "teros-term-fake",
    workspaceId: "work_1",
    onAttr: null,
    onPause: null,
    onDisconnect: null,
    async createWindow(meta: any, opts: any) {
      return { ...meta, windowId: "@1", paneId: "%1", panePid: 100, cols: opts.cols, rows: opts.rows, activityAt: Date.now(), command: "", agentState: "", lease: "" }
    },
    bind() {},
    async write() {},
    async resize() {},
    async kill() {},
    async setPaneOption() {},
    async setWindowOption() {},
    async screen() {
      return { cols: 80, rows: 24, lines: ["$ "], cursor: { x: 0, y: 0, visible: true }, title: "", command: "", alternateScreen: false }
    },
  } as any
}

async function setup() {
  const manager = new PtyManager({ broadcastToTopic() {} } as any, {})
  await manager.createInHost(makeHost(), "t1", 80, 24, "work_1", { title: "T", kind: "shell", createdBy: "agent:app_terminal" })
  return manager
}

const at = (s: number) => new Date(Date.parse("2026-11-16T20:00:00.000Z") + s * 1000)

describe("a block keeps the time it started", () => {
  it("[TOM-AC-31] a new message while still blocked (the selection moved) keeps since; a new block starts it again", async () => {
    const manager = await setup()
    await manager.setAgentState("t1", { state: "blocked", message: "Pick (selected: 1. A)", at: at(0), source: "heuristic" })
    await manager.setAgentState("t1", { state: "blocked", message: "Pick (selected: 2. B)", at: at(60), source: "heuristic" })
    expect(manager.describe("t1")?.agentState?.since).toEqual(at(0))
    await manager.setAgentState("t1", { state: "working", at: at(90), source: "heuristic" })
    await manager.setAgentState("t1", { state: "blocked", message: "Next?", at: at(120), source: "heuristic" })
    expect(manager.describe("t1")?.agentState?.since).toEqual(at(120))
  })
})

describe("the last time an agent was on a session", () => {
  it("[TOM-AC-31] starting and ending a wait both mark it", async () => {
    const manager = await setup()
    expect(manager.describe("t1")?.agentSeenAt ?? null).toBeNull()
    const who = { kind: "agent" as const, id: "agent_ada", name: "Ada" }
    const before = Date.now()
    manager.agentWatching("t1", who, true)
    const started = manager.describe("t1")?.agentSeenAt ?? 0
    expect(started).toBeGreaterThanOrEqual(before)
    await new Promise((r) => setTimeout(r, 5))
    manager.agentWatching("t1", who, false)
    expect(manager.describe("t1")?.agentSeenAt ?? 0).toBeGreaterThan(started)
  })
})

async function withHandlers() {
  const manager = await setup()
  const handlers = new Map<string, (ctx: WsHandlerContext, data: unknown) => Promise<any>>()
  register({ register: (a: string, h: any) => handlers.set(a, h) } as any, {
    pubSubService: { subscribeSession: mock(() => {}), unsubscribeSession: mock(() => {}), broadcastToTopic: () => {} } as any,
    ptyManager: manager,
    mcaService: { getApp: async (appId: string) => ({ appId, ownerId: "work_1" }) } as any,
    mcaManager: {} as any,
    db: {
      collection: (name: string) => ({
        findOne: async (filter: any) =>
          name === "workspaces" ? { workspaceId: filter.workspaceId, ownerId: "u_owner", status: "active" } : null,
      }),
    } as any,
    identities: {
      human: async (userId: string) => ({ kind: "human", id: userId, name: userId }),
      agent: async (_ctx: unknown, agentId?: unknown) => ({ kind: "agent", id: String(agentId ?? "agent_x"), name: "X" }),
    },
  })
  const wait = (ctx: WsHandlerContext) =>
    handlers.get("terminal.wait")!(ctx, { terminalId: "t1", until: "text", text: "never shows", timeoutMs: 200, agentId: "agent_x" })
  return { manager, wait }
}

describe("only an agent in a conversation is on the session while it waits", () => {
  it("[TOM-AC-31] an agent's tool wait (the terminal app's bridge) counts", async () => {
    const { manager, wait } = await withHandlers()
    const pending = wait({ userId: "u_owner", sessionId: "mca:app_terminal", ip: "mca:mca.teros.terminal" } as any)
    await new Promise((r) => setTimeout(r, 30))
    expect(manager.agentWatchers("t1").map((w) => w.id)).toEqual(["agent_x"])
    await pending
    expect(manager.describe("t1")?.agentSeenAt).not.toBeNull()
  })

  it("[TOM-AC-31] a service's watch with no conversation (the task runner) does not", async () => {
    const { manager, wait } = await withHandlers()
    const runner = {
      userId: "u_owner",
      sessionId: "mca:app_bash",
      ip: "runner",
      actor: { kind: "agent", agentId: "agent_x", workspaceId: "work_1", appId: "app_bash" },
    } as any
    const pending = wait(runner)
    await new Promise((r) => setTimeout(r, 30))
    expect(manager.agentWatchers("t1")).toEqual([])
    await pending
    expect(manager.describe("t1")?.agentSeenAt).toBeNull()
  })
})
