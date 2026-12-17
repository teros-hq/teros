/**
 * Hybrid tool exposure (FFC-REQ-1, FFC-REQ-2): system capabilities and the
 * frequently-used set are direct; every other installed app is behind the
 * proxy meta-tools. Ordering is stable, and a new proxied app does not
 * reshuffle the direct prefix.
 */

import { describe, expect, it, mock } from "bun:test"
import { PROXY_TOOL_EXECUTE, PROXY_TOOL_LIST_APPS, PROXY_TOOL_LIST_APP_TOOLS, PROXY_TOOL_LIST_CATALOG } from "../../src/services/agent-proxy-tools"
import type { McaManager } from "../../src/services/mca-manager"
import type { McaService } from "../../src/services/mca-service"
import { McaToolExecutor } from "../../src/services/mca-tool-executor"

const AGENT = "agent_ffc"
const CHANNEL = "ch_ffc"

interface AppFix {
  appId: string
  name: string
  mcaId: string
  description?: string
  toolExposure?: "direct"
  tools: Array<{ name: string; required?: string[] }>
}

const FILESYSTEM: AppFix = {
  appId: "app_fs",
  name: "filesystem",
  mcaId: "mca.teros.filesystem",
  description: "Workspace files",
  tools: [{ name: "read-file", required: ["filePath"] }, { name: "list-files" }],
}
const CORE: AppFix = {
  appId: "app_core",
  name: "core",
  mcaId: "mca.teros.core",
  tools: [{ name: "list-agent-apps" }, { name: "grant-app-access", required: ["agentId"] }],
}
const GITHUB: AppFix = {
  appId: "app_github",
  name: "github",
  mcaId: "mca.github",
  description: "GitHub repositories",
  toolExposure: "direct",
  tools: [{ name: "list-repos" }, { name: "list-pulls", required: ["repo"] }],
}
const SLACK: AppFix = {
  appId: "app_slack",
  name: "slack",
  mcaId: "mca.slack",
  description: "Slack",
  tools: [{ name: "post-message", required: ["text"] }],
}

function toolDefs(app: AppFix) {
  return app.tools.map((tool) => ({
    name: `${app.name}_${tool.name}`,
    description: `${tool.name} tool`,
    input_schema: {
      type: "object" as const,
      properties: Object.fromEntries((tool.required ?? []).map((p) => [p, { type: "string" }])),
      ...(tool.required ? { required: tool.required } : {}),
    },
  }))
}

async function buildExecutor(apps: AppFix[]) {
  const byId = Object.fromEntries(apps.map((app) => [app.appId, app]))
  const mcaManager = {
    registerApp: mock(async () => undefined),
    getToolsForApp: mock(async (appId: string) => ({
      tools: toolDefs(byId[appId]),
      status: "standby" as const,
    })),
    executeTool: mock(async () => ({ output: '{"ok":true}', isError: false })),
    getMcaIdForTool: mock(() => undefined),
  } as unknown as McaManager
  const mcaService = {
    getAgentApps: mock(async () => ({
      agentId: AGENT,
      apps: apps.map((app) => ({
        app: {
          appId: app.appId,
          name: app.name,
          mcaId: app.mcaId,
          ...(app.toolExposure ? { toolExposure: app.toolExposure } : {}),
          permissions: { tools: {}, defaultPermission: "allow" },
          mca: { mcaId: app.mcaId, ...(app.description ? { description: app.description } : {}) },
        },
        access: {},
      })),
    })),
    getApp: mock(async (appId: string) => byId[appId] ?? null),
    hasAccess: mock(async () => true),
    getChannelViewer: mock(async () => null),
  } as unknown as McaService
  const exec = new McaToolExecutor(mcaManager, mcaService, AGENT, CHANNEL, {
      userId: "user_1",
    workspaceId: "work_ffc",
  })
  await exec.initialize()
  exec.setUserContext("user_human", "work_ffc", "human")
  return exec
}

function directPrefix(exec: McaToolExecutor): string {
  const tools = exec.getTools()
  const cut = tools.findIndex((tool) => tool.name === PROXY_TOOL_LIST_CATALOG)
  return JSON.stringify(tools.slice(0, cut))
}

describe("hybrid tool exposure", () => {
  it("[FFC-AC-1] system capabilities and core are direct; another app stays behind the proxy, pin ignored", async () => {
    const exec = await buildExecutor([GITHUB, FILESYSTEM, CORE])
    const names = exec.getTools().map((tool) => tool.name)

    expect(names).toContain("filesystem_read-file")
    expect(names).toContain("filesystem_list-files")
    expect(names).toContain("core_list-agent-apps")
    expect(names).toContain("core_grant-app-access")
    expect(names.some((name) => name.startsWith("github_"))).toBe(false)

    const readFile = exec.getTools().find((tool) => tool.name === "filesystem_read-file")
    expect(readFile?.input_schema.required).toEqual(["filePath"])

    const description = exec.getTools().find((tool) => tool.name === PROXY_TOOL_EXECUTE)?.description ?? ""
    expect(description).toContain("- filesystem — Workspace files (2 tools) [tools listed directly]")
    expect(description).toContain("- core (2 tools) [tools listed directly]")
    expect(description).toContain("- github — GitHub repositories: list-pulls(repo*), list-repos")
    expect(names.slice(-3)).toEqual([
      PROXY_TOOL_LIST_APPS,
      PROXY_TOOL_LIST_APP_TOOLS,
      PROXY_TOOL_EXECUTE,
    ])
  })

  it("[FFC-AC-2] direct tools are sorted, getTools() is byte-stable, and a new proxied app does not reshuffle the prefix", async () => {
    const before = await buildExecutor([CORE, FILESYSTEM])
    const prefix = directPrefix(before)
    expect(JSON.parse(prefix).map((tool: { name: string }) => tool.name)).toEqual([
      "core_grant-app-access",
      "core_list-agent-apps",
      "filesystem_list-files",
      "filesystem_read-file",
      "request-user-input",
    ])
    expect(JSON.stringify(before.getTools())).toBe(JSON.stringify(before.getTools()))

    const after = await buildExecutor([SLACK, CORE, FILESYSTEM])
    expect(directPrefix(after)).toBe(prefix)
    const description = after.getTools().find((tool) => tool.name === PROXY_TOOL_EXECUTE)?.description ?? ""
    expect(description).toContain("- slack — Slack: post-message(text*)")
  })

  it("[PREQ-AC-11] decisions come only from Requests, listed directly, and the call says its message", async () => {
    const none = await buildExecutor([CORE])
    expect(none.getTools().filter((tool) => tool.name.includes("decision"))).toEqual([])

    const requests = {
      appId: "app_requests",
      name: "requests",
      mcaId: "mca.teros.requests",
      tools: [{ name: "decision-propose" }],
      permissions: { tools: {}, defaultPermission: "allow" },
    }
    const exec = await buildExecutor([CORE, requests as AppFix])
    expect(exec.getTools().map((tool) => tool.name)).toContain("requests_decision-propose")
    exec.trackToolCall("tc_1", "msg_1", "requests_decision-propose")
    await exec.executeTool("requests_decision-propose", {}, { toolCallId: "tc_1" })
    const manager = (exec as unknown as { mcaManager: { executeTool: ReturnType<typeof mock> } }).mcaManager
    expect(manager.executeTool.mock.calls[0][2]).toMatchObject({ messageId: "msg_1", appId: "app_requests" })
  })
})
