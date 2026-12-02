import { describe, expect, it } from "bun:test"
import {
  NOT_AVAILABLE_IN_EDITION,
  type Requirement,
  type SetupStatus,
  type WsHandler,
  type WsHandlerContext,
} from "@teros/shared"
import { ADMIN_COMMUNITY_ACTIONS, register } from "./index"
import { setupRows, toAdminRow } from "./rows"

const ctx = { userId: "u1", sessionId: "s1", ip: "127.0.0.1" } as WsHandlerContext
const SHA = "c".repeat(40)

const EMAIL: Requirement = {
  id: "email",
  kind: "feature",
  title: "Email",
  level: "recommended",
  who: "admin",
  state: "ready",
  source: "settings",
  editable: true,
  fields: [
    { key: "resendApiKey", label: "Resend API key", secret: true, required: true, isSet: true },
    {
      key: "fromEmail",
      label: "Sender address",
      secret: false,
      required: true,
      isSet: true,
      value: "t@x.io",
    },
  ],
} as Requirement

const ROWS: Requirement[] = [
  {
    id: "model.default",
    kind: "feature",
    title: "Default model",
    level: "required",
    who: "admin",
    state: "ready",
    source: "settings",
    fix: { kind: "open", where: "providers" },
  } as Requirement,
  EMAIL,
  {
    id: "signin.google",
    kind: "feature",
    title: "Google sign-in",
    level: "optional",
    who: "admin",
    state: "missing",
    source: "none",
    editable: true,
    fields: [
      { key: "CLIENT_SECRET", label: "Client secret", secret: true, required: true, isSet: false },
    ],
  } as Requirement,
  {
    id: "app.mca.example",
    kind: "app",
    title: "Example app",
    level: "optional",
    who: "admin",
    state: "missing",
    source: "none",
  } as Requirement,
]

function mount(
  opts: { cloud?: boolean; role?: string; rows?: Requirement[]; devmode?: boolean } = {},
) {
  const handlers = new Map<string, WsHandler<any, any>>()
  const calls: Array<[string, ...unknown[]]> = []
  const record = <T>(entry: [string, ...unknown[]], value: T): T => {
    calls.push(entry)
    return value
  }
  const status = (): SetupStatus =>
    ({
      edition: "self-hosted",
      isAdmin: true,
      requirements: opts.rows ?? ROWS,
      summary: {},
      capabilities: {},
    }) as unknown as SetupStatus
  const setupService = {
    status: async () => status(),
    save: async (id: string, values: Record<string, string>) =>
      void calls.push(["save", id, values]),
    test: async (id: string, values: Record<string, string>) => {
      calls.push(["test", id, values])
      return { ok: true, message: "sent" }
    },
    clear: async (id: string) => void calls.push(["clear", id]),
    edition: () => "self-hosted" as const,
    localServiceStatus: async (id: string) => record(["local-status", id], { state: "absent" }),
    localServiceInstall: async (id: string, v: string) =>
      record(["local-install", id, v], { state: "installing" }),
    localServiceCancel: async (id: string) => record(["local-cancel", id], { state: "absent" }),
    localServiceRemove: async (id: string) => {
      calls.push(["local-remove", id])
      return { freedBytes: 1 }
    },
  } as any
  register({ register: (a: string, h: WsHandler<any, any>) => handlers.set(a, h) } as any, {
    db: {} as any,
    setupService,
    userService: {
      getByUserId: async () => ({ role: opts.role ?? "admin", profile: { email: "a@x.io" } }),
    } as any,
    telemetry: () => ({
      status: async () => ({ enabled: true }) as any,
      setEnabled: async (enabled: boolean) => {
        calls.push(["telemetry", enabled])
        return { enabled } as any
      },
    }),
    isCloud: () => opts.cloud === true,
    syncCatalog: async () =>
      record(["sync"], { added: ["mca.a"], changed: [], removed: [], rejected: [] }),
    scheduleRestart: () => {
      calls.push(["restart"])
      return { delayMs: 10_000 }
    },
    devmode: () => ({ enabled: opts.devmode === true, lastGood: null, lastRollback: null }),
    recordReload: (channelId: string) => void calls.push(["record-reload", channelId]),
    commit: () => SHA,
    version: () => "1.5.0",
    startedAt: new Date("2026-11-30T10:00:00Z"),
    now: () => new Date("2026-11-30T10:01:30Z"),
  })
  const call = (action: string, data: unknown = {}, context: WsHandlerContext = ctx) =>
    handlers.get(action)!(context, data)
  return { handlers, calls, call }
}

