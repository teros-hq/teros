/**
 * TCR — tool-call reliability (docs/specs/20261130_tool-call-reliability.md):
 * the installed-apps summary in the execute-tool description (TCR-REQ-2, TCR-REQ-3, TCR-REQ-12,
 * TCR-NFR-1..2) and the routing errors of execute-tool (TCR-REQ-4..5).
 *
 * The executor-level cases use a real McaToolExecutor over mocked McaManager +
 * McaService (same pattern as tool-execution-proxy.test.ts): the mocked
 * getAgentApps IS the agent's app set, so an app it does not return stands for
 * a workspace app not granted to the agent or a capability turned off.
 */

import { describe, expect, it, mock } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { SYSTEM_CAPABILITIES } from "@teros/shared"
import {
  buildInstalledAppsSummary,
  isAppUnavailableError,
  PROXY_TOOL_EXECUTE,
  type SummaryApp,
} from "../../src/services/agent-proxy-tools"
import type { McaManager } from "../../src/services/mca-manager"
import type { McaService } from "../../src/services/mca-service"
import { McaToolExecutor } from "../../src/services/mca-tool-executor"

const AGENT = "agent_tcr"
const CHANNEL = "ch_tcr"
const REPO_ROOT = join(import.meta.dir, "..", "..", "..", "..")

interface TestTool {
  name: string
  required?: string[]
  /** Full input schema, when a test needs real types or enums. */
  schema?: { type: "object"; properties: Record<string, unknown>; required?: string[] }
}

interface TestApp {
  appId: string
  name: string
  mcaId: string
  description?: string
  toolExposure?: "direct"
  tools: TestTool[]
}

/** Namespaced tool definitions the McaManager mock returns for one app. */
function toolDefs(app: TestApp) {
  return app.tools.map((tool) => ({
    name: `${app.name}_${tool.name}`,
    description: `${tool.name} tool`,
    input_schema: tool.schema ?? {
      type: "object" as const,
      properties: Object.fromEntries(
        [...(tool.required ?? []), "extra"].map((p) => [p, { type: "string" }]),
      ),
      ...(tool.required ? { required: tool.required } : {}),
    },
  }))
}

/** The McaManager mock behind the last executor built, to inspect what reached the MCA. */
let lastMcaManager: McaManager

async function buildExecutor(apps: TestApp[], opts: { flows?: boolean } = {}) {
  const byId = Object.fromEntries(apps.map((app) => [app.appId, app]))
  const mcaManager = {
    registerApp: mock(async () => undefined),
    getToolsForApp: mock(async (appId: string) => ({
      tools: toolDefs(byId[appId]),
      status: "standby" as const,
    })),
    executeTool: mock(async () => ({ output: '{"ok":true}', isError: false })),
    getMcaIdForTool: mock(
      (toolName: string) => apps.find((a) => toolName.startsWith(`${a.name}_`))?.mcaId,
    ),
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
    getApp: mock(async (appId: string) =>
      byId[appId]
        ? { ...byId[appId], permissions: { tools: {}, defaultPermission: "allow" } }
        : null,
    ),
    hasAccess: mock(async () => true),
    getChannelViewer: mock(async () => null),
  } as unknown as McaService
  const exec = new McaToolExecutor(mcaManager, mcaService, AGENT, CHANNEL, {
      userId: "user_1",
    workspaceId: "work_tcr",
  })
  await exec.initialize()
  exec.setUserContext("user_human", "work_tcr", "human")
  exec.setFlowsEnabled(opts.flows ?? false)
  lastMcaManager = mcaManager
  return exec
}

function executeToolDescription(exec: McaToolExecutor): string {
  const def = exec.getTools().find((t) => t.name === PROXY_TOOL_EXECUTE)
  expect(def).toBeDefined()
  return def!.description
}

const FILESYSTEM: TestApp = {
  appId: "app_fs",
  name: "filesystem",
  mcaId: "mca.teros.filesystem",
  description: "Workspace files",
  tools: [
    { name: "read-file", required: ["filePath"] },
    { name: "create-file", required: ["filePath", "content"] },
    { name: "list-files" },
    { name: "-health-check" },
  ],
}
const MEMORY: TestApp = {
  appId: "app_memory",
  name: "memory",
  mcaId: "mca.teros.memory",
  tools: [{ name: "memory-save-knowledge", required: ["content", "category"] }],
}
const GITHUB: TestApp = {
  appId: "app_github",
  name: "github",
  mcaId: "mca.github",
  description: "GitHub repositories",
  tools: [{ name: "list-repos" }, { name: "list-pulls", required: ["repo"] }],
}
const WORKFLOWS: TestApp = {
  appId: "app_workflows",
  name: "workflows",
  mcaId: "mca.teros.workflows",
  tools: [{ name: "create-flow", required: ["name"] }],
}
const CORE: TestApp = {
  appId: "app_core",
  name: "core",
  mcaId: "mca.teros.core",
  toolExposure: "direct",
  tools: [
    { name: "list-agent-apps" },
    { name: "grant-app-access", required: ["agentId", "appId"] },
  ],
}

