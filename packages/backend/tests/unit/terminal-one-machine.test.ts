import { describe, expect, it } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { WsHandlerContext } from "@teros/shared"
import { register } from "../../src/handlers/domains/terminal/index"
import { PtyManager } from "../../src/services/pty-manager"
import { TermHostManager } from "../../src/services/terminal/term-host"

const WORKSPACE = "work_a"
const person = (id: string): WsHandlerContext =>
  ({ userId: id, sessionId: `sess_${id}`, ip: "127.0.0.1" }) as any
const ada = () => person("u_ada")
const quinn = () => person("u_quinn")
const rita = () => person("u_rita")
const eve = () => person("u_eve")
const agent = (): WsHandlerContext =>
  ({ userId: "u_ada", sessionId: "mca:app_term_a", ip: "mca:mca.teros.terminal" }) as any

interface FakeHost {
  key: string
  appId: string
  container: string
  windows: Array<{ meta: any; opts: any }>
  [k: string]: any
}

function makeHost(key: string, appId: string, container: string): FakeHost {
  const windows: Array<{ meta: any; opts: any }> = []
  return {
    appId,
    key,
    container,
    workspaceId: WORKSPACE,
    windows,
    onAttr: null,
    onPause: null,
    onDisconnect: null,
    async createWindow(meta: any, opts: any) {
      windows.push({ meta, opts })
      return {
        ...meta,
        windowId: `@${windows.length}`,
        paneId: `%${meta.terminalId}`,
        panePid: 100,
        cols: opts.cols,
        rows: opts.rows,
        activityAt: Date.now(),
        command: "",
        agentState: "",
        lease: "",
      }
    },
    bind() {},
    writes: [] as string[],
    async write(_paneId: string, data: string) {
      this.writes.push(data)
    },
    async resize() {},
    async kill() {},
    async setPaneOption() {},
    async setWindowOption() {},
    async serverOption() {
      return ""
    },
    execs: [] as Array<{ command: string; cwd: string; timeoutMs: number; env?: Record<string, string> }>,
    async exec(command: string, cwd: string, timeoutMs: number, env?: Record<string, string>) {
      this.execs.push({ command, cwd, timeoutMs, ...(env ? { env } : {}) })
      return { code: 0, stdout: `ran ${command}`, stderr: "" }
    },
    scripts: [] as string[],
    async runScript(script: string) {
      this.scripts.push(script)
      return { code: 0, stdout: "cwd-ok", stderr: "" }
    },
    async screen() {
      return {
        cols: 80,
        rows: 24,
        lines: ["$ "],
        cursor: { x: 0, y: 0, visible: true },
        title: "",
        command: "",
        alternateScreen: false,
      }
    },
  }
}

/** Provider the agent fixture is pinned to. setup() sets it from the key under test. */
let pinnedProviderId: string | null = null

const db = {
  collection: (name: string) => ({
    findOne: async (filter: any) => {
      if (name === "workspaces")
        return { workspaceId: filter.workspaceId, ownerId: "u_ada", status: "active" }
      if (name === "agents")
        return { agentId: filter.agentId, selectedProviderId: pinnedProviderId }
      if (name !== "workspace_members") return null
      if (filter.userId === "u_quinn")
        return { workspaceId: WORKSPACE, userId: "u_quinn", role: "write", status: "active" }
      if (filter.userId === "u_rita")
        return { workspaceId: WORKSPACE, userId: "u_rita", role: "read", status: "active" }
      return null
    },
  }),
} as any

interface BashApp {
  appId: string
  scope: "personal" | "shared"
  installedBy: string
  createdAt: string
}

const ADAS_PERSONAL_BASH: BashApp = {
  appId: "app_bash_a",
  scope: "personal",
  installedBy: "u_ada",
  createdAt: "2026-11-01T00:00:00.000Z",
}