describe("admin-community.*", () => {
  it("registers every action", () => {
    expect([...mount().handlers.keys()].sort()).toEqual([...ADMIN_COMMUNITY_ACTIONS].sort())
  })

  it("[CADM-AC-1] refuses every action on cloud and for a member who is not an admin, before doing anything", async () => {
    for (const opts of [{ cloud: true }, { role: "user" }]) {
      const { call, calls } = mount(opts)
      for (const action of ADMIN_COMMUNITY_ACTIONS) {
        const error = await call(action, {
          id: "email",
          values: {},
          enabled: true,
          op: "status",
        }).catch((e) => e)
        expect(error.code).toBe(opts.cloud ? NOT_AVAILABLE_IN_EDITION : "FORBIDDEN")
      }
      expect(calls).toEqual([])
    }
  })

  it("[CADM-AC-2] reload schedules the restart, answers at once and names the commit served now", async () => {
    const { call, calls } = mount()
    expect(await call("admin-community.reload")).toEqual({
      restartInSeconds: 10,
      commitBefore: SHA,
      developerMode: false,
    })
    expect(calls).toEqual([["restart"]])
  })

  it("[DEVM-AC-9] in Developer Mode a reload records the conversation that asked, before the restart", async () => {
    const { call, calls } = mount({ devmode: true })
    const fromAgent = { ...ctx, actor: { kind: "agent", channelId: "ch_1" } } as WsHandlerContext
    await call("admin-community.reload", {}, fromAgent)
    expect(calls).toEqual([["record-reload", "ch_1"], ["restart"]])
  })

  it("without Developer Mode a reload records no conversation", async () => {
    const { call, calls } = mount()
    const fromAgent = { ...ctx, actor: { kind: "agent", channelId: "ch_1" } } as WsHandlerContext
    await call("admin-community.reload", {}, fromAgent)
    expect(calls).toEqual([["restart"]])
  })

  it("[CADM-AC-3] catalogue sync returns the sync report", async () => {
    expect(await mount().call("admin-community.sync-catalog")).toEqual({
      added: ["mca.a"],
      changed: [],
      removed: [],
      rejected: [],
    })
  })

  it("[CADM-AC-4] status reports version, commit, edition, uptime and Developer Mode", async () => {
    expect(await mount().call("admin-community.status")).toEqual({
      version: "1.5.0",
      commit: SHA,
      edition: "self-hosted",
      startedAt: "2026-11-30T10:00:00.000Z",
      uptimeSeconds: 90,
      developerMode: { enabled: false, lastGood: null, lastRollback: null },
    })
  })

  it("[CADM-AC-5] lists the Setup window and Login tab rows, without model providers or app rows", async () => {
    const { rows } = await mount().call("admin-community.rows")
    expect(rows.map((r: { id: string }) => r.id)).toEqual(["email", "signin.google"])
    expect(setupRows({ requirements: ROWS } as SetupStatus).map((r) => r.id)).toEqual([
      "email",
      "signin.google",
    ])
  })

  it("[CADM-AC-5] a row added to Setup is listed and savable with no change to the app", async () => {
    const extra = {
      id: "brand.new",
      kind: "feature",
      title: "New",
      level: "optional",
      who: "admin",
      state: "missing",
      source: "none",
      editable: true,
      fields: [
        { key: "name", label: "Name", secret: false, required: true, isSet: false, value: "" },
      ],
    } as Requirement
    const { call, calls } = mount({ rows: [...ROWS, extra] })
    expect((await call("admin-community.rows")).rows.map((r: { id: string }) => r.id)).toContain(
      "brand.new",
    )
    await call("admin-community.save-row", { id: "brand.new", values: { name: "x" } })
    expect(calls).toEqual([["save", "brand.new", { name: "x" }]])
  })

  it("[CADM-AC-5] save, test, clear, local service and telemetry go through the Setup service", async () => {
    const { call, calls } = mount()
    await call("admin-community.save-row", { id: "email", values: { fromEmail: "n@x.io" } })
    expect(await call("admin-community.test-row", { id: "email" })).toEqual({
      ok: true,
      message: "sent",
    })
    await call("admin-community.clear-row", { id: "email" })
    await call("admin-community.local-service", { id: "email", op: "install", variant: "small" })
    await call("admin-community.set-telemetry", { enabled: false })
    expect(calls).toEqual([
      ["save", "email", { fromEmail: "n@x.io" }],
      ["test", "email", { fromEmail: "t@x.io" }],
      ["clear", "email"],
      ["local-install", "email", "small"],
      ["telemetry", false],
    ])
  })

  it("[CADM-AC-5] refuses model providers and app rows", async () => {
    const { call, calls } = mount()
    for (const id of ["model.default", "app.mca.example"]) {
      expect(
        (await call("admin-community.save-row", { id, values: {} }).catch((e) => e)).code,
      ).toBe("NOT_FOUND")
      expect((await call("admin-community.clear-row", { id }).catch((e) => e)).code).toBe(
        "NOT_FOUND",
      )
    }
    expect(calls).toEqual([])
  })

  it("[CADM-AC-6] reading a row says of a secret only whether it is set", async () => {
    const row = await mount().call("admin-community.row", { id: "email" })
    expect(row.fields).toEqual([
      { key: "resendApiKey", label: "Resend API key", secret: true, required: true, isSet: true },
      {
        key: "fromEmail",
        label: "Sender address",
        secret: false,
        required: true,
        isSet: true,
        value: "t@x.io",
      },
    ])
    expect(
      JSON.stringify(toAdminRow({ ...EMAIL, fields: [{ ...EMAIL.fields![0], value: "re_leak" }] })),
    ).not.toContain("re_leak")
  })

  it("[CADM-AC-6] refuses a secret value in a save and never reaches the Setup service", async () => {
    const { call, calls } = mount()
    const error = await call("admin-community.save-row", {
      id: "email",
      values: { resendApiKey: "re_x" },
    }).catch((e) => e)
    expect(error.code).toBe("INVALID_INPUT")
    expect(error.message).toContain("secret")
    expect(calls).toEqual([])
  })

  it("[CADM-AC-6] show-row-form returns the row for the chat form, with no secret value", async () => {
    const row = await mount().call("admin-community.show-row-form", { id: "email" })
    expect(row.id).toBe("email")
    expect(row.fields[0]).toEqual({
      key: "resendApiKey",
      label: "Resend API key",
      secret: true,
      required: true,
      isSet: true,
    })
  })
})
