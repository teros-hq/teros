/**
 * Agent-facing tool-execution proxy — meta-tool definitions.
 *
 * Four synthetic tools injected by McaToolExecutor into every conversation,
 * so the LLM can discover and execute app tools on demand instead of having
 * every installed app's tools preloaded in its context window
 * (docs/specs/20260704_tool-execution-proxy.md).
 *
 * Naming invariant: meta-tool names contain NO underscore. Real app tools are
 * always namespaced `${appName}_${tool}`, so a collision is impossible by
 * construction (TurnDriver.assertNoDuplicateToolNames).
 *
 * These definitions are descriptions only — the handlers live in
 * McaToolExecutor, which intercepts these names before the permission gate.
 * The list tools are local reads (always allowed, like private tools);
 * `execute-tool` is permission-transparent: the gate runs for the TARGET tool.
 */

import { PROXY_TOOL_NAMES, SYSTEM_CAPABILITIES } from "@teros/shared"
import type { McpCatalogEntry } from "../types/database"
import type { ToolDefinition } from "./mca-manager.types"

// Canonical names live in @teros/shared (the chat UI special-cases them too).
export const PROXY_TOOL_LIST_APPS = PROXY_TOOL_NAMES.listInstalledApps
export const PROXY_TOOL_LIST_APP_TOOLS = PROXY_TOOL_NAMES.listAppTools
export const PROXY_TOOL_LIST_CATALOG = PROXY_TOOL_NAMES.listCatalogApps
export const PROXY_TOOL_EXECUTE = PROXY_TOOL_NAMES.execute

const PROXY_TOOL_NAME_SET: ReadonlySet<string> = new Set([
  PROXY_TOOL_LIST_APPS,
  PROXY_TOOL_LIST_APP_TOOLS,
  PROXY_TOOL_LIST_CATALOG,
  PROXY_TOOL_EXECUTE,
])

export function isProxyTool(toolName: string): boolean {
  return PROXY_TOOL_NAME_SET.has(toolName)
}

/**
 * Discovery is invisible in the chat UI (list calls render as nothing and
 * execute-tool tunnels to the target's renderer), so any narration between
 * these calls reads as the agent talking to itself. Baked into every
 * meta-tool description.
 */
const SILENT_CHAINING =
  " Chain these meta-tool calls silently: do not write any user-facing text between " +
  "discovery calls and the execution — speak only about the final outcome."

/** One tool of an app, as the installed-apps summary shows it. */
export interface SummaryTool {
  /** Short (un-namespaced) tool name, e.g. `read-file`. */
  name: string
  /** Required parameters, in the order the tool's input schema declares them. */
  required: string[]
}

/** One app of the agent, as the installed-apps summary shows it. */
export interface SummaryApp {
  /** The app name the agent passes as `app` to execute-tool. */
  name: string
  description?: string
  /**
   * True when the app's tools are already individually in the agent's tool
   * list (system capability or frequently used): the summary then marks the
   * app instead of repeating its tools.
   */
  listedDirectly: boolean
  /** The app's tools the agent can run: private and gated tools already removed. */
  tools: SummaryTool[]
}

/** Longest app description kept in a summary line before it is cut. */
const SUMMARY_DESCRIPTION_MAX = 120

/** `read-file(filePath*)`, or the bare name when the tool has no required parameter. */
function formatSummaryTool(tool: SummaryTool): string {
  return tool.required.length > 0
    ? `${tool.name}(${tool.required.map((param) => `${param}*`).join(", ")})`
    : tool.name
}

/**
 * The installed-apps summary baked into the execute-tool description: one line
 * per app of the agent that has at least one tool it can run, system capability
 * apps included. An app with no runnable tool (all private, or blocked by a
 * flag such as Workflows while flows.enabled is off) is left out: a line with
 * nothing callable only invites the model to invent a tool. Apps whose tools are
 * not in the agent's tool list carry their tool names with the required
 * parameters marked `*`, so the agent can name a tool and fill it without a
 * discovery round-trip; apps already listed directly carry a marker instead.
 *
 * Deterministic for the same input (apps and tools sorted by name, no live
 * status): the description is part of the cached prompt prefix and must not
 * change between turns while the agent's apps do not.
 *
 * @spec TCR-REQ-12
 * @spec TCR-REQ-2
 * @spec TCR-NFR-2
 */