async function setup(
  opts: { idleTakeoverMs?: number; providerKey?: string; bashApps?: BashApp[]; nanKey?: string } = {},
) {
  const bashApps = opts.bashApps ?? [ADAS_PERSONAL_BASH]
  pinnedProviderId = opts.providerKey ? "p1" : opts.nanKey ? "p_nan" : null
  const manager = new PtyManager({ broadcastToTopic() {} } as any, {
    lease: { idleTakeoverMs: opts.idleTakeoverMs ?? 60_000 },
  })
  const hosts = new Map<string, FakeHost>()
  const startingNow = new Set<string>()
  const asked: Array<{ workspaceId: string; appId: string }> = []
  const hostOf = (workspaceId: string, appId = "app_bash_a"): FakeHost => {
    const known = hosts.get(workspaceId)
    if (known) return known
    const made = makeHost(workspaceId, appId, `teros-term-fake-${workspaceId}`)
    hosts.set(workspaceId, made)
    return made
  }
  manager.useTermHosts({
    stackId: "teros_test",
    all: () => [...hosts.values()],
    running: async (workspaceId: string) => hosts.get(workspaceId) ?? null,
    ensure: async (workspaceId: string, appId: string) => {
      asked.push({ workspaceId, appId })
      return hostOf(workspaceId, appId)
    },
    discover: async () => [],
    isStarting: (workspaceId: string) => startingNow.has(workspaceId),
  } as any)
  const sent: Array<{ topic: string; event: any }> = []
  const subscriptions: Array<{ session: string; topic: string }> = []
  const handlers = new Map<string, (ctx: WsHandlerContext, data: unknown) => Promise<any>>()
  const appOf = (appId: string) => {
    const bash = bashApps.find((a) => a.appId === appId)
    if (bash) return { ...bash, ownerId: WORKSPACE, mcaId: "mca.teros.bash", status: "active" }
    if (appId === "app_term_a")
      return {
        appId,
        ownerId: WORKSPACE,
        mcaId: "mca.teros.terminal",
        scope: "shared",
        installedBy: "u_ada",
        status: "active",
        createdAt: "2026-11-01T00:00:00.000Z",
      }
    return null
  }
  register({ register: (a: string, h: any) => handlers.set(a, h) } as any, {
    pubSubService: {
      subscribeSession: (session: string, topic: string) => subscriptions.push({ session, topic }),
      unsubscribeSession: (session: string, topic: string) => {
        for (let i = subscriptions.length - 1; i >= 0; i--)
          if (subscriptions[i].session === session && subscriptions[i].topic === topic)
            subscriptions.splice(i, 1)
      },
      broadcastToTopic: (topic: string, event: any) => sent.push({ topic, event }),
    } as any,
    ptyManager: manager,
    mcaService: {
      getApp: async (appId: string) => appOf(appId),
      listWorkspaceApps: async (workspaceId: string) =>
        workspaceId === WORKSPACE
          ? [...bashApps.map((a) => appOf(a.appId)), appOf("app_term_a")]
          : [],
      isAppVisibleTo: (app: BashApp, userId: string) =>
        app.scope === "shared" || app.installedBy === userId,
    } as any,
    mcaManager: { executeTool: async () => ({}) } as any,
    exec: () => "mca-teros-bash-a",
    db,
    providerService: opts.providerKey
      ? ({
          listUserProviders: async () => [
            { providerId: "p1", providerType: "anthropic", status: "active" },
          ],
          getProviderSecrets: async () => ({ apiKey: opts.providerKey }),
        } as any)
      : opts.nanKey
        ? ({
            listUserProviders: async () => [
              {
                providerId: "p_nan",
                providerType: "openai-compatible",
                status: "active",
                isDefault: true,
                config: { baseUrl: "https://api.nan.builders/v1", model: "qwen3.6" },
                defaultModelId: "openai-compatible-qwen3-6",
                models: [
                  { modelId: "openai-compatible-qwen3-6", modelString: "qwen3.6" },
                  { modelId: "openai-compatible-deepseek-v4-flash", modelString: "deepseek-v4-flash" },
                ],
              },
            ],
            getProviderSecrets: async () => ({ apiKey: opts.nanKey }),
          } as any)
        : null,
    identities: {
      human: async (id: string) => ({ kind: "human", id, name: id }),
      agent: async () => ({ kind: "agent", id: "agent_rex", name: "Rex" }),
    },
  })
  const call = (action: string, ctx: WsHandlerContext, data: Record<string, unknown> = {}) => {
    const handler = handlers.get(action)
    if (!handler) return Promise.reject({ code: "UNKNOWN_ACTION" })
    return handler(ctx, data)
  }
  const open = (ctx: WsHandlerContext, terminalId: string, data: Record<string, unknown> = {}) =>
    call("terminal.create", ctx, {
      terminalId,
      appId: "app_bash_a",
      subscribe: false,
      ...(String(ctx.sessionId).startsWith("mca:") ? { agentId: "agent_rex" } : {}),
      ...data,
    })
  const ids = async (ctx: WsHandlerContext) =>
    (await call("terminal.list", ctx)).sessions.filter((s: any) => !s.closed).map((s: any) => s.terminalId).sort()
  return { manager, call, open, ids, sent, subscriptions, asked, hosts, hostOf, handlers, startingNow }
}

const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (err) => (err as { code?: string }).code ?? String(err),
  )

const BASH_CONTAINER = {
  Config: {
    Image: "teros/mca-runtime-bash:latest",
    Env: ["MCA_CALLBACK_TOKEN=secret", "HOME=/app-data/home", "PATH=/usr/bin"],
    WorkingDir: "/app",
  },
  HostConfig: {},
  Mounts: [
    { Type: "bind", Source: "/srv/ws/.apps/bash", Destination: "/app-data", RW: true },
    { Type: "bind", Source: "/srv/ws/files", Destination: "/workspace", RW: true },
  ],
  NetworkSettings: { Networks: {} },
}

function realHosts() {
  const calls: string[][] = []
  const manager = new TermHostManager({
    stackId: "teros_test",
    docker: async (args: string[]) => {
      calls.push(args)
      if (args[0] === "inspect" && args[1] === "--format")
        return { code: 1, stdout: "", stderr: "" }
      if (args[0] === "inspect")
        return { code: 0, stdout: JSON.stringify([BASH_CONTAINER]), stderr: "" }
      return { code: 0, stdout: "", stderr: "" }
    },
    execStream: () => {
      throw new Error("no tmux in this test")
    },
  } as any)
  return { manager, calls }
}

