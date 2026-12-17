/**
 * `run-code`: the agent writes a program that calls its tools, and only what the
 * program returns reaches the model (docs/specs/mca/20261214_run-code.md).
 *
 * Here: which tools a program may call, what an answer becomes inside it, and what
 * the model and the person get. Permissions, coercion and records are of
 * McaToolExecutor, which makes every call.
 */

import { PROXY_TOOL_NAMES, type RunCodeCall, type RunCodeReport } from "@teros/shared"
import { type ProgramResult, runProgram } from "@teros/workflows/code-engine"
import { compactSchema, unknownToolError } from "./agent-proxy-tools"
import type { ToolDefinition } from "./mca-manager.types"

export const RUN_CODE_TOOL = PROXY_TOOL_NAMES.runCode

/** @spec RUNC-REQ-6 */
export const RUN_CODE_LIMITS = {
  timeoutMs: 120_000,
  maxCalls: 500,
  maxCallsAtOnce: 5,
  maxAnswerChars: 5_000_000,
  maxResultChars: 50_000,
}

/**
 * Their tools act on the conversation, on a person or on a browser although some
 * declare that they only read.
 * @spec RUNC-REQ-4
 */
const NOT_FROM_CODE: ReadonlySet<string> = new Set(["mca.teros.messaging", "mca.teros.browser"])

/** @spec RUNC-REQ-1 */
export function buildRunCodeDefinition(): ToolDefinition {
  return {
    name: RUN_CODE_TOOL,
    description:
      "Run a TypeScript program that calls your apps' tools and returns only its result. " +
      "Use it to go through many pages, join data of several apps, filter, count or compare: the answers of the tools stay " +
      "in the program and do not fill your context. For one or two calls, call the tool directly.\n\n" +
      `In the program, \`tools.<app>.<tool>(input)\` calls any tool of the apps listed in ${PROXY_TOOL_NAMES.execute}, by its name or in ` +
      'camelCase (`tools.hubspot.listContacts({...})`, `tools["hubspot"]["list-contacts"]({...})`). It gives the tool\'s answer, ' +
      "already parsed when it is JSON, and throws if the tool fails. Use `await`, `console.log` for notes and `return` for the result.\n\n" +
      "- Only tools that read, with permission allowed. For the rest, use the tool itself.\n" +
      "- If you do not know the shape of an answer, look first: a small run that returns one page or its keys.\n" +
      `- Limits: ${RUN_CODE_LIMITS.timeoutMs / 1000} s, ${RUN_CODE_LIMITS.maxCalls} calls, ${RUN_CODE_LIMITS.maxCallsAtOnce} at once. ` +
      "Return what you need, not everything you read.\n" +
      "- No imports, network, files or timers.",
    input_schema: {
      type: "object",
      properties: {
        purpose: {
          type: "string",
          description:
            "One short line for the person, in their language: what this program finds out.",
        },
        code: {
          type: "string",
          description: "The program: the body of an async TypeScript function.",
        },
      },
      required: ["purpose", "code"],
    },
    annotations: { readOnlyHint: true },
  }
}

type ToolSchema = {
  properties?: Record<string, unknown>
  additionalProperties?: unknown
  patternProperties?: unknown
}

/** An app of the agent as a program sees it. */
export interface CodeApp {
  appId: string
  name: string
  mcaId: string
  tools: CodeTool[]
}

export interface CodeTool {
  /** Short name, `list-contacts`. */
  name: string
  /** Name for the executor, `hubspot_list-contacts`. */
  fullName: string
  readOnly: boolean
}

export interface CodeTarget {
  app: CodeApp
  tool: CodeTool
}

const camel = (name: string) =>
  name.replace(/[-_ ]+(.)/g, (_, letter: string) => letter.toUpperCase())

/** By its own name, else by the only one that is so in camelCase. */
function named<T extends { name: string }>(all: T[], ref: string): T | undefined {
  const own = all.find((one) => one.name === ref)
  if (own) return own
  const same = all.filter((one) => camel(one.name) === ref)
  return same.length === 1 ? same[0] : undefined
}

/**
 * The tool `tools.<app>.<tool>` names; throws, saying how to go on, when a program
 * may not call it.
 *
 * @spec RUNC-REQ-2
 * @spec RUNC-REQ-4
 */
export function codeTarget(apps: CodeApp[], appRef: string, toolRef: string): CodeTarget {
  const app = named(apps, appRef)
  if (!app)
    throw new Error(
      `No installed app matches '${appRef}'. Installed apps: ${apps.map((a) => a.name).join(", ")}.`,
    )
  if (NOT_FROM_CODE.has(app.mcaId)) {
    throw new Error(
      `The tools of '${app.name}' cannot be called from a program. Call them yourself.`,
    )
  }
  const tool = named(app.tools, toolRef)
  if (!tool) {
    const readable = app.tools.filter((t) => t.readOnly).map((t) => t.name)
    throw new Error(unknownToolError(app.name, toolRef, readable).replace(/^Error: /, ""))
  }
  if (!tool.readOnly) {
    throw new Error(
      `'${tool.name}' of '${app.name}' does not only read, and a program can only read. ` +
        `Return what you need and call it yourself with ${PROXY_TOOL_NAMES.execute}.`,
    )
  }
  return { app, tool }
}

/**
 * The parameters a tool does not declare. Most tools ignore them without a word: a
 * made-up filter would give a wrong count, and a made-up page the first one for ever.
 * @spec RUNC-REQ-4
 */
export function unknownParameters(
  input: Record<string, unknown>,
  schema: ToolSchema | undefined,
): string[] {
  const properties = schema?.properties
  if (!properties || schema?.additionalProperties || schema?.patternProperties) return []
  return Object.keys(input).filter((name) => !(name in properties))
}