export function buildInstalledAppsSummary(apps: readonly SummaryApp[]): string {
  return [...apps]
    .filter((app) => app.tools.length > 0)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((app) => {
      const description = app.description
        ? ` — ${
            app.description.length > SUMMARY_DESCRIPTION_MAX
              ? `${app.description.slice(0, SUMMARY_DESCRIPTION_MAX - 3)}...`
              : app.description
          }`
        : ""
      if (app.listedDirectly) {
        return `- ${app.name}${description} (${app.tools.length} tools) [tools listed directly]`
      }
      const tools = [...app.tools]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(formatSummaryTool)
      return `- ${app.name}${description}: ${tools.join(", ")}`
    })
    .join("\n")
}

/**
 * Error for an execute-tool call that names a tool the app does not have: it
 * keeps the app and the requested tool, and lists the tools the agent can run
 * in that app, so the next call can be the right one without a discovery
 * round-trip through list-app-tools.
 *
 * @param appName - The resolved app name.
 * @param toolRef - The tool name the agent asked for.
 * @param toolNames - The app's tools the agent can run (same set as the summary).
 * @spec TCR-REQ-4
 */
export function unknownToolError(
  appName: string,
  toolRef: string,
  toolNames: readonly string[],
): string {
  const tools =
    toolNames.length > 0
      ? `Its tools: ${[...toolNames].sort((a, b) => a.localeCompare(b)).join(", ")}.`
      : "It has no tools you can run."
  return `Error: App '${appName}' has no tool '${toolRef}'. ${tools}`
}

/** Minimal shape of a JSON Schema property, as tools.json declares them. */
interface SchemaProperty {
  type?: string | string[]
  enum?: unknown[]
  anyOf?: SchemaProperty[]
  oneOf?: SchemaProperty[]
}

/** `string`, `integer|null`, `object`, or `"a"|"b"` when the property is an enum. */
function describeSchemaProperty(prop: SchemaProperty | undefined): string {
  if (!prop) return "any"
  if (Array.isArray(prop.enum) && prop.enum.length > 0) {
    return prop.enum.map((value) => JSON.stringify(value)).join("|")
  }
  if (Array.isArray(prop.type)) return prop.type.join("|")
  if (typeof prop.type === "string") return prop.type
  const variants = prop.anyOf ?? prop.oneOf
  if (Array.isArray(variants) && variants.length > 0) {
    return [...new Set(variants.map(describeSchemaProperty))].join("|")
  }
  return "any"
}

/**
 * A tool's input schema in one line: every top-level property with its type,
 * `*` when required, and the allowed values when it is an enum, in the order
 * the schema declares them — e.g. `bash { command: string*, cwd: string }`.
 *
 * @spec TCR-REQ-6
 */
export function compactSchema(
  toolName: string,
  schema: { properties?: Record<string, unknown>; required?: unknown } | undefined,
): string {
  const required = new Set(Array.isArray(schema?.required) ? schema.required.map(String) : [])
  const props = Object.entries(schema?.properties ?? {}).map(
    ([name, prop]) =>
      `${name}: ${describeSchemaProperty(prop as SchemaProperty)}${required.has(name) ? "*" : ""}`,
  )
  return `${toolName} { ${props.join(", ")} }`
}

/**
 * Error for an execute-tool call missing required parameters: it keeps the
 * tool and the missing names and carries the tool's compact schema, so the
 * agent can fix the call in the next step instead of fetching the schema
 * through list-app-tools first.
 *
 * @spec TCR-REQ-6
 */
export function missingParametersError(
  toolRef: string,
  missing: readonly string[],
  schema: { properties?: Record<string, unknown>; required?: unknown } | undefined,
): string {
  const list = missing.map((param) => `'${param}'`).join(", ")
  const plural = missing.length > 1 ? "s" : ""
  return `Error: Tool '${toolRef}' is missing required parameter${plural}: ${list}. Schema: ${compactSchema(toolRef, schema)}`
}

/**
 * The system capability whose app an `app` reference names, or null.
 *
 * A system capability app is installed under the last segment of its mcaId
 * (`mca.teros.bash` → `bash`, as McaService.generateDefaultAppName does), so
 * the reference is compared, case-insensitively, with that name and with the
 * full mcaId. Only meaningful for a reference that matched none of the
 * agent's apps: an installed app always wins over this lookup.
 *
 * @spec TCR-REQ-5
 */