describe("one machine per workspace", () => {
  it("[TOM-AC-1] a person's session and an agent's session run in the same machine", async () => {
    const { open, hosts, manager } = await setup()
    await open(ada(), "t_ada")
    await open(agent(), "t_agent")
    await open(quinn(), "t_quinn")
    expect([...hosts.keys()]).toEqual([WORKSPACE])
    expect(hosts.get(WORKSPACE)!.windows.map((w) => w.meta.terminalId)).toEqual([
      "t_ada",
      "t_agent",
      "t_quinn",
    ])
    for (const id of ["t_ada", "t_agent", "t_quinn"])
      expect(manager.describe(id)?.containerId).toBe(`teros-term-fake-${WORKSPACE}`)
  })

  it("[TOM-AC-1] the machine gets no person label and no home volume of its own", async () => {
    const { manager, calls } = realHosts()
    await manager.ensure(WORKSPACE, "app_bash_a", async () => "mca-teros-bash-a").catch(() => {})
    const run = calls.find((c) => c[0] === "run" && c.includes("-d")) ?? []
    expect(run.join(" ")).not.toContain("teros.term.person")
    expect(run.join(" ")).toContain(`teros.term.workspace=${WORKSPACE}`)
    expect(calls.some((c) => c[0] === "volume")).toBe(false)
    const volumes = run.filter((_, i) => run[i - 1] === "-v")
    expect(volumes).toEqual(["/srv/ws/.apps/bash:/app-data:rw", "/srv/ws/files:/workspace:rw"])
    expect(run).toContain(manager.containerName(WORKSPACE))
    expect(manager.containerName(WORKSPACE)).toMatch(/^teros-term-[0-9a-f]{6}-w[0-9a-f]{12}$/)
  })

  it("[TOM-AC-1] two starts of the same workspace's machine at once make one container", async () => {
    const { manager, calls } = realHosts()
    const clone = async () => "mca-teros-bash-a"
    await Promise.all([
      manager.ensure(WORKSPACE, "app_bash_a", clone).catch(() => {}),
      manager.ensure(WORKSPACE, "app_bash_b", clone).catch(() => {}),
    ])
    expect(calls.filter((c) => c[0] === "run" && c.includes("-d"))).toHaveLength(1)
  })

  it("[TOM-AC-2] with the machine running, a create through another Bash app of the workspace goes to it", async () => {
    const { open, asked, hosts } = await setup({
      bashApps: [
        ADAS_PERSONAL_BASH,
        { appId: "app_bash_b", scope: "shared", installedBy: "u_quinn", createdAt: "2026-11-02T00:00:00.000Z" },
      ],
    })
    await open(ada(), "t_one", { appId: "app_bash_a" })
    await open(quinn(), "t_two", { appId: "app_bash_b" })
    expect(asked).toEqual([{ workspaceId: WORKSPACE, appId: "app_bash_b" }])
    expect(hosts.get(WORKSPACE)!.windows.map((w) => w.meta.terminalId)).toEqual(["t_one", "t_two"])
  })

  it("[TOM-AC-2] with no machine, the first shared Bash app is cloned, else the first installed", async () => {
    const shared = await setup({
      bashApps: [
        ADAS_PERSONAL_BASH,
        { appId: "app_bash_b", scope: "shared", installedBy: "u_quinn", createdAt: "2026-11-03T00:00:00.000Z" },
        { appId: "app_bash_c", scope: "shared", installedBy: "u_quinn", createdAt: "2026-11-02T00:00:00.000Z" },
      ],
    })
    await shared.open(ada(), "t_x", { appId: "app_bash_a" })
    expect(shared.asked.map((a) => a.appId)).toEqual(["app_bash_c"])
    const personal = await setup({
      bashApps: [
        { appId: "app_bash_q", scope: "personal", installedBy: "u_quinn", createdAt: "2026-11-05T00:00:00.000Z" },
        ADAS_PERSONAL_BASH,
      ],
    })
    await personal.open(agent(), "t_y", { appId: "app_term_a" })
    expect(personal.asked.map((a) => a.appId)).toEqual(["app_bash_a"])
  })

  it("[TOM-AC-2] a member opens a terminal on another member's personal Bash app", async () => {
    const { open, manager } = await setup()
    expect(await code(open(quinn(), "t_quinn"))).toBe("ok")
    expect(manager.describe("t_quinn")).toMatchObject({ createdBy: "u_quinn", openedBy: "person" })
  })

  it("[TOM-AC-3] terminal.machine names the workspace's Bash app to every write member, whoever installed it", async () => {
    const { call } = await setup()
    for (const who of [ada(), quinn()])
      expect(await call("terminal.machine", who, { workspaceId: WORKSPACE })).toEqual({
        workspaceId: WORKSPACE,
        machine: { appId: "app_bash_a", mcaId: "mca.teros.bash", status: "active" },
      })
    expect(await code(call("terminal.machine", rita(), { workspaceId: WORKSPACE }))).toBe(
      "FORBIDDEN_WORKSPACE_ROLE",
    )
    expect(await code(call("terminal.machine", eve(), { workspaceId: WORKSPACE }))).toBe(
      "FORBIDDEN_WORKSPACE_ROLE",
    )
    expect(await code(call("terminal.machine", ada(), {}))).toBe("MISSING_WORKSPACE_ID")
  })

  it("[TOM-AC-3] terminal.machine is null in a workspace without a Bash app", async () => {
    const { call } = await setup({ bashApps: [] })
    expect(await call("terminal.machine", ada(), { workspaceId: WORKSPACE })).toEqual({
      workspaceId: WORKSPACE,
      machine: null,
    })
  })
})

describe("a session has no space", () => {
  it("[TOM-AC-4] a space sent with a create is ignored and no session carries one", async () => {
    const { open, manager, hosts } = await setup()
    expect(await code(open(ada(), "t_a", { space: "personal" }))).toBe("ok")
    expect(await code(open(ada(), "t_b", { space: "public" }))).toBe("ok")
    expect(await code(open(agent(), "t_c", { space: "personal" }))).toBe("ok")
    for (const id of ["t_a", "t_b", "t_c"]) {
      const session = manager.describe(id) as Record<string, unknown>
      expect(session).not.toHaveProperty("space")
      expect(session).not.toHaveProperty("watchable")
    }
    for (const w of hosts.get(WORKSPACE)!.windows) expect(w.meta).not.toHaveProperty("space")
  })

  it("[TOM-AC-4] there is no action to let the workspace watch a session", async () => {
    const { handlers } = await setup()
    expect(handlers.has("terminal.watchable")).toBe(false)
  })
})

