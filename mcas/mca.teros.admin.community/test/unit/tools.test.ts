import { afterEach, describe, expect, it } from "bun:test"
import en from "../../i18n/en.json"
import es from "../../i18n/es.json"
import ko from "../../i18n/ko.json"
import { setBridge } from "../../src/bridge"
import { TOOLS } from "../../src/tools"
import toolsJson from "../../tools.json"

type Declared = {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  annotations: Record<string, unknown>
}
const declared = (toolsJson as { tools: Declared[] }).tools
const context = {
  execution: { userId: "u1", agentId: "a1", channelId: "c1", appId: "app1" },
} as never

function tool(name: string) {
  const found = TOOLS.find(([n]) => n === name)
  if (!found) throw new Error(`no tool ${name}`)
  return found[1]
}

afterEach(() => setBridge(undefined))

describe("tool catalogue", () => {
  it("tools.json declares exactly the tools the source defines", () => {
    expect(declared.map((t) => t.name)).toEqual(TOOLS.map(([n]) => n))
    for (const [name, t] of TOOLS) {
      const entry = declared.find((d) => d.name === name)
      expect(entry?.description).toBe(t.description)
      expect(entry?.inputSchema).toEqual(t.parameters as Record<string, unknown>)
      expect(entry?.annotations).toEqual((t.annotations ?? {}) as Record<string, unknown>)
    }
  })

  it("every language carries the same tools and parameters", () => {
    for (const lang of [en, es, ko] as Array<{
      tools: Record<string, { params?: Record<string, string> }>
    }>) {
      expect(Object.keys(lang.tools)).toEqual(TOOLS.map(([n]) => n))
      for (const [name, t] of TOOLS) {
        const props = Object.keys(
          (t.parameters as { properties?: Record<string, unknown> }).properties ?? {},
        )
        expect(Object.keys(lang.tools[name].params ?? {}).sort()).toEqual(props.sort())
      }
    }
  })
})

describe("tools call the admin-community actions as the turn", () => {
  const cases: Array<[string, Record<string, unknown>, string, Record<string, unknown>]> = [
    ["status", {}, "admin-community.status", {}],
    ["reload", {}, "admin-community.reload", {}],
    ["sync-catalog", {}, "admin-community.sync-catalog", {}],
    ["list-setup-rows", {}, "admin-community.rows", {}],
    ["read-setup-row", { id: "email" }, "admin-community.row", { id: "email" }],
    [
      "save-setup-row",
      { id: "email", values: { fromEmail: "a@b.c" } },
      "admin-community.save-row",
      { id: "email", values: { fromEmail: "a@b.c" } },
    ],
    ["test-setup-row", { id: "email" }, "admin-community.test-row", { id: "email" }],
    ["clear-setup-row", { id: "email" }, "admin-community.clear-row", { id: "email" }],
    [
      "local-service-status",
      { id: "voice.notes" },
      "admin-community.local-service",
      { id: "voice.notes", op: "status" },
    ],
    [
      "local-service",
      { id: "voice.notes", op: "install", variant: "base" },
      "admin-community.local-service",
      { id: "voice.notes", op: "install", variant: "base" },
    ],
    ["set-telemetry", { enabled: false }, "admin-community.set-telemetry", { enabled: false }],
  ]

  for (const [name, args, action, params] of cases) {
    it(`${name} → ${action}`, async () => {
      const seen: unknown[] = []
      setBridge(async (a, p, actor) => {
        seen.push([a, p, actor])
        return { ok: true }
      })
      await tool(name).handler(args, context)
      expect(seen).toEqual([[action, params, { userId: "u1", agentId: "a1", channelId: "c1" }]])
    })
  }

  it("[CADM-AC-6] show-setup-row-form tells the agent only which secrets are set", async () => {
    setBridge(async () => ({
      id: "email",
      title: "Email",
      state: "missing",
      editable: true,
      fields: [
        { key: "resendApiKey", secret: true, isSet: false },
        { key: "fromEmail", secret: false, isSet: true, value: "a@b.c" },
      ],
    }))
    const out = (await tool("show-setup-row-form").handler({ id: "email" }, context)) as {
      structuredContent: unknown
    }
    expect(out.structuredContent).toEqual({
      shown: true,
      id: "email",
      title: "Email",
      state: "missing",
      secrets: [{ key: "resendApiKey", isSet: false }],
      next: "The form is in the chat. Ask the person to fill it in and save, then call read-setup-row.",
    })
  })
})