describe("TCR — installed-apps summary", () => {
  it("[TCR-AC-1] lists every app of the agent, system capabilities included, and nothing outside its app set", async () => {
    const exec = await buildExecutor([FILESYSTEM, MEMORY, GITHUB])
    const description = executeToolDescription(exec)

    expect(description).toContain("- filesystem — Workspace files (3 tools) [tools listed directly]")
    expect(description).toContain("- memory (1 tools) [tools listed directly]")
    expect(description).toContain("- github — GitHub repositories:")
    // Not granted to the agent / capability off: never in getAgentApps, never in the summary.
    expect(description).not.toContain("- bash")
    expect(description).not.toContain("- slack")
  })

  it("[TCR-AC-2] a proxied app lists its runnable tools by name with required parameters; direct apps keep the marker", async () => {
    const exec = await buildExecutor([FILESYSTEM, WORKFLOWS, CORE, GITHUB])
    const description = executeToolDescription(exec)

    expect(description).toContain(
      "- github — GitHub repositories: list-pulls(repo*), list-repos",
    )
    expect(description).not.toContain("health-check")
    // flows.enabled off: Workflows tools cannot run, so the app is not listed (TCR-REQ-12).
    expect(description).not.toContain("- workflows")
    expect(description).not.toContain("create-flow")
    // System capability and frequently-used core: marker, no tool names repeated.
    expect(description).toContain("- filesystem — Workspace files (3 tools) [tools listed directly]")
    expect(description).toContain("- core (2 tools) [tools listed directly]")
    expect(description).not.toContain("grant-app-access(")
    expect(description).not.toContain("read-file(")
  })

  it("[TCR-AC-2] tools are sorted by name and apps by name, whatever the input order", () => {
    const summary = buildInstalledAppsSummary([
      {
        name: "zeta",
        listedDirectly: false,
        tools: [
          { name: "b", required: [] },
          { name: "a", required: ["x"] },
        ],
      },
      { name: "alpha", listedDirectly: false, tools: [{ name: "only", required: [] }] },
    ])
    expect(summary).toBe("- alpha: only\n- zeta: a(x*), b")
  })

  it("[TCR-AC-3] the execute-tool description says required parameters are listed and does not demand a schema fetch first", async () => {
    const exec = await buildExecutor([FILESYSTEM])
    const description = executeToolDescription(exec)

    expect(description).not.toContain("Get the tool's input schema first")
    expect(description).toContain("each tool with its required parameters marked *")
    expect(description).toContain("only when you need the rest of a tool's schema")
  })

  it("[TCR-AC-11] the execute-tool description is byte-identical across getTools() calls on the same state", async () => {
    const exec = await buildExecutor([GITHUB, FILESYSTEM, MEMORY, CORE])
    expect(executeToolDescription(exec)).toBe(executeToolDescription(exec))
  })
})

/** Reference agent of TCR-NFR-1: every system capability on plus seven common apps. */
const REFERENCE_MCAS = [
  ...new Set(Object.values(SYSTEM_CAPABILITIES).flatMap((capability) => capability.mcaIds)),
  "mca.github",
  "mca.hubspot",
  "mca.notion",
  "mca.google.gmail",
  "mca.google.calendar",
  "mca.google.drive",
  "mca.perplexity",
]

/** One SummaryApp from a repository MCA's manifest.json and tools.json. */
function summaryAppFromRepo(mcaId: string): SummaryApp | null {
  const dir = join(REPO_ROOT, "mcas", mcaId)
  if (!existsSync(join(dir, "tools.json"))) return null
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"))
  const raw = JSON.parse(readFileSync(join(dir, "tools.json"), "utf8"))
  const tools: Array<{ name: string; inputSchema?: { required?: string[] } }> = Array.isArray(raw)
    ? raw
    : raw.tools
  return {
    name: mcaId.replace(/^mca\.(teros\.)?/, ""),
    description: manifest.description,
    listedDirectly: false,
    tools: tools
      .filter((tool) => !tool.name.startsWith("-"))
      .map((tool) => ({ name: tool.name, required: tool.inputSchema?.required ?? [] })),
  }
}