export function systemCapabilityForAppRef(appRef: string): string | null {
  const wanted = appRef.trim().toLowerCase()
  if (!wanted) return null
  for (const capability of Object.values(SYSTEM_CAPABILITIES)) {
    for (const mcaId of capability.mcaIds) {
      const installName = mcaId.split(".").pop()?.toLowerCase()
      if (wanted === installName || wanted === mcaId.toLowerCase()) return capability.id
    }
  }
  return null
}

/**
 * Error for an execute-tool call that names the app of a system capability the
 * agent does not have. Unlike a made-up app name, retrying or searching for
 * another app cannot help: turning the capability on is the user's decision,
 * so the agent is told not to retry and not to grant the app to itself.
 *
 * @spec TCR-REQ-5
 */
export function disabledCapabilityError(appRef: string, capabilityId: string): string {
  return (
    `Error: '${appRef.trim()}' is part of the '${capabilityId}' system capability, which is off for this agent. ` +
    "Turning it on is the user's decision: do not retry this call and do not grant the app to yourself; " +
    "tell the user what you needed it for, or continue without it."
  )
}

/**
 * Definitions handed to the LLM alongside the (direct-exposure) app tools.
 * Kept as a function to avoid shared mutable state between executors.
 *
 * `installedAppsSummary` (see `buildInstalledAppsSummary` — deliberately NO
 * volatile status, which would bust the prompt cache mid-conversation) is
 * baked into the execute-tool description so the agent knows its apps and
 * their tools without a discovery round-trip. Fresh status/exposure detail
 * stays behind list-installed-apps.
 *
 * @spec TCR-REQ-3
 * @spec ACTB-REQ-10
 * @spec PREQ-REQ-13
 */
