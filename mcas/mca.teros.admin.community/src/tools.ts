/**
 * Teros Admin tools. Each one is a thin call to an `admin-community.*` backend action;
 * the backend owns every check (community edition, admin role, Setup rows, secrets).
 *
 * Permission defaults (CADM-REQ-7): tools that only read are `readOnlyHint: true` and
 * install as "allow"; every tool that changes something installs as "ask".
 */
import type { ToolConfig, ToolContext } from "@teros/mca-sdk"
import { checkSetup, enableMemory, enableVoice, setupProgress } from "./assist"
import { callBackend, isWsConnected } from "./bridge"

type Tool = ToolConfig

const READ = { readOnlyHint: true, idempotentHint: true } as const
const CHANGE = { readOnlyHint: false } as const

function result(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
    structuredContent: data,
  }
}

function idOf(args: Record<string, unknown>): string {
  const id = args.id
  if (typeof id !== "string" || !id)
    throw new Error("id is required: the Setup row id, as list-setup-rows gives it.")
  return id
}

const ROW_ID: {
  type: "object"
  properties: { id: { type: string; description: string } }
  required: string[]
} = {
  type: "object",
  properties: {
    id: {
      type: "string",
      description: 'Setup row id, as list-setup-rows gives it (e.g. "email").',
    },
  },
  required: ["id"],
}

/** @spec CADM-REQ-1 */
export const healthCheck: Tool = {
  description: "Internal health check. Verifies the connection to the Teros backend.",
  parameters: { type: "object", properties: {} },
  annotations: READ,
  handler: async () => result({ status: isWsConnected() ? "healthy" : "degraded" }),
}

/** @spec CADM-REQ-4 */
export const status: Tool = {
  description:
    "Report the install's status: Teros version, the commit the backend serves, edition, time since the backend started, and Developer Mode (on or off, the last version that started and the last way back).",
  parameters: { type: "object", properties: {} },
  annotations: READ,
  handler: async (_args, context: ToolContext) =>
    result(await callBackend(context, "admin-community.status")),
}

/** @spec CADM-REQ-2 */
export const reload: Tool = {
  description:
    "Restart the Teros backend on the code it is configured to run (in Developer Mode, the source copy). Answers at once; the backend stops about 10 seconds later and this conversation resumes by itself when it is back. Your first action after resuming: call status and check the commit it serves.",
  parameters: { type: "object", properties: {} },
  annotations: CHANGE,
  handler: async (_args, context: ToolContext) =>
    result(await callBackend(context, "admin-community.reload")),
}

/** @spec CADM-REQ-3 */
export const syncCatalog: Tool = {
  description:
    "Read the apps from disk into the catalogue, as the backend does when it starts. Reports which apps were added, changed or removed, and which folders were rejected and why; a rejected folder is skipped and keeps its current catalogue entry.",
  parameters: { type: "object", properties: {} },
  annotations: CHANGE,
  handler: async (_args, context: ToolContext) =>
    result(await callBackend(context, "admin-community.sync-catalog", {}, 120_000)),
}

/** @spec CADM-REQ-5 CADM-REQ-6 */
export const listSetupRows: Tool = {
  description:
    "List every Setup row an admin sees (the Setup window and the sign-in rows of the Agent Apps Login tab; model providers are not here), with each row's state, its fields and the telemetry switch. A secret field only says whether it is set, never its value.",
  parameters: { type: "object", properties: {} },
  annotations: READ,
  handler: async (_args, context: ToolContext) =>
    result(await callBackend(context, "admin-community.rows")),
}

/** @spec CADM-REQ-5 CADM-REQ-6 */
export const readSetupRow: Tool = {
  description:
    "Read one Setup row: state, reason, fields (a secret field only says whether it is set) and local service.",
  parameters: ROW_ID,
  annotations: READ,
  handler: async (args, context: ToolContext) =>
    result(await callBackend(context, "admin-community.row", { id: idOf(args) })),
}

/** @spec CADM-REQ-5 CADM-REQ-6 */
export const saveSetupRow: Tool = {
  description:
    "Save non-secret fields of a Setup row, with the same checks and effect as saving it in Setup. Secret fields are refused: to set a secret, call show-setup-row-form so the person types it in the chat.",
  parameters: {
    type: "object",
    properties: {
      id: ROW_ID.properties.id,
      values: {
        type: "object",
        description: "Non-secret field keys of the row and their new values, as text.",
        additionalProperties: { type: "string" },
      },
    },
    required: ["id", "values"],
  },
  annotations: CHANGE,
  handler: async (args, context: ToolContext) => {
    const values = args.values && typeof args.values === "object" ? args.values : {}
    return result(
      await callBackend(context, "admin-community.save-row", { id: idOf(args), values }),
    )
  },
}