describe("TCR — summary size", () => {
  it("[TCR-AC-10] the summary for the TCR-NFR-1 reference agent stays within 16,000 characters", () => {
    const apps = REFERENCE_MCAS.map(summaryAppFromRepo).filter(
      (app): app is SummaryApp => app !== null,
    )
    // Guard: the reference set must really be loaded, or the bound proves nothing.
    expect(apps.length).toBeGreaterThanOrEqual(15)
    const summary = buildInstalledAppsSummary(apps)
    expect(summary.length).toBeLessThanOrEqual(16_000)
  })
})

const WEBFETCH: TestApp = {
  appId: "app_webfetch",
  name: "webfetch",
  mcaId: "mca.teros.webfetch",
  tools: [{ name: "webfetch", required: ["url", "format"] }, { name: "-health-check" }],
}

describe("TCR — execute-tool routing errors", () => {
  it("[TCR-AC-4] an unknown tool error names the app and the tool and lists the app's runnable tools", async () => {
    const exec = await buildExecutor([WEBFETCH, FILESYSTEM])

    const r = await exec.executeTool(PROXY_TOOL_EXECUTE, {
      app: "webfetch",
      tool: "fetch",
      input: {},
    })

    expect(r.isError).toBe(true)
    expect(r.output).toBe("Error: App 'webfetch' has no tool 'fetch'. Its tools: webfetch.")
    // Private tools are never offered, here either.
    expect(r.output).not.toContain("health-check")
  })

  it("[TCR-AC-5] the app of a system capability the agent lacks is reported as a capability that is off", async () => {
    const exec = await buildExecutor([FILESYSTEM, GITHUB])

    const r = await exec.executeTool(PROXY_TOOL_EXECUTE, {
      app: "bash",
      tool: "bash",
      input: { command: "ls" },
    })

    expect(r.isError).toBe(true)
    expect(r.output).toContain(
      "'bash' is part of the 'terminal' system capability, which is off for this agent",
    )
    expect(r.output).toContain("Turning it on is the user's decision")
    expect(r.output).toContain("do not retry this call and do not grant the app to yourself")
    expect(r.output).not.toContain("No installed app matches")
  })

  it("[TCR-AC-5] any other unmatched app name keeps the error with the agent's app names", async () => {
    const exec = await buildExecutor([FILESYSTEM, GITHUB])

    const r = await exec.executeTool(PROXY_TOOL_EXECUTE, {
      app: "http",
      tool: "request",
      input: {},
    })

    expect(r.isError).toBe(true)
    expect(r.output).toContain("No installed app matches 'http'. Installed apps:")
    expect(r.output).toContain("filesystem")
    expect(r.output).toContain("github")
    expect(r.output).not.toContain("system capability")
  })

  it("[TCR-AC-5] an installed app always wins over the capability lookup", async () => {
    const BASH: TestApp = {
      appId: "app_bash",
      name: "bash",
      mcaId: "mca.teros.bash",
      tools: [{ name: "bash", required: ["command"] }],
    }
    const exec = await buildExecutor([BASH])

    const r = await exec.executeTool(PROXY_TOOL_EXECUTE, { app: "bash", tool: "nope", input: {} })

    expect(r.output).toContain("App 'bash' has no tool 'nope'")
    expect(r.output).not.toContain("system capability")
  })
})

const MEMORY_TYPED: TestApp = {
  appId: "app_memory_typed",
  name: "memory",
  mcaId: "mca.teros.memory",
  tools: [
    {
      name: "memory-save-knowledge",
      schema: {
        type: "object",
        properties: {
          content: { type: "string" },
          category: { type: "string", enum: ["fact", "preference"] },
          importance: { type: ["integer", "null"] },
        },
        required: ["content", "category"],
      },
    },
  ],
}

describe("TCR — missing parameter error", () => {
  it("[TCR-AC-6] the error names the missing parameter and carries every property with its type, * on required ones and enum values", async () => {
    const exec = await buildExecutor([MEMORY_TYPED])

    const r = await exec.executeTool(PROXY_TOOL_EXECUTE, {
      app: "memory",
      tool: "memory-save-knowledge",
      input: { content: "Teros ships on Fridays" },
    })

    expect(r.isError).toBe(true)
    expect(r.output).toBe(
      "Error: Tool 'memory-save-knowledge' is missing required parameter: 'category'. " +
        'Schema: memory-save-knowledge { content: string*, category: "fact"|"preference"*, importance: integer|null }',
    )
    expect(r.output).not.toContain("list-app-tools")
  })
})