export function unknownParametersError(
  tool: string,
  unknown: string[],
  schema: ToolSchema | undefined,
): string {
  return (
    `'${tool}' has no parameter ${unknown.map((name) => `'${name}'`).join(", ")}. ` +
    `Schema: ${compactSchema(tool, schema)}`
  )
}

const CUT = /\[TRUNCATED BY SDK\]|OUTPUT TRUNCATED BY SYSTEM:/

/**
 * What a call gives the program. Never half an answer.
 * @spec RUNC-REQ-3
 */
export function codeAnswer(result: {
  output: string
  isError: boolean
  structuredContent?: unknown
}): unknown {
  if (result.isError) throw new Error(result.output.replace(/^Error: /, ""))
  const given = result.structuredContent ?? result.output
  const text = typeof given === "string" ? given : JSON.stringify(given)
  if (typeof given === "string" && CUT.test(given.slice(-500))) {
    throw new Error(
      "The answer was too long and arrived cut. Ask for less: a smaller page, fewer fields or a filter.",
    )
  }
  if (text.length > RUN_CODE_LIMITS.maxAnswerChars) {
    throw new Error(
      `The answer has ${text.length} characters, over the ${RUN_CODE_LIMITS.maxAnswerChars} allowed. Ask for less.`,
    )
  }
  if (typeof given !== "string") return given
  try {
    return JSON.parse(given)
  } catch {
    return given
  }
}

/** `tools.<app>.<tool>(input)` for any name; the host says which ones exist. */
const PRELUDE = `
  const named = (make) => new Proxy({}, {
    get: (_, key) => (typeof key === 'string' && key !== 'then' && key !== 'toJSON' ? make(key) : undefined),
  });
  globalThis.tools = named((app) => named((tool) => (input) => host(JSON.stringify([app, tool]), input)));`

export interface RunCodeResult {
  output: string
  isError: boolean
  structuredContent: RunCodeReport
}

export interface RunCodeOptions {
  apps: () => CodeApp[]
  /** Makes one call with the gate and the records of a direct one. */
  call: (
    target: CodeTarget,
    input: Record<string, unknown>,
  ) => Promise<{ output: string; isError: boolean; structuredContent?: unknown }>
  /** The run so far, a few times a second. */
  onProgress?: (report: RunCodeReport) => void
  signal?: AbortSignal
  timeoutMs?: number
}

/** Runs the program of a `run-code` call. */
export async function runCode(
  input: Record<string, unknown>,
  options: RunCodeOptions,
): Promise<RunCodeResult> {
  const calls: RunCodeCall[] = []
  const report = (log: string[] = []): RunCodeReport => ({
    kind: "run-code",
    calls: calls.map((c) => ({ ...c })),
    log,
  })
  if (typeof input.code !== "string" || !input.code.trim()) {
    return {
      output: "Error: 'code' is required: the program to run.",
      isError: true,
      structuredContent: report(),
    }
  }

  // A few times a second: the card counts, it does not need every call.
  let telling: ReturnType<typeof setTimeout> | undefined
  const tell = () => {
    if (!options.onProgress || telling) return
    telling = setTimeout(() => {
      telling = undefined
      options.onProgress?.(report())
    }, 250)
  }

  const result = await runProgram({
    code: input.code,
    typescript: true,
    prelude: PRELUDE,
    given: null,
    timeoutMs: options.timeoutMs ?? RUN_CODE_LIMITS.timeoutMs,
    maxCalls: RUN_CODE_LIMITS.maxCalls,
    maxCallsAtOnce: RUN_CODE_LIMITS.maxCallsAtOnce,
    signal: options.signal,
    call: async (name, args) => {
      const [appRef, toolRef] = JSON.parse(name) as [string, string]
      const target = codeTarget(options.apps(), appRef, toolRef)
      const call: RunCodeCall = {
        app: target.app.name,
        appId: target.app.appId,
        mcaId: target.app.mcaId,
        tool: target.tool.name,
        status: "running",
      }
      calls.push(call)
      tell()
      const startedAt = Date.now()
      try {
        const answer = codeAnswer(await options.call(target, args))
        call.status = "completed"
        return answer
      } catch (err) {
        call.status = "failed"
        call.error = (err instanceof Error ? err.message : String(err)).slice(0, 300)
        throw err
      } finally {
        call.duration = Date.now() - startedAt
        tell()
      }
    },
  })
  clearTimeout(telling)
  // Those the end of the run caught halfway: their answer reaches nobody.
  for (const call of calls) if (call.status === "running") call.status = "failed"
  return {
    output: forTheModel(result, calls),
    isError: !result.ok,
    structuredContent: report(result.logs.slice(0, 200)),
  }
}

/** @spec RUNC-REQ-7 */
function forTheModel(result: ProgramResult, calls: RunCodeCall[]): string {
  const counts: Record<string, number> = {}
  for (const { app, tool } of calls) counts[`${app}.${tool}`] = (counts[`${app}.${tool}`] ?? 0) + 1
  const rest = { ...(result.logs.length ? { log: result.logs } : {}), calls: counts }
  let text: string
  if (result.ok) {
    text = JSON.stringify({ result: result.value ?? null, ...rest })
  } else {
    const where = result.line ? ` (line ${result.line})` : ""
    const name = result.name && result.name !== "Error" ? `${result.name}: ` : ""
    text = `Error: ${name}${result.message}${where}\n${JSON.stringify(rest)}`
  }
  if (text.length <= RUN_CODE_LIMITS.maxResultChars) return text
  return (
    `${text.slice(0, RUN_CODE_LIMITS.maxResultChars)}\n\n[CUT: ${text.length} characters, over the ` +
    `${RUN_CODE_LIMITS.maxResultChars} allowed. Return less: the fields you need, or a summary.]`
  )
}
