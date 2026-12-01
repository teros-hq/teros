/**
 * Observability — the one place the app reports errors and messages.
 *
 * With no adapter registered a report is written to the console and goes nowhere
 * else. An adapter (the cloud registers one, see `cloud/ObservabilityExtras.ts`)
 * receives the same calls with the same context.
 *
 * @spec OBS-REQ-1
 */

export type ReportLevel = "fatal" | "error" | "warning" | "log" | "info" | "debug"

/** What every report carries: where it happened, who it is about, and anything else. */
export interface ReportContext {
  /** Where in the code the report comes from. */
  area?: string
  userId?: string
  workspaceId?: string
  channelId?: string
  agentId?: string
  mcaId?: string
  appId?: string
  /** Free indexed values. */
  tags?: Record<string, string>
  /** Free data, not indexed. */
  extra?: Record<string, unknown>
}

/** The signed-in user every later report is about; null when nobody is signed in. */
export type ReportUser = { id: string; email?: string; username?: string } | null

export interface ObservabilityAdapter {
  readonly name: string
  reportError(error: unknown, context: ReportContext): void
  reportMessage(message: string, level: ReportLevel, context: ReportContext): void
  setUser(user: ReportUser): void
}

const adapters: ObservabilityAdapter[] = []

/** Plugs an adapter in. From then on reports go to it instead of the console. */
export function registerAdapter(adapter: ObservabilityAdapter): void {
  adapters.push(adapter)
}

/** Names of the registered adapters, in registration order. */
export function registeredAdapters(): string[] {
  return adapters.map((a) => a.name)
}

/** Report an error. */
export function reportError(error: unknown, context: ReportContext = {}): void {
  if (adapters.length === 0) {
    console.error("[Observability] error:", error, context)
    return
  }
  for (const adapter of adapters) adapter.reportError(error, context)
}

/** Report something that is not an error, with its level. */
export function reportMessage(
  message: string,
  level: ReportLevel = "info",
  context: ReportContext = {},
): void {
  if (adapters.length === 0) {
    const write =
      level === "fatal" || level === "error"
        ? console.error
        : level === "warning"
          ? console.warn
          : console.log
    write(`[Observability] ${level}:`, message, context)
    return
  }
  for (const adapter of adapters) adapter.reportMessage(message, level, context)
}

/** Say who is signed in (null on sign-out). The console needs nothing; adapters keep it. */
export function setUser(user: ReportUser): void {
  for (const adapter of adapters) adapter.setUser(user)
}