/** @spec CADM-REQ-5 */
export const testSetupRow: Tool = {
  description:
    "Run a Setup row's test on its saved values, as the Test button in Setup does (for email it sends a real message to you).",
  parameters: ROW_ID,
  annotations: { readOnlyHint: false, safeWriteHint: true },
  handler: async (args, context: ToolContext) => {
    const id = idOf(args)
    const outcome = await callBackend<Record<string, unknown>>(context, "admin-community.test-row", { id }, 60_000)
    return result(
      id === "email" && outcome && outcome.ok === true
        ? { ...outcome, next: "A test email went to the person's own address. Ask whether it arrived before saying email works." }
        : outcome,
    )
  },
}

/** @spec CADM-REQ-5 */
export const clearSetupRow: Tool = {
  description: "Clear what is saved for a Setup row, as Remove does in Setup.",
  parameters: ROW_ID,
  annotations: CHANGE,
  handler: async (args, context: ToolContext) =>
    result(await callBackend(context, "admin-community.clear-row", { id: idOf(args) })),
}

/** @spec CADM-REQ-5 */
export const localServiceStatus: Tool = {
  description:
    "Read the state of a Setup row's local service (for example the voice notes model installed on this machine).",
  parameters: ROW_ID,
  annotations: READ,
  handler: async (args, context: ToolContext) =>
    result(
      await callBackend(context, "admin-community.local-service", { id: idOf(args), op: "status" }),
    ),
}

/** @spec CADM-REQ-5 */
export const localService: Tool = {
  description:
    "Install, cancel or remove a Setup row's local service, as the row's buttons do in Setup.",
  parameters: {
    type: "object",
    properties: {
      id: ROW_ID.properties.id,
      op: { type: "string", enum: ["install", "cancel", "remove"], description: "What to do." },
      variant: {
        type: "string",
        description: "For install: the variant to install, as the row lists it.",
      },
    },
    required: ["id", "op"],
  },
  annotations: CHANGE,
  handler: async (args, context: ToolContext) =>
    result(
      await callBackend(context, "admin-community.local-service", {
        id: idOf(args),
        op: args.op,
        ...(typeof args.variant === "string" ? { variant: args.variant } : {}),
      }),
    ),
}

/** @spec CADM-REQ-5 */
export const setTelemetry: Tool = {
  description:
    "Turn the install's usage reports to Teros on or off, as the Telemetry row in Setup does.",
  parameters: {
    type: "object",
    properties: {
      enabled: { type: "boolean", description: "true to send the daily report, false to stop." },
    },
    required: ["enabled"],
  },
  annotations: CHANGE,
  handler: async (args, context: ToolContext) => {
    if (typeof args.enabled !== "boolean") throw new Error("enabled must be true or false")
    return result(
      await callBackend(context, "admin-community.set-telemetry", { enabled: args.enabled }),
    )
  },
}

/** @spec CADM-REQ-6 */
export const showSetupRowForm: Tool = {
  description:
    "Show a Setup row as a form in the chat so the person types its secrets there; you never see them. Use it whenever a row needs a secret (an API key, a client secret). Afterwards call read-setup-row: it tells you whether the secret is set and the row's state.",
  parameters: ROW_ID,
  annotations: READ,
  handler: async (args, context: ToolContext) => {
    const row = await callBackend<{
      id: string
      title: string
      state: string
      fields?: Array<{ key: string; secret: boolean; isSet: boolean }>
    }>(context, "admin-community.show-row-form", { id: idOf(args) })
    return result({
      shown: true,
      id: row.id,
      title: row.title,
      state: row.state,
      secrets: (row.fields ?? [])
        .filter((f) => f.secret)
        .map((f) => ({ key: f.key, isSet: f.isSet })),
      next: "The form is in the chat. Ask the person to fill it in and save, then call read-setup-row.",
    })
  },
}

/** Tool name → definition, in catalogue order. */
export const TOOLS: Array<[string, Tool]> = [
  ["-health-check", healthCheck],
  ["status", status],
  ["reload", reload],
  ["sync-catalog", syncCatalog],
  ["list-setup-rows", listSetupRows],
  ["read-setup-row", readSetupRow],
  ["save-setup-row", saveSetupRow],
  ["test-setup-row", testSetupRow],
  ["clear-setup-row", clearSetupRow],
  ["local-service-status", localServiceStatus],
  ["local-service", localService],
  ["set-telemetry", setTelemetry],
  ["show-setup-row-form", showSetupRowForm],
  ["check-setup", checkSetup],
  ["enable-memory", enableMemory],
  ["enable-voice", enableVoice],
  ["setup-progress", setupProgress],
]