const TYPED: TestApp = {
  appId: "app_typed",
  name: "typed",
  mcaId: "mca.typed",
  toolExposure: "direct",
  tools: [
    {
      name: "list",
      schema: {
        type: "object",
        properties: {
          limit: { type: "integer" },
          ratio: { type: "number" },
          dryRun: { type: "boolean" },
          label: { type: ["string", "integer"] },
        },
      },
    },
  ],
}
const TYPED_PROXIED: TestApp = {
  ...TYPED,
  appId: "app_typed_proxied",
  name: "typedp",
  toolExposure: undefined,
}

/** Arguments the McaManager mock received on its last executeTool call. */
function lastArgs(): Record<string, unknown> {
  const calls = (lastMcaManager.executeTool as unknown as { mock: { calls: unknown[][] } }).mock
    .calls
  return calls[calls.length - 1][1] as Record<string, unknown>
}

describe("TCR — quoted primitives", () => {
  it("[TCR-AC-7] exact quoted integers, numbers and booleans become the declared type, on direct calls", async () => {
    const exec = await buildExecutor([TYPED])

    await exec.executeTool("typed_list", { limit: "3", ratio: "0.5", dryRun: "true", label: "7" })

    // label also accepts strings, so it keeps the string as sent.
    expect(lastArgs()).toEqual({ limit: 3, ratio: 0.5, dryRun: true, label: "7" })
  })

  it("[TCR-AC-7] the same conversion applies through execute-tool", async () => {
    const exec = await buildExecutor([TYPED_PROXIED])

    await exec.executeTool(PROXY_TOOL_EXECUTE, {
      app: "typedp",
      tool: "list",
      input: { limit: "3", ratio: "0.5", dryRun: "false" },
    })

    expect(lastArgs()).toEqual({ limit: 3, ratio: 0.5, dryRun: false })
  })

  it("[TCR-AC-7] values that are not exact literals reach the tool unchanged", async () => {
    const exec = await buildExecutor([TYPED])

    await exec.executeTool("typed_list", { limit: "3a", ratio: "1e999", dryRun: "yes" })

    expect(lastArgs()).toEqual({ limit: "3a", ratio: "1e999", dryRun: "yes" })
  })
})

describe("TCR — apps without runnable tools", () => {
  it("[TCR-AC-13] with flows.enabled off the Workflows app is not listed; with it on, it lists its tools", async () => {
    const off = await buildExecutor([FILESYSTEM, WORKFLOWS])
    expect(executeToolDescription(off)).not.toContain("- workflows")

    const on = await buildExecutor([FILESYSTEM, WORKFLOWS], { flows: true })
    // Workflows is a system capability, so its tool is in the tool list and the
    // summary carries the direct marker instead of repeating the name.
    expect(executeToolDescription(on)).toContain("- workflows (1 tools) [tools listed directly]")
    expect(on.getTools().some((tool) => tool.name === "workflows_create-flow")).toBe(true)
  })

  it("[TCR-AC-13] an app whose only tool is private is not listed", () => {
    const summary = buildInstalledAppsSummary([
      { name: "only-private", listedDirectly: false, tools: [] },
      { name: "webfetch", listedDirectly: false, tools: [{ name: "webfetch", required: ["url"] }] },
    ])
    expect(summary).toBe("- webfetch: webfetch(url*)")
  })
})

describe("TCR — health checks are internal", () => {
  function expectInternalHealthCheck(mcaId: string) {
    const raw = JSON.parse(readFileSync(join(REPO_ROOT, "mcas", mcaId, "tools.json"), "utf8"))
    const names: string[] = (Array.isArray(raw) ? raw : raw.tools).map(
      (tool: { name: string }) => tool.name,
    )
    expect(names).toContain("-health-check")
    expect(names).not.toContain("health-check")
    expect(names).not.toContain("memory-health-check")
  }

  it("[TCR-AC-14] filesystem, memory and telegram declare -health-check and no public health check", () => {
    for (const mcaId of ["mca.teros.filesystem", "mca.teros.memory", "mca.telegram"]) {
      expectInternalHealthCheck(mcaId)
    }
  })

  // mca.whatsapp is not part of every tree (publish.allowlist leaves it out of the public one).
  it.skipIf(!existsSync(join(REPO_ROOT, "mcas", "mca.whatsapp")))(
    "[TCR-AC-14] whatsapp declares -health-check and no public health check",
    () => {
      expectInternalHealthCheck("mca.whatsapp")
    },
  )
})