describe("every write member reaches every session of the workspace", () => {
  it("[TOM-AC-5] a second write member lists, reads, types in, renames and ends a session a person opened", async () => {
    const { open, call, ids, manager } = await setup()
    await open(ada(), "t_ada")
    expect(await ids(quinn())).toEqual(["t_ada"])
    for (const [action, data] of [
      ["terminal.read", {}],
      ["terminal.screen", {}],
      ["terminal.status", {}],
      ["terminal.subscribe", {}],
      ["terminal.write", { data: "ls", sendEnter: true }],
      ["terminal.input", { data: "x" }],
      ["terminal.resize", { cols: 90, rows: 30 }],
      ["terminal.update", { title: "ours" }],
    ] as Array<[string, Record<string, unknown>]>)
      expect(await code(call(action, quinn(), { terminalId: "t_ada", ...data }))).toBe("ok")
    expect(manager.describe("t_ada")?.title).toBe("ours")
    expect(await code(call("terminal.destroy", quinn(), { terminalId: "t_ada" }))).toBe("ok")
    expect(manager.has("t_ada")).toBe(false)
  })

  it("[TOM-AC-5] every session's events go to the workspace's one topic", async () => {
    const { open, sent, call, subscriptions } = await setup()
    await open(ada(), "t_ada")
    await open(agent(), "t_agent")
    expect([...new Set(sent.map((s) => s.topic))]).toEqual(["terminals:work_a"])
    await call("terminal.watch", quinn(), { workspaceId: WORKSPACE })
    expect(subscriptions.filter((s) => s.session === "sess_u_quinn").map((s) => s.topic)).toEqual([
      "terminals:work_a",
    ])
  })

  it("[TOM-AC-5] a read member and an outsider get nothing", async () => {
    const { open, call, ids } = await setup()
    await open(ada(), "t_ada")
    expect(await ids(rita())).toEqual([])
    expect(await ids(eve())).toEqual([])
    expect(await code(call("terminal.read", rita(), { terminalId: "t_ada" }))).toBe(
      "FORBIDDEN_WORKSPACE_ROLE",
    )
    expect(await code(call("terminal.read", eve(), { terminalId: "t_ada" }))).toBe(
      "FORBIDDEN_TERMINAL",
    )
    expect(await code(open(rita(), "t_rita"))).toBe("FORBIDDEN_WORKSPACE_ROLE")
    expect(await code(open(eve(), "t_eve"))).toBe("FORBIDDEN_WORKSPACE")
  })

  it("[TOM-AC-5] a close asked for an id that does not exist yet never ends the session later opened under it", async () => {
    const { open, call, manager } = await setup()
    expect(await code(call("terminal.destroy", eve(), { terminalId: "t_future", undoMs: 30 }))).toBe(
      "ok",
    )
    await open(ada(), "t_future")
    await new Promise((r) => setTimeout(r, 80))
    expect(manager.has("t_future")).toBe(true)
    const closing = await call("terminal.destroy", quinn(), { terminalId: "t_future", undoMs: 40 })
    expect(closing.closingInMs).toBe(40)
    await new Promise((r) => setTimeout(r, 90))
    expect(manager.has("t_future")).toBe(false)
  })
})

