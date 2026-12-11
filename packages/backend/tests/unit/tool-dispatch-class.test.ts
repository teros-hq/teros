/**
 * classifyDispatch (FFC-REQ-4): read-only calls may overlap; a permission ask,
 * a user form, or a guard force_ask must run alone.
 */

import { describe, expect, it, mock } from "bun:test"
import { FORM_TOOL_NAME } from "../../src/services/agent-form-tool"
import type { McaManager } from "../../src/services/mca-manager"
import type { McaService } from "../../src/services/mca-service"
import { McaToolExecutor } from "../../src/services/mca-tool-executor"
import type { TerosGuardService } from "../../src/services/teros-guard-service"

const AGENT = "agent_ffc"
const CHANNEL = "ch_ffc"

async function buildExecutor(permission: "allow" | "ask" = "allow") {
  const app = {
    appId: "app_fs",
    mcaId: "mca.teros.filesystem",
    name: "filesystem",
    permissions: {
      tools: { "read-file": permission },
      defaultPermission: "ask" as const,
    },
  }
  const mcaManager = {
    registerApp: mock(async () => undefined),
    getToolsForApp: mock(async () => ({
      tools: [
        {
          name: "filesystem_read-file",
          description: "Read",
          input_schema: { type: "object" as const, properties: { filePath: { type: "string" } }, required: ["filePath"] },
          annotations: { readOnlyHint: true },
        },
      ],
      status: "standby" as const,
    })),
    executeTool: mock(async () => ({ output: "ok", isError: false })),
    getMcaIdForTool: mock(() => "mca.teros.filesystem"),
  } as unknown as McaManager
  const mcaService = {
    getAgentApps: mock(async () => ({
      agentId: AGENT,
      apps: [{ app: { ...app, mca: { mcaId: app.mcaId, description: "files" } }, access: {} }],
    })),
    getApp: mock(async () => app),
    hasAccess: mock(async () => true),
    getChannelViewer: mock(async () => null),
  } as unknown as McaService
  const exec = new McaToolExecutor(mcaManager, mcaService, AGENT, CHANNEL, { userId: "user_1", workspaceId: "work_ffc" })
  await exec.initialize()
  exec.setUserContext("user_human", "work_ffc", "human")
  return exec
}

describe("classifyDispatch", () => {
  it("[FFC-AC-3] a read-only allowed call is concurrent; an ask and a form are serial", async () => {
    const allowed = await buildExecutor("allow")
    expect(await allowed.classifyDispatch("filesystem_read-file", { filePath: "a" }, "c1")).toBe(
      "concurrent",
    )
    expect(await allowed.classifyDispatch(FORM_TOOL_NAME, {}, "c2")).toBe("serial")

    const asking = await buildExecutor("ask")
    expect(await asking.classifyDispatch("filesystem_read-file", { filePath: "a" }, "c3")).toBe(
      "serial",
    )
  })

  it("[FFC-AC-3] a guard force_ask is serial and is not judged again when the call runs", async () => {
    const exec = await buildExecutor("allow")
    let evaluations = 0
    exec.setTerosGuard({
      service: {
        evaluate: async () => {
          evaluations += 1
          return {
            verdict: "force_ask" as const,
            reason: "check with the user",
            latencyMs: 1,
            failOpen: false,
            cached: false,
          }
        },
        clearTurnCache: () => undefined,
        isZdrCompatible: async () => true,
      } as unknown as TerosGuardService,
      flag: { get: () => true },
      sessionStore: { getMessagesForLLM: async () => ({ messages: [] }) },
      db: {
        collection: () => ({
          findOne: async () => ({
            settings: { terosGuard: { enabled: true, apps: ["mca.teros.filesystem"] } },
          }),
          insertOne: async () => undefined,
        }),
      },
    })
    exec.startTerosGuardTurn("interactive")

    expect(await exec.classifyDispatch("filesystem_read-file", { filePath: "a" }, "call_guard")).toBe(
      "serial",
    )
    expect(evaluations).toBe(1)

    await exec.executeTool("filesystem_read-file", { filePath: "a" }, { toolCallId: "call_guard" })
    expect(evaluations).toBe(1)
  })
})
