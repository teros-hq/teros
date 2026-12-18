/**
 * `run-code` through a real McaToolExecutor over mocked managers
 * (docs/specs/mca/20261214_run-code.md).
 */

import { describe, expect, it, mock } from "bun:test"
import type { RunCodeReport } from "@teros/shared"
import type { McaManager } from "../../src/services/mca-manager"
import type { McaService } from "../../src/services/mca-service"
import { McaToolExecutor } from "../../src/services/mca-tool-executor"

type Answer = { output: string; isError: boolean; structuredContent?: unknown }
type Tool = [name: string, readOnly: boolean, permission?: string, required?: string[]]

const APPS: Record<string, { mcaId: string; tools: Tool[] }> = {
  hubspot: {
    mcaId: "mca.hubspot",
    tools: [
      ["list-contacts", true, "allow", ["page"]],
      ["create-contact", false, "allow"],
      ["list-deals", true, "ask"],
      ["list-owners", true, "forbid"],
    ],
  },
  "brevo-main": { mcaId: "mca.brevo", tools: [["list-campaigns", true, "allow"]] },
  messaging: { mcaId: "mca.teros.messaging", tools: [["send-file", true, "allow"]] },
}

async function build(answer: (tool: string, input: any, context: any) => Answer | Promise<Answer>) {
  const apps = Object.entries(APPS).map(([name, { mcaId, tools }]) => ({
    appId: `app_${name}`,
    mcaId,
    name,
    permissions: {
      tools: Object.fromEntries(tools.map(([t, , p]) => [t, p])),
      defaultPermission: "ask",
    },
  }))
  const executeTool = mock(answer)
  const mcaManager = {
    registerApp: async () => undefined,
    getToolsForApp: async (appId: string) => {
      const app = apps.find((a) => a.appId === appId)!
      return {
        status: "ready",
        tools: APPS[app.name].tools.map(([t, readOnlyHint, , required]) => ({
          name: `${app.name}_${t}`,
          description: t,
          input_schema: {
            type: "object",
            properties: { page: { type: "number" } },
            ...(required ? { required } : {}),
          },
          annotations: { readOnlyHint },
        })),
      }
    },
    executeTool,
    getMcaIdForTool: (tool: string) => APPS[tool.split("_")[0]]?.mcaId,
  } as unknown as McaManager
  const hasAccess = mock(async () => true)
  const mcaService = {
    getAgentApps: async () => ({
      agentId: "agent_1",
      apps: apps.map((app) => ({ app: { ...app, mca: { mcaId: app.mcaId } }, access: {} })),
    }),
    getApp: async (appId: string) => apps.find((a) => a.appId === appId) ?? null,
    hasAccess,
    getChannelViewer: async () => null,
  } as unknown as McaService
  const asked = mock(async () => true)
  const exec = new McaToolExecutor(mcaManager, mcaService, "agent_1", "ch_1", {
    userId: "user_1",
    workspaceId: "work_1",
    onAskPermission: asked as any,
  })
  await exec.initialize()
  exec.setUserContext("user_1", "work_1", "human")
  exec.setRunCodeEnabled(true)
  const run = (code: string, options?: any) =>
    exec.executeTool("run-code", { purpose: "p", code }, options)
  return { exec, run, executeTool, hasAccess, asked }
}

const json = (value: unknown): Answer => ({ output: JSON.stringify(value), isError: false })
const caught = (call: string) =>
  `try { await ${call}; return 'ran' } catch (e) { return (e as Error).message }`