describe("agents and turns, in every session", () => {
  it("[TOM-AC-6] Agent starts off in a session a person opened: agents reach nothing of it", async () => {
    const { open, call, ids, manager } = await setup()
    await open(ada(), "t_ada")
    expect(manager.describe("t_ada")?.agentControl).toBe(false)
    expect(await ids(agent())).toEqual([])
    for (const action of ["terminal.read", "terminal.screen", "terminal.status"])
      expect(await code(call(action, agent(), { terminalId: "t_ada" }))).toBe("FORBIDDEN_TERMINAL")
    expect(await code(call("terminal.write", agent(), { terminalId: "t_ada", data: "ls" }))).toBe(
      "FORBIDDEN_TERMINAL",
    )
  })

  it("[TOM-AC-6] any write member switches Agent, not only who opened the session", async () => {
    const { open, call, ids } = await setup()
    await open(ada(), "t_ada")
    expect(
      await code(call("terminal.agentControl", quinn(), { terminalId: "t_ada", enabled: true })),
    ).toBe("ok")
    expect(await ids(agent())).toEqual(["t_ada"])
    expect(await code(call("terminal.write", agent(), { terminalId: "t_ada", data: "ls" }))).toBe(
      "ok",
    )
    expect(
      await code(call("terminal.agentControl", ada(), { terminalId: "t_ada", enabled: false })),
    ).toBe("ok")
    expect(await ids(agent())).toEqual([])
  })

  it("[TOM-AC-6] while someone is typing only they switch Agent; after the idle time anyone does", async () => {
    const { open, call } = await setup({ idleTakeoverMs: 60 })
    await open(ada(), "t_ada")
    await call("terminal.input", ada(), { terminalId: "t_ada", data: "v" })
    const on = () =>
      code(call("terminal.agentControl", quinn(), { terminalId: "t_ada", enabled: true }))
    expect(await on()).toBe("NOT_YOUR_WHEEL")
    expect(await code(call("terminal.takeWheel", quinn(), { terminalId: "t_ada" }))).toBe("ok")
    expect(await on()).toBe("NOT_YOUR_WHEEL")
    await new Promise((r) => setTimeout(r, 90))
    expect(await on()).toBe("ok")
  })

  it("[TOM-AC-6] an agent never takes a session a person opened by itself, however idle people are", async () => {
    const { open, call } = await setup({ idleTakeoverMs: 0 })
    await open(ada(), "t_ada")
    await call("terminal.input", ada(), { terminalId: "t_ada", data: "v" })
    await new Promise((r) => setTimeout(r, 5))
    expect(await code(call("terminal.write", agent(), { terminalId: "t_ada", data: "ls" }))).toBe(
      "FORBIDDEN_TERMINAL",
    )
  })

  it("[TOM-AC-6] an agent's session is the agents' and every write member's", async () => {
    const { open, ids } = await setup()
    await open(agent(), "t_agent")
    expect(await ids(agent())).toEqual(["t_agent"])
    expect(await ids(quinn())).toEqual(["t_agent"])
  })

  it("[TOM-AC-6] a session with no recorded opener: members reach it, agents only with Agent on", async () => {
    const { manager, hostOf, call, ids } = await setup()
    await manager.createInHost(hostOf(WORKSPACE) as any, "t_old", 80, 24, WORKSPACE, {
      title: "Old",
      kind: "shell",
      createdBy: "",
    })
    expect(manager.describe("t_old")?.agentControl).toBe(false)
    expect(await ids(quinn())).toEqual(["t_old"])
    expect(await ids(agent())).toEqual([])
    await call("terminal.agentControl", quinn(), { terminalId: "t_old", enabled: true })
    expect(await ids(agent())).toEqual(["t_old"])
  })

  it("[TOM-AC-6] an agent asking for the session list is subscribed to nothing", async () => {
    const { open, call, subscriptions } = await setup()
    await open(ada(), "t_ada")
    const watched = await call("terminal.watch", agent(), { workspaceId: WORKSPACE })
    expect(watched.sessions).toEqual([])
    expect(subscriptions.filter((s) => s.session === "mca:app_term_a")).toEqual([])
  })

  it("[TOM-AC-6] a person's session is given no provider key, whatever it runs", async () => {
    const { open, hosts } = await setup({ providerKey: "sk-ant-owner" })
    await open(quinn(), "t_member_claude", { command: "mytool" })
    await open(agent(), "t_agent_claude", { command: "mytool" })
    const windows = hosts.get(WORKSPACE)!.windows
    const envOf = (id: string) => windows.find((w) => w.meta.terminalId === id)!.opts.env
    expect(envOf("t_member_claude")).toBeUndefined()
    expect(envOf("t_agent_claude")).toEqual({ ANTHROPIC_API_KEY: "sk-ant-owner" })
  })
})

describe("what was there before", () => {
  const win = (terminalId: string, createdBy: string, space?: string) => ({
    terminalId,
    workspaceId: WORKSPACE,
    appId: "app_bash_a",
    title: terminalId,
    kind: "shell",
    createdBy,
    createdAt: Date.now(),
    auth: "",
    ...(space ? { space } : {}),
    windowId: `@${terminalId}`,
    paneId: `%${terminalId}`,
    panePid: 1,
    cols: 80,
    rows: 24,
    activityAt: Date.now(),
    command: "bash",
    agentState: "",
    agentSession: "",
    lease: "",
  })

  it("[TOM-AC-10] a per-person machine found at boot is adopted: its sessions keep working for the workspace", async () => {
    const { manager, ids, call, hostOf } = await setup()
    const machine = hostOf(WORKSPACE) as any
    machine.listWindows = async () => [win("t_shared_before", "u_ada", "shared")]
    const legacy = makeHost("teros-term-fake-u_ada", "app_bash_a", "teros-term-fake-u_ada") as any
    legacy.listWindows = async () => [win("t_personal_before", "u_ada", "personal")]
    for (const host of [machine, legacy]) await (manager as any)._adoptHost(host)
    expect(await ids(quinn())).toEqual(["t_personal_before", "t_shared_before"])
    expect(await code(call("terminal.write", quinn(), { terminalId: "t_personal_before", data: "ls" }))).toBe("ok")
    expect(manager.describe("t_personal_before")).toMatchObject({
      createdBy: "u_ada",
      containerId: "teros-term-fake-u_ada",
    })
  })

  it("[TOM-AC-10] a session saved to sleep in a personal machine wakes in the workspace's machine", async () => {
    const { manager, hosts, asked } = await setup()
    const record = {
      terminalId: "t_slept",
      stackId: "teros_test",
      workspaceId: WORKSPACE,
      appId: "app_bash_a",
      title: "Shell 3",
      kind: "shell",
      createdBy: "u_ada",
      space: "personal",
      createdAt: new Date(),
      auth: "",
      cwd: "/app-data/home",
      cols: 80,
      rows: 24,
      history: "",
      command: "bash",
      foreground: "1",
      agentSession: "",
      lease: "",
      sleptAt: new Date(),
    }
    await (manager as any).waker(record, { userId: "u_quinn" })
    expect(asked).toEqual([{ workspaceId: WORKSPACE, appId: "app_bash_a" }])
    expect([...hosts.keys()]).toEqual([WORKSPACE])
    expect(hosts.get(WORKSPACE)!.windows.at(-1)!.meta).toMatchObject({
      terminalId: "t_slept",
      createdBy: "u_ada",
    })
  })

  it("[TOM-AC-10] no terminal code removes a home volume", async () => {
    const { readdirSync, readFileSync } = await import("node:fs")
    const dir = `${import.meta.dir}/../../src/services/terminal`
    const files = [
      ...readdirSync(dir).map((f) => `${dir}/${f}`),
      `${import.meta.dir}/../../src/services/pty-manager.ts`,
      `${import.meta.dir}/../../src/handlers/domains/terminal/index.ts`,
    ]
    for (const file of files) {
      const text = readFileSync(file, "utf8")
      expect(text).not.toMatch(/volume["',\s]+rm|volume["',\s]+remove|volume["',\s]+prune/)
      expect(text).not.toContain("teros-home-")
    }
  })
})