export function buildProxyToolDefinitions(installedAppsSummary?: string): ToolDefinition[] {
  return [
    {
      name: PROXY_TOOL_LIST_CATALOG,
      description:
        "List the apps of the Teros catalog, with what each one does and whether you already have it. " +
        "Call this when the user asks for something none of your apps covers, before saying Teros cannot do it. " +
        "It installs nothing. If the app you need is in the list and you do not have it, ask the user for it with " +
        "`request-app`, never as text or as a decision." +
        SILENT_CHAINING,
      input_schema: {
        type: "object",
        properties: {},
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: PROXY_TOOL_LIST_APPS,
      description:
        "List the apps installed for you, with a short description, LIVE status (ready/standby/error/disabled), " +
        "tool count and exposure for each. Your installed apps are already summarized in the " +
        `${PROXY_TOOL_EXECUTE} description — call this only when you need current status or suspect the list changed.` +
        SILENT_CHAINING,
      input_schema: {
        type: "object",
        properties: {},
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: PROXY_TOOL_LIST_APP_TOOLS,
      description:
        "List the tools an installed app provides. By default returns a compact list: tool name, description, " +
        "permission flags, required parameters and property names. Pass `tools` with specific tool names to also " +
        "get their full input schemas — do that when you need type details or descriptions of individual parameters." +
        SILENT_CHAINING,
      input_schema: {
        type: "object",
        properties: {
          app: {
            type: "string",
            description: `App name or appId, as returned by ${PROXY_TOOL_LIST_APPS}.`,
          },
          tools: {
            type: "array",
            items: { type: "string" },
            description: "Optional: tool names to expand with their full input schemas.",
          },
        },
        required: ["app"],
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: PROXY_TOOL_EXECUTE,
      description:
        "Execute a tool of an installed app by name. Use this for apps whose tools are not in your tool list. " +
        "Your installed apps and their tools are listed below, each tool with its required parameters marked *; " +
        `call ${PROXY_TOOL_LIST_APP_TOOLS} with \`tools: [name]\` only when you need the rest of a tool's schema ` +
        "(optional parameters, types, allowed values). " +
        "Permissions apply exactly as if you called the tool directly: the user may be asked to confirm, " +
        "and forbidden tools stay forbidden." +
        SILENT_CHAINING +
        (installedAppsSummary ? `\n\nYour installed apps:\n${installedAppsSummary}` : ""),
      input_schema: {
        type: "object",
        properties: {
          app: {
            type: "string",
            description: `App name or appId, as returned by ${PROXY_TOOL_LIST_APPS}.`,
          },
          tool: {
            type: "string",
            description: `Tool name within the app, as listed in this tool's description or returned by ${PROXY_TOOL_LIST_APP_TOOLS}.`,
          },
          input: {
            type: "object",
            description:
              "The tool's input, matching its input schema. Omit for tools without parameters.",
          },
        },
        required: ["app", "tool"],
      },
      // Mutation by default: the target tool decides what actually happens,
      // and the permission gate runs for the target — this hint is only
      // descriptive so nothing ever auto-allows the proxy wholesale.
      annotations: { readOnlyHint: false },
    },
  ]
}

/**
 * The catalog as `list-catalog-apps` returns it: the apps a person without an admin role
 * sees in the Catalog window, by name.
 *
 * @param catalog - The active catalog entries.
 * @param ownMcaIds - The apps the agent already has.
 * @param needsSetup - Whether the server still lacks the app's configuration.
 * @spec ACTB-REQ-10
 */
export function buildCatalogList(
  catalog: readonly McpCatalogEntry[],
  ownMcaIds: ReadonlySet<string>,
  needsSetup: (entry: McpCatalogEntry) => boolean,
): Array<{ app: string; mcaId: string; description: string; youHaveIt: boolean }> {
  return catalog
    .filter(
      ({ availability }) =>
        availability.enabled && !availability.hidden && availability.role === "user",
    )
    .filter((entry) => !needsSetup(entry))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((entry) => ({
      app: entry.name,
      mcaId: entry.mcaId,
      description: entry.description,
      youHaveIt: ownMcaIds.has(entry.mcaId),
    }))
}

const APP_UNAVAILABLE_RE =
  /\[(AUTH_REQUIRED|APP_NOT_CONFIGURED|USER_NOT_AUTHENTICATED)\]|"error"\s*:\s*"APP_NOT_CONFIGURED"|No user credentials configured for this app|No system secrets available/

/**
 * Whether a failed tool result means the app cannot run here at all — the
 * person has not connected it, or the server lacks its configuration — as
 * opposed to a bad call. Matches the codes the SDK puts on a failed secrets
 * lookup (TCR-REQ-14), GitHub's own code, the setup gate's JSON and the
 * backend's plain texts from before the codes existed.
 *
 * @spec TCR-REQ-15
 */
export function isAppUnavailableError(output: unknown): boolean {
  return typeof output === "string" && APP_UNAVAILABLE_RE.test(output)
}

/**
 * Error for an execute-tool call that wraps one of the agent's own top-level
 * tools (list-app-tools, list-installed-apps, execute-tool) as if it were a
 * tool of an app, or names it as the app. The proxy does not run it: the error
 * names the direct call, so the next step is that call.
 *
 * @param metaTool - The top-level tool the agent wrapped.
 * @param appRef - The real app named in the call, if any.
 * @spec TCR-REQ-16
 */
export function metaToolInsideExecuteError(metaTool: string, appRef?: string): string {
  const app = appRef?.trim()
  let call: string
  if (metaTool === PROXY_TOOL_LIST_APP_TOOLS) {
    call = `${PROXY_TOOL_LIST_APP_TOOLS} {"app": "${app || "<app name>"}"}`
  } else if (metaTool === PROXY_TOOL_LIST_APPS) {
    call = `${PROXY_TOOL_LIST_APPS} {}`
  } else if (metaTool === PROXY_TOOL_LIST_CATALOG) {
    call = `${PROXY_TOOL_LIST_CATALOG} {}`
  } else if (metaTool === PROXY_TOOL_NAMES.runCode) {
    call = `${PROXY_TOOL_NAMES.runCode} {"purpose": "...", "code": "..."}`
  } else {
    call = `${PROXY_TOOL_EXECUTE} {"app": "<app name>", "tool": "<tool name>", "input": {...}}`
  }
  const where = app ? ` of '${app}'` : " of any app"
  return (
    `Error: '${metaTool}' is not a tool${where}: it is one of your own top-level tools, like ${PROXY_TOOL_EXECUTE}. ` +
    `Call it directly, not inside ${PROXY_TOOL_EXECUTE}: ${call}`
  )
}

/**
 * Whether a name is one of the proxy's own top-level tools, `run-code` included.
 *
 * @spec TCR-REQ-16
 */
export function isProxyMetaToolName(name: unknown): boolean {
  return (
    typeof name === "string" &&
    (isProxyTool(name.trim()) || name.trim() === PROXY_TOOL_NAMES.runCode)
  )
}
