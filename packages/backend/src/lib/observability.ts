/**
 * Observability — the one place the backend reports errors and messages.
 *
 * With no adapter registered a report is written to Teros's own log and goes nowhere
 * else. An adapter (the cloud registers one, see `observability-cloud.ts`) receives the
 * same calls with the same context.
 *
 * @spec OBS-REQ-1
 */

import { createLogger } from "./logger"

const log = createLogger("Observability")

export type ReportLevel = "fatal" | "error" | "warning" | "log" | "info" | "debug"

/**
 * Who a report is about. Adapters index these fields; applied to one report, or to
 * everything reported inside `runWithRequestContext`.
 */
export interface ReportIdentity {
  userId?: string
  workspaceId?: string
  channelId?: string
  agentId?: string
  mcaId?: string
  appId?: string
}

/** What every report carries: where it happened, who it is about, and anything else. */
export interface ReportContext extends ReportIdentity {
  /** Where in the code the report comes from. */
  area?: string
  /** Free data, not indexed. */
  extra?: Record<string, unknown>
}

export interface ObservabilityAdapter {
  /** Shown in the start line (OBS-REQ-5). */
  readonly name: string
  reportError(error: unknown, context: ReportContext): void
  reportMessage(message: string, level: ReportLevel, context: ReportContext): void
  /** Runs `fn` so that everything reported inside it carries `identity`. */
  runWithRequestContext<T>(identity: ReportIdentity, fn: () => T): T
  /** Sends what is pending; false when it did not finish within `timeoutMs`. */
  flush(timeoutMs: number): Promise<boolean>
}

const adapters: ObservabilityAdapter[] = []

/** Plugs an adapter in. From then on reports go to it instead of the log. */
export function registerAdapter(adapter: ObservabilityAdapter): void {
  adapters.push(adapter)
}

/** Names of the registered adapters, in registration order. */
export function registeredAdapters(): string[] {
  return adapters.map((a) => a.name)
}

/**
 * The start line that says which adapters are registered.
 *
 * @spec OBS-REQ-5
 */
export function adaptersLine(): string {
  const names = registeredAdapters()
  return `Observability adapters: ${names.length ? names.join(", ") : "none"}`
}

function logFields(context: ReportContext): Record<string, unknown> {
  const { extra, ...standard } = context
  return { ...extra, ...standard }
}

function logMessage(message: string, level: ReportLevel, context: ReportContext): void {
  const fields = logFields(context)
  switch (level) {
    case "fatal":
      log.fatal(fields, message)
      break
    case "error":
      log.error(fields, message)
      break
    case "warning":
      log.warn(fields, message)
      break
    case "debug":
      log.debug(fields, message)
      break
    default:
      log.info(fields, message)
  }
}

/** Report an error. */
export function reportError(error: unknown, context: ReportContext = {}): void {
  if (adapters.length === 0) {
    log.error({ ...logFields(context), err: error }, "Reported error")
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
    logMessage(message, level, context)
    return
  }
  for (const adapter of adapters) adapter.reportMessage(message, level, context)
}

/**
 * Run `fn` as one request of `identity`: every report made inside it, across awaits,
 * carries that identity and no other request's. With no adapter it just runs `fn`.
 */
export function runWithRequestContext<T>(identity: ReportIdentity, fn: () => T): T {
  return adapters.reduceRight<() => T>(
    (inner, adapter) => () => adapter.runWithRequestContext(identity, inner),
    fn,
  )()
}

/** Send what is pending before the process exits. */
export async function flush(timeoutMs = 2000): Promise<boolean> {
  const done = await Promise.all(adapters.map((a) => a.flush(timeoutMs)))
  return done.every(Boolean)
}