describe("the Bash tool runs in its own container again (TOM-REQ-30)", () => {
  const bash = (): WsHandlerContext =>
    ({ userId: "u_ada", sessionId: "mca:app_bash_a", ip: "mca:mca.teros.bash" }) as any

  it("[TOM-AC-30] there is no terminal.exec: the backend does not run the Bash tool's commands in the workspace's machine", async () => {
    const { call } = await setup({ nanKey: "sk-nan-secret" })
    expect(await code(call("terminal.exec", bash(), { command: "hostname", cwd: "/workspace" }))).toBe("UNKNOWN_ACTION")
  })

  it("[TOM-AC-32] a provider key never comes back to an agent in a terminal result, even when the screen shows it", async () => {
    const { call, open, hosts } = await setup({ nanKey: "sk-nan-secret-0123456789" })
    await open(agent(), "t_agent")
    const host = hosts.get(WORKSPACE)!
    const screen = await host.screen()
    host.screen = async () => ({ ...screen, lines: ["$ env | grep OPENAI", "OPENAI_API_KEY=sk-nan-secret-0123456789", "$ "] })
    const r = await call("terminal.screen", agent(), { terminalId: "t_agent" })
    expect(JSON.stringify(r)).not.toContain("sk-nan-secret-0123456789")
    expect(JSON.stringify(r)).toContain("OPENAI_API_KEY=")
  })
})

describe("a person's step in a session reaches the needs-you inbox", () => {
  const step = { kind: "outside", prompt: "! First copy your one-time code: F543-4BB3", links: ["https://github.com/login/device"], codes: ["F543-4BB3"] }

  it("[TOM-AC-19] the agent's hand-over is on the session for every member until the person acts", async () => {
    const { call, open, manager } = await setup()
    await open(agent(), "t_gh", { title: "gh auth login" })
    await call("terminal.update", agent(), { terminalId: "t_gh", handOver: step })
    const listed = (await call("terminal.list", quinn())).sessions.find((s: any) => s.terminalId === "t_gh")
    expect(listed.handOver).toMatchObject(step)
    expect(typeof listed.handOver.at).toBe("number")
    manager.noteInput("t_gh", { kind: "human", id: "u_quinn", name: "Quinn" })
    expect(manager.describe("t_gh")?.handOver ?? null).toBeNull()
  })

  it("[TOM-AC-19] the notice goes by itself when the screen no longer shows the step, with no agent call", async () => {
    const { call, open, manager, hosts } = await setup()
    await open(agent(), "t_gh", { title: "gh auth login" })
    const host = hosts.get(WORKSPACE)!
    let lines = ["! First copy your one-time code: F543-4BB3", "Opening github.com/login/device in your browser."]
    host.screen = async () => ({ cols: 80, rows: 24, lines, cursor: { x: 0, y: 0, visible: true }, title: "", command: "gh", alternateScreen: false })
    await call("terminal.update", agent(), { terminalId: "t_gh", handOver: step })
    await (manager as any)._checkHandOvers()
    expect(manager.describe("t_gh")?.handOver?.codes).toEqual(["F543-4BB3"])
    lines = ["root@x:/workspace# clear", "root@x:/workspace# "]
    ;(manager as any).sessions.get("t_gh").lastOutputAt = new Date()
    await (manager as any)._checkHandOvers()
    expect(manager.describe("t_gh")?.handOver ?? null).toBeNull()
  })

  it("[TOM-AC-19] the notice goes when the program that asked exits back to the shell", async () => {
    const { call, open, manager, hosts } = await setup()
    await open(agent(), "t_gh", { title: "gh auth login" })
    const host = hosts.get(WORKSPACE)!
    host.onAttr("cmd", "%t_gh", "gh")
    await call("terminal.update", agent(), { terminalId: "t_gh", handOver: step })
    expect(manager.describe("t_gh")?.handOver).toBeTruthy()
    host.onAttr("cmd", "%t_gh", "bash")
    expect(manager.describe("t_gh")?.handOver ?? null).toBeNull()
  })

  it("[TOM-AC-19] a session waiting on a person's step is not frozen, so the program keeps waiting", async () => {
    const { call, open, manager, hosts } = await setup()
    await open(agent(), "t_gh", { title: "gh auth login" })
    const host = hosts.get(WORKSPACE)!
    let paused = 0
    host.pause = async () => {
      paused++
    }
    await call("terminal.update", agent(), { terminalId: "t_gh", handOver: step })
    ;(manager as any)._lifecycleSweep(Date.now() + 24 * 3600_000)
    await new Promise((r) => setTimeout(r, 10))
    expect(paused).toBe(0)
    await call("terminal.update", agent(), { terminalId: "t_gh", handOver: null })
    ;(manager as any)._lifecycleSweep(Date.now() + 24 * 3600_000)
    await new Promise((r) => setTimeout(r, 10))
    expect(paused).toBe(1)
  })

  it("[TOM-AC-19] the agent clears it, a person cannot set one, and only https links are kept", async () => {
    const { call, open, manager } = await setup()
    await open(agent(), "t_gh", { title: "gh auth login" })
    await call("terminal.update", agent(), { terminalId: "t_gh", handOver: { ...step, links: ["javascript:alert(1)", "https://ok.example/x"] } })
    expect(manager.describe("t_gh")?.handOver?.links).toEqual(["https://ok.example/x"])
    await call("terminal.update", agent(), { terminalId: "t_gh", handOver: null })
    expect(manager.describe("t_gh")?.handOver ?? null).toBeNull()
    expect(await code(call("terminal.update", ada(), { terminalId: "t_gh", handOver: step }))).toBe("INVALID_HAND_OVER")
  })
})