describe("TCR — an app that cannot run here is not called again in the turn", () => {
  const NOT_CONFIGURED =
    "[APP_NOT_CONFIGURED] No system secrets available\nWhat to do: This app is not configured on this Teros server."

  function failWith(output: string) {
    ;(lastMcaManager.executeTool as ReturnType<typeof mock>).mockImplementation(async () => ({
      output,
      isError: true,
    }))
  }
  const calls = () => (lastMcaManager.executeTool as ReturnType<typeof mock>).mock.calls.length

  it("[TCR-AC-16] after a not-configured error, later calls to that app in the turn return it without reaching the app; other apps and the next turn do", async () => {
    const exec = await buildExecutor([GITHUB, FILESYSTEM])
    failWith(NOT_CONFIGURED)

    const first = await exec.executeTool(PROXY_TOOL_EXECUTE, {
      app: "github",
      tool: "list-repos",
      input: {},
    })
    const second = await exec.executeTool(PROXY_TOOL_EXECUTE, {
      app: "github",
      tool: "list-pulls",
      input: { repo: "teros" },
    })
    expect(first.output).toBe(NOT_CONFIGURED)
    expect(second.output).toBe(NOT_CONFIGURED)
    expect(calls()).toBe(1)

    await exec.executeTool(PROXY_TOOL_EXECUTE, { app: "filesystem", tool: "list-files", input: {} })
    expect(calls()).toBe(2)

    exec.startTurn()
    await exec.executeTool(PROXY_TOOL_EXECUTE, { app: "github", tool: "list-repos", input: {} })
    expect(calls()).toBe(3)
  })

  it("[TCR-AC-16] the codes and the backend's plain texts count; any other failure does not stop the app", async () => {
    expect(
      isAppUnavailableError(
        "[AUTH_REQUIRED] No user credentials configured for this app\nWhat to do: …",
      ),
    ).toBe(true)
    expect(
      isAppUnavailableError(
        "[USER_NOT_AUTHENTICATED] GitHub is not connected for this user in Teros.",
      ),
    ).toBe(true)
    expect(isAppUnavailableError("Discord list messages failed: No system secrets available")).toBe(
      true,
    )
    expect(isAppUnavailableError('{"error":"APP_NOT_CONFIGURED","app":"drive","missing":[]}')).toBe(
      true,
    )
    expect(isAppUnavailableError("Error: File not found: /workspace/a.txt")).toBe(false)

    const exec = await buildExecutor([FILESYSTEM])
    failWith("Error: File not found: /workspace/a.txt")
    await exec.executeTool(PROXY_TOOL_EXECUTE, { app: "filesystem", tool: "list-files", input: {} })
    await exec.executeTool(PROXY_TOOL_EXECUTE, { app: "filesystem", tool: "list-files", input: {} })
    expect(calls()).toBe(2)
  })
})

describe("TCR — top-level tools wrapped in execute-tool", () => {
  it("[TCR-AC-18] list-app-tools as the tool of an app is not run; the error names the direct call", async () => {
    const exec = await buildExecutor([FILESYSTEM, GITHUB])

    const r = await exec.executeTool(PROXY_TOOL_EXECUTE, {
      app: "github",
      tool: "list-app-tools",
      input: { tools: ["list-repos"] },
    })

    expect(r.isError).toBe(true)
    expect(r.output).toBe(
      "Error: 'list-app-tools' is not a tool of 'github': it is one of your own top-level tools, like execute-tool. " +
        'Call it directly, not inside execute-tool: list-app-tools {"app": "github"}',
    )
    expect(lastMcaManager.executeTool).not.toHaveBeenCalled()
  })

  it("[TCR-AC-18] list-installed-apps as the tool of an app, and a top-level tool as the app, get the same kind of error", async () => {
    const exec = await buildExecutor([FILESYSTEM, GITHUB])

    const asTool = await exec.executeTool(PROXY_TOOL_EXECUTE, {
      app: "core",
      tool: "list-installed-apps",
      input: {},
    })
    expect(asTool.output).toContain("'list-installed-apps' is not a tool of 'core'")
    expect(asTool.output).toContain("list-installed-apps {}")

    const asApp = await exec.executeTool(PROXY_TOOL_EXECUTE, {
      app: "list-app-tools",
      input: { app: "github" },
    })
    expect(asApp.output).toContain("'list-app-tools' is not a tool of 'github'")
    expect(asApp.output).toContain('list-app-tools {"app": "github"}')
    expect(lastMcaManager.executeTool).not.toHaveBeenCalled()
  })
})
