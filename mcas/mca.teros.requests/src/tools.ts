/** The tools of Requests (docs/specs/core/requests.md). Each one is an action of the backend. */
import { HealthCheckBuilder, type ToolConfig, type ToolContext } from "@teros/mca-sdk"
import { DECISION_TOOLS, VERSION } from "./decisions"

export { VERSION }

async function invoke(
  context: ToolContext,
  action: string,
  body: Record<string, unknown> = {},
): Promise<unknown> {
  if (!context.backend) throw new Error("Requests needs the backend callback")
  try {
    return await context.backend.invokeAction(`requests/${action}`, body)
  } catch (error) {
    const answer = (error as { response?: { error?: unknown } } | null)?.response
    if (typeof answer?.error === "string") throw new Error(answer.error)
    throw error
  }
}

const healthCheck: ToolConfig = {
  description: "Internal health check. Verifies that the backend answers.",
  parameters: { type: "object", properties: {} },
  annotations: { version: VERSION, stability: "stable", readOnlyHint: true },
  handler: async (_args, context) => {
    const health = new HealthCheckBuilder()
      .setVersion(VERSION)
      .setUptime(Math.floor(process.uptime()))
    try {
      await invoke(context, "ping")
    } catch (e) {
      health.addIssue("DEPENDENCY_UNAVAILABLE", e instanceof Error ? e.message : String(e))
    }
    return health.build()
  },
}

/** @spec PREQ-REQ-2 */
const requestApp: ToolConfig = {
  description:
    "Ask the user for an app you need and cannot use: it is not installed, not connected, or you have no access to it. " +
    "The user gets a card with one button that installs it, connects it or gives you access; you are told when you can use it. " +
    "This is the only way to ask for an app: never ask for it in a message, in a task or as a decision. " +
    "If you can already use the app, or Teros does not have it, you are told at once and nobody is asked.",
  // safeWriteHint: asking the person is never itself something to ask permission for.
  annotations: { version: VERSION, stability: "stable", readOnlyHint: false, safeWriteHint: true },
  parameters: {
    type: "object",
    properties: {
      app: {
        type: "string",
        description: "The app: its name (Gmail) or its catalog id, as list-catalog-apps gives it.",
      },
      reason: {
        type: "string",
        maxLength: 240,
        description:
          "What you want to do with it, in one or two plain sentences of at most 240 characters, in the user's language, " +
          "for somebody who knows nothing about the matter. The user reads it on the card.",
      },
    },
    required: ["app", "reason"],
  },
  handler: (args, context) => invoke(context, "request-app", args),
}

export const TOOLS: { name: string; tool: ToolConfig }[] = [
  { name: "-health-check", tool: healthCheck },
  { name: "request-app", tool: requestApp },
  ...DECISION_TOOLS.map(({ name, ...tool }) => ({
    name,
    tool: { ...tool, handler: (args, context) => invoke(context, name, args) } as ToolConfig,
  })),
]