describe("agents see a person's session that is closed to them", () => {
  it("[TOM-AC-15] terminal-list names a person's session with Agent off, marked closed, with nothing of its content", async () => {
    const { call, open } = await setup()
    await open(ada(), "t_ada", { title: "Shell 1" })
    const listed = (await call("terminal.list", agent())).sessions
    expect(listed).toEqual([
      { terminalId: "t_ada", title: "Shell 1", openedBy: "person", agentControl: false, closed: true },
    ])
    expect(await code(call("terminal.read", agent(), { terminalId: "t_ada" }))).toBe("FORBIDDEN_TERMINAL")
    const watched = await call("terminal.watch", agent(), { workspaceId: WORKSPACE })
    expect(watched.sessions).toEqual([])
  })
})

describe("an agent asks for a person's session that is closed to it", () => {
  it("[TOM-AC-15] terminal-request-control on an Agent-off session shows the person the request; Allow lets the agent in", async () => {
    const { call, open, manager } = await setup()
    await open(ada(), "t_shell1", { title: "Shell 1" })
    const asking = call("terminal.requestWheel", agent(), { terminalId: "t_shell1", reason: "gh auth login", timeoutMs: 2000 })
    await new Promise((r) => setTimeout(r, 50))
    expect(manager.describe("t_shell1")?.wheelRequest?.agent.id).toBe("agent_rex")
    await call("terminal.answerWheel", ada(), { terminalId: "t_shell1", approve: true })
    expect((await asking).outcome).toBe("approved")
    expect(manager.describe("t_shell1")?.agentControl).toBe(true)
    expect(await code(call("terminal.read", agent(), { terminalId: "t_shell1" }))).toBe("ok")
  })

  it("[TOM-AC-15] it still reads nothing of it before the person allows, and other workspaces stay out", async () => {
    const { call, open } = await setup()
    await open(ada(), "t_shell1", { title: "Shell 1" })
    expect(await code(call("terminal.screen", agent(), { terminalId: "t_shell1" }))).toBe("FORBIDDEN_TERMINAL")
    const outsider = ({ userId: "u_eve", sessionId: "mca:app_other", ip: "mca:x" }) as any
    expect(await code(call("terminal.requestWheel", outsider, { terminalId: "t_shell1", timeoutMs: 100 }))).toBe(
      "FORBIDDEN_TERMINAL",
    )
  })
})