describe("run-code", () => {
  it("[RUNC-AC-1] with the flag off it does not exist", async () => {
    const { exec, run } = await build(() => json({}))
    expect(exec.getTools().map((t) => t.name)).toContain("run-code")
    exec.setRunCodeEnabled(false)
    expect(exec.getTools().map((t) => t.name)).not.toContain("run-code")
    const result = await run("return 1")
    expect(result.isError).toBe(true)
    expect(result.output).not.toContain('"result"')
  })

  it("[RUNC-AC-2] reads 200 pages, filters them and joins them with another app", async () => {
    const { run, executeTool } = await build((tool, { page }) =>
      tool === "hubspot_list-contacts"
        ? json({
            contacts: [{ email: `a${page}@x.com`, company: page % 4 === 0 ? "ACME" : null }],
            next: page < 200 ? page + 1 : null,
          })
        : {
            output: "",
            isError: false,
            structuredContent: { opened: ["a4@x.com", "a8@x.com", "a9@x.com"] },
          },
    )
    const result = await run(`
      const contacts: { email: string; company: string | null }[] = [];
      let page: number | null = 1;
      while (page) {
        const answer: any = await tools.hubspot.listContacts({ page });
        contacts.push(...answer.contacts);
        page = answer.next;
      }
      const { opened } = await tools.brevoMain["list-campaigns"]();
      const silent = contacts.filter((c) => c.company && !opened.includes(c.email));
      return { read: contacts.length, silent: silent.length, first: silent[0].email };`)
    expect(JSON.parse(result.output)).toEqual({
      result: { read: 200, silent: 48, first: "a12@x.com" },
      calls: { "hubspot.list-contacts": 200, "brevo-main.list-campaigns": 1 },
    })
    expect(executeTool.mock.calls[0][2]).toMatchObject({
      skipTruncation: true,
      appId: "app_hubspot",
    })
  })

  it("[RUNC-AC-3] a cut answer is an error, not half the data", async () => {
    for (const cut of [
      "[1,2\n\n[TRUNCATED BY SDK] Output exceeded the limit",
      "[1\n\n[... OUTPUT TRUNCATED BY SYSTEM: 300000 chars]",
    ]) {
      const { run } = await build(() => ({ output: cut, isError: false }))
      expect((await run(caught("tools.hubspot.listContacts({ page: 1 })"))).output).toContain(
        "arrived cut",
      )
    }
  })

  it("[RUNC-AC-4] what it may not call reaches no app and asks nobody", async () => {
    const { run, executeTool, asked } = await build(() => json({}))
    const says: [string, string][] = [
      ["tools.hubspot.createContact({})", "does not only read"],
      ["tools.hubspot.listDeals({})", "needs the person's permission"],
      ["tools.hubspot.listOwners({})", "ermission denied"],
      ["tools.messaging.sendFile({})", "cannot be called from a program"],
      ["tools.hubspot.lstContacts({})", "list-contacts"],
      ["tools.hubspot.listContacts({})", "page"],
      [
        "tools.hubspot.listContacts({ page: 1, country: 'ES' })",
        "has no parameter 'country'. Schema: ",
      ],
      ["tools['run-code'].run({})", "No installed app matches"],
    ]
    for (const [call, why] of says) expect((await run(caught(call))).output).toContain(why)
    expect(executeTool).not.toHaveBeenCalled()
    expect(asked).not.toHaveBeenCalled()
  })

  it("[RUNC-AC-4] an app taken away halfway stops answering", async () => {
    const { run, hasAccess } = await build((_tool, { page }) => {
      if (page === 2) hasAccess.mockImplementation(async () => false)
      return json(page)
    })
    const result = await run(
      "for (let page = 1; ; page++) console.log(await tools.hubspot.listContacts({ page }))",
    )
    expect(result.isError).toBe(true)
    expect(result.output).toContain("has been revoked")
    expect(result.structuredContent).toMatchObject({ log: ["1", "2"] })
  })

  it("[RUNC-AC-7] stopping the turn leaves no later call", async () => {
    const controller = new AbortController()
    const { run, executeTool } = await build((_tool, { page }) => {
      if (page === 5) controller.abort()
      return json(page)
    })
    const result = await run(
      "for (let page = 1; ; page++) await tools.hubspot.listContacts({ page })",
      { signal: controller.signal },
    )
    const then = executeTool.mock.calls.length
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(result.isError).toBe(true)
    expect(executeTool.mock.calls.length).toBe(then)
  })

  it("[RUNC-AC-8] the model gets value, log and counts; a long result says it was cut", async () => {
    const { run } = await build(() => json(1))
    const fine = await run(
      "console.log('so far'); return await tools.hubspot.listContacts({ page: 1 })",
    )
    expect(JSON.parse(fine.output)).toEqual({
      result: 1,
      log: ["so far"],
      calls: { "hubspot.list-contacts": 1 },
    })
    const long = await run("return 'x'.repeat(60000)")
    expect(long.output).toContain("[CUT: ")
    expect(long.output.length).toBeLessThan(51_000)
    const wrong = await run("const a: any = 1;\nreturn a.b.c;")
    expect(wrong).toMatchObject({ isError: true })
    expect(wrong.output).toMatch(/^Error: TypeError: .*\(line 2\)/)
  })

  it("[RUNC-AC-9] tells its count while it runs, never the answers", async () => {
    const { exec, run } = await build(async () => {
      await new Promise((resolve) => setTimeout(resolve, 120))
      return json("private")
    })
    const told: RunCodeReport[] = []
    exec.setToolProgressCallback((id, report) => {
      expect(id).toBe("tc_1")
      told.push(report)
    })
    const result = await run(
      "for (let page = 1; page < 7; page++) await tools.hubspot.listContacts({ page })",
      { toolCallId: "tc_1" },
    )
    expect(told.length).toBeGreaterThanOrEqual(2)
    expect(told[0].calls.length).toBeLessThan(6)
    expect((result.structuredContent as RunCodeReport).calls).toHaveLength(6)
    expect(JSON.stringify([told, result])).not.toContain("private")
  })

  it("[RUNC-AC-10] each call leaves its record, linked to the run", async () => {
    const { exec, run } = await build(() => json(1))
    const records: any[] = []
    exec.setToolExecutionService({
      start: (input: any) => {
        records.push(input)
        return { toolExecutionId: `tex_${records.length}`, monoStart: 0, wallStart: new Date() }
      },
      end: () => undefined,
    } as any)
    await run("await Promise.all([1, 2, 3].map((page) => tools.hubspot.listContacts({ page })))", {
      sessionUsageId: "ses_1",
      stepIndex: 2,
    })
    expect(records.map((r) => [r.toolName, r.parentToolExecutionId])).toEqual([
      ["run-code", undefined],
      ["hubspot_list-contacts", "tex_1"],
      ["hubspot_list-contacts", "tex_1"],
      ["hubspot_list-contacts", "tex_1"],
    ])
  })

  it("the Teros Guard judges the program once, and its no is final", async () => {
    for (const [permission, reaches] of [
      ["allow", 3],
      ["ask", 0],
    ] as const) {
      const { exec, run, executeTool } = await build(() => json(1))
      const judged: any[] = []
      ;(exec as any).applyTerosGuard = async (tool: string, input: any) => {
        judged.push([tool, input.purpose])
        return { permission, reason: "odd" }
      }
      const result = await run(
        "for (let page = 1; page < 4; page++) await tools.hubspot.listContacts({ page })",
      )
      expect(judged).toEqual([["run-code", "p"]])
      expect(executeTool).toHaveBeenCalledTimes(reaches)
      expect(result.isError).toBe(permission === "ask")
    }
  })
})