describe("an agent's session runs on the workspace's Teros providers, whatever it runs", () => {
  const slept = (createdBy: string, command: string) => ({
    terminalId: "t_slept",
    stackId: "teros_test",
    workspaceId: WORKSPACE,
    appId: "app_bash_a",
    title: "pi run",
    kind: createdBy.startsWith("agent:") ? "agent" : "shell",
    createdBy,
    space: "personal",
    createdAt: new Date(),
    auth: "",
    cwd: "/workspace",
    cols: 80,
    rows: 24,
    history: "",
    command,
    foreground: command,
    agentSession: "",
    lease: "",
    sleptAt: new Date(),
    ...(createdBy.startsWith("agent:") ? { credentialAgentId: "agent_rex" } : {}),
  })

  it("[TOM-AC-32] a session an agent opens gets the OpenAI-compatible provider as standard environment variables, with its models", async () => {
    const { open, hosts } = await setup({ nanKey: "sk-nan-secret" })
    await open(agent(), "t_a", { cwd: "/workspace/repo" })
    const host = hosts.get(WORKSPACE)!
    expect(host.windows.find((w) => w.meta.terminalId === "t_a")!.opts.env).toEqual({
      OPENAI_BASE_URL: "https://api.nan.builders/v1",
      OPENAI_API_KEY: "sk-nan-secret",
      TEROS_MODELS: "qwen3.6 deepseek-v4-flash",
    })
    expect(host.writes.join("")).not.toContain("sk-nan-secret")
    expect(host.scripts.join("\n")).not.toContain("sk-nan-secret")
  })

  it("[TOM-AC-32] a person's session gets no provider key", async () => {
    const { open, hosts } = await setup({ nanKey: "sk-nan-secret" })
    await open(ada(), "t_mine")
    expect(hosts.get(WORKSPACE)!.windows.find((w) => w.meta.terminalId === "t_mine")!.opts.env).toBeUndefined()
  })

  it("[TOM-AC-32] the terminal starts no coding agent of its own: no CLI presets, and a task or model types nothing", async () => {
    const { open, hosts } = await setup({ nanKey: "sk-nan-secret" })
    for (const preset of ["pi", "codex", "opencode"])
      expect(await code(open(agent(), `t_${preset}`, { preset }))).toBe("INVALID_PRESET")
    await open(agent(), "t_task", { task: "fix the failing test", model: "deepseek-v4-flash" })
    const host = hosts.get(WORKSPACE)!
    expect(host.writes.join("")).not.toContain("fix the failing test")
    expect(host.scripts.join("\n")).not.toContain("fix the failing test")
    expect(host.windows.find((w) => w.meta.terminalId === "t_task")!.opts.env.TEROS_MODELS).toBe(
      "qwen3.6 deepseek-v4-flash",
    )
  })

  it("[TOM-AC-32] a session an agent opened wakes from sleep with the provider keys again, whatever ran in it", async () => {
    const { manager, hosts } = await setup({ nanKey: "sk-nan-secret" })
    await (manager as any).waker(slept("agent:app_term_a", "pi"), { userId: "u_quinn" })
    const woken = hosts.get(WORKSPACE)!.windows.at(-1)!
    expect(woken.opts.env).toEqual({
      OPENAI_BASE_URL: "https://api.nan.builders/v1",
      OPENAI_API_KEY: "sk-nan-secret",
      TEROS_MODELS: "qwen3.6 deepseek-v4-flash",
    })
    expect(woken.opts.command).toContain("not restarted: pi")
  })

  it("[TOM-AC-28] a terminal opened with no command is an empty shell, for a person and for an agent", async () => {
    const { open, hosts } = await setup({ providerKey: "sk-ant-owner" })
    await open(ada(), "t_person")
    await open(agent(), "t_agent")
    expect(hosts.get(WORKSPACE)!.writes).toEqual([])
    expect(hosts.get(WORKSPACE)!.scripts).toEqual([])
  })

  it("[TOM-AC-28] the machine has no sudo of its own: commands run as root and the texts say so", () => {
    const repo = join(import.meta.dir, "..", "..", "..", "..")
    expect(readFileSync(join(repo, "mcas/mca.teros.bash/docker/Dockerfile"), "utf8")).not.toMatch(/sudo/)
    expect(readdirSync(join(repo, "mcas/mca.teros.bash/docker")).filter((f) => /sudo/.test(f))).toEqual([])
  })

  it("[TOM-AC-27] the terminal starts no program of its own: the Claude preset is refused too", async () => {
    const { open } = await setup({ providerKey: "sk-ant-owner" })
    expect(await code(open(agent(), "t_c", { preset: "claude" }))).toBe("INVALID_PRESET")
  })

  it("[TOM-AC-27] a caller brings its program: its setup runs in the machine first, then its command and args are typed", async () => {
    const { open, hosts } = await setup({ nanKey: "sk-nan-secret" })
    await open(agent(), "t_r", {
      cwd: "/workspace",
      launch: {
        env: { TEROS_X: "1" },
        args: ["--flag"],
        command: "mytool",
        setup: "echo setup-ran",
        wake: 'mytool --resume "$TEROS_AGENT_SESSION"',
      },
    })
    const host = hosts.get(WORKSPACE)!
    expect(host.scripts).toContain("echo setup-ran")
    expect(host.writes.join("")).toContain("mytool --flag\r")
    const win = host.windows.find((w) => w.meta.terminalId === "t_r")!
    expect(win.opts.env).toMatchObject({ TEROS_X: "1", OPENAI_API_KEY: "sk-nan-secret" })
  })

  it("[TOM-AC-27] such a session wakes by running its setup again and typing its wake line in its start cwd, with the program's session id", async () => {
    const { manager, hosts } = await setup({ nanKey: "sk-nan-secret" })
    const relaunch = { setup: "echo setup-ran", wake: 'mytool --resume "$TEROS_AGENT_SESSION"', cwd: "/workspace" }
    await (manager as any).waker(
      { ...slept("agent:app_term_a", "mytool"), cwd: "/workspace/repo", agentSession: "abc-123", relaunch },
      { userId: "u_quinn" },
    )
    const host = hosts.get(WORKSPACE)!
    const woken = host.windows.at(-1)!
    expect(host.scripts).toContain("echo setup-ran")
    expect(woken.opts.cwd).toBe("/workspace")
    expect(woken.opts.env).toMatchObject({ TEROS_AGENT_SESSION: "abc-123", OPENAI_API_KEY: "sk-nan-secret" })
    expect(host.writes.join("")).toContain('mytool --resume "$TEROS_AGENT_SESSION"')
    expect(woken.opts.command).not.toContain("not restarted")
  })

  it("[TOM-AC-27] the terminal's backend code names no program; only the Claude Code runner does", () => {
    const names = /\b(claude|codex|opencode|aider|gemini|goose|crush|cursor-agent|qwen|droid|kimi)\b|"pi"/i
    const root = join(import.meta.dir, "..", "..", "src")
    const files = [
      "handlers/domains/terminal/index.ts",
      "services/pty-manager.ts",
      ...readdirSync(join(root, "services/terminal"))
        .filter((f) => f.endsWith(".ts") && !f.startsWith("claude-code-"))
        .map((f) => `services/terminal/${f}`),
    ]
    for (const file of files) {
      const code = readFileSync(join(root, file), "utf8")
        .split("\n")
        .filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l))
        .map((l) => l.replace(/\s\/\/\s.*$/, ""))
        .join("\n")
      expect(code.match(names), file).toBeNull()
    }
  })

  it("[TOM-AC-32] a person's session wakes with no key", async () => {
    const { manager, hosts } = await setup({ nanKey: "sk-nan-secret" })
    await (manager as any).waker(slept("u_ada", "bash"), { userId: "u_ada" })
    expect(hosts.get(WORKSPACE)!.windows.at(-1)!.opts.env).toBeUndefined()
  })

  it("[TOM-AC-22] the machine is a development machine: NODE_ENV is not production", async () => {
    const { manager, calls } = realHosts()
    await manager.ensure(WORKSPACE, "app_bash_a", async () => "mca-teros-bash-a").catch(() => {})
    const run = calls.find((c) => c[0] === "run" && c.includes("-d")) ?? []
    const envs = run.filter((_, i) => run[i - 1] === "-e")
    expect(envs).toContain("NODE_ENV=")
  })
})
