/**
 * Observability port (OBS-REQ-1, OBS-REQ-5): with nothing registered a report is one
 * line in Teros's own log; with an adapter registered the adapter gets it instead.
 *
 * Each test imports a fresh copy of the module, so adapters registered here never reach
 * the copy the rest of the suite uses. The module's logger is replaced by spying on
 * `logger.child` while that copy loads (a process-wide mock of lib/logger would leak
 * into every other test file).
 *
 *   bun test packages/backend/tests/unit/observability.test.ts
 */

import { beforeEach, describe, expect, it, mock, spyOn } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"
import { logger } from "../../src/lib/logger"
import type { ObservabilityAdapter, ReportContext } from "../../src/lib/observability"

type Port = typeof import("../../src/lib/observability")

interface LogLine {
  level: string
  fields: Record<string, unknown>
  message: string
}

let lines: LogLine[]

async function freshPort(): Promise<Port> {
  const fake: Record<string, unknown> = {}
  for (const level of ["fatal", "error", "warn", "info", "debug"]) {
    fake[level] = (fields: Record<string, unknown>, message: string) =>
      lines.push({ level, fields, message })
  }
  const child = spyOn(logger, "child").mockReturnValue(fake as never)
  try {
    return await import(`../../src/lib/observability?instance=${crypto.randomUUID()}`)
  } finally {
    child.mockRestore()
  }
}

function fakeAdapter(name: string, calls: unknown[][]): ObservabilityAdapter {
  return {
    name,
    reportError: (error, context) => void calls.push([name, "error", error, context]),
    reportMessage: (message, level, context) =>
      void calls.push([name, "message", message, level, context]),
    runWithRequestContext: (identity, fn) => {
      calls.push([name, "enter", identity])
      const out = fn()
      calls.push([name, "leave"])
      return out
    },
    flush: mock(async (timeoutMs: number) => {
      calls.push([name, "flush", timeoutMs])
      return true
    }),
  }
}

const CONTEXT: ReportContext = {
  area: "mca-container-start",
  userId: "user_a",
  workspaceId: "work_1",
  channelId: "ch_1",
  agentId: "agent_1",
  mcaId: "mca.x",
  appId: "app_1",
  extra: { containerName: "c1" },
}

describe("observability port", () => {
  let port: Port

  beforeEach(async () => {
    lines = []
    port = await freshPort()
  })

  describe("with no adapter", () => {
    it("[OBS-AC-1] an error is one error line in the log with the standard context fields", () => {
      const err = new Error("boom")
      port.reportError(err, CONTEXT)
      expect(lines).toEqual([
        {
          level: "error",
          message: "Reported error",
          fields: {
            err,
            area: "mca-container-start",
            userId: "user_a",
            workspaceId: "work_1",
            channelId: "ch_1",
            agentId: "agent_1",
            mcaId: "mca.x",
            appId: "app_1",
            containerName: "c1",
          },
        },
      ])
    })

    it("[OBS-AC-1] an error with no context is still logged", () => {
      const err = new Error("bare")
      port.reportError(err)
      expect(lines).toEqual([{ level: "error", message: "Reported error", fields: { err } }])
    })

    it("[OBS-AC-1] a standard field wins over an extra of the same name", () => {
      port.reportError(new Error("x"), {
        userId: "user_a",
        extra: { userId: "other", scope: "billing" },
      })
      expect(lines[0].fields.userId).toBe("user_a")
      expect(lines[0].fields.scope).toBe("billing")
    })

    it("[OBS-AC-1] a message is one line at its own level with its context", () => {
      const levels = [
        ["fatal", "fatal"],
        ["error", "error"],
        ["warning", "warn"],
        ["info", "info"],
        ["log", "info"],
        ["debug", "debug"],
      ] as const
      for (const [level] of levels) port.reportMessage(`m/${level}`, level, { extra: { n: 1 } })
      expect(lines).toEqual(
        levels.map(([level, logged]) => ({
          level: logged,
          message: `m/${level}`,
          fields: { n: 1 },
        })),
      )
    })

    it("[OBS-AC-1] a message with no level is logged as info", () => {
      port.reportMessage("hello")
      expect(lines).toEqual([{ level: "info", message: "hello", fields: {} }])
    })

    it("[OBS-AC-2] flush answers true and a request identity just runs the function", async () => {
      expect(await port.flush(10)).toBe(true)
      expect(port.runWithRequestContext({ userId: "user_a" }, () => 42)).toBe(42)
      expect(lines).toEqual([])
    })

    it("[OBS-AC-9] the start line says none", () => {
      expect(port.registeredAdapters()).toEqual([])
      expect(port.adaptersLine()).toBe("Observability adapters: none")
    })
  })

  describe("with an adapter", () => {
    let calls: unknown[][]

    beforeEach(() => {
      calls = []
      port.registerAdapter(fakeAdapter("sentry", calls))
    })

    it("[OBS-AC-2] the adapter receives the error and the context as given, and nothing is logged", () => {
      const err = new Error("boom")
      port.reportError(err, CONTEXT)
      expect(calls).toEqual([["sentry", "error", err, CONTEXT]])
      expect(calls[0][3]).toBe(CONTEXT)
      expect(lines).toEqual([])
    })

    it("[OBS-AC-2] the adapter receives the message, its level and the context", () => {
      port.reportMessage("billing/amount_mismatch", "error", { extra: { invoiceId: "inv_1" } })
      port.reportMessage("plain")
      expect(calls).toEqual([
        [
          "sentry",
          "message",
          "billing/amount_mismatch",
          "error",
          { extra: { invoiceId: "inv_1" } },
        ],
        ["sentry", "message", "plain", "info", {}],
      ])
      expect(lines).toEqual([])
    })

    it("[OBS-AC-2] a function run with a request identity runs inside the adapter's wrapper and its result is returned", async () => {
      const out = await port.runWithRequestContext({ userId: "user_a" }, async () => {
        calls.push(["fn"])
        return "done"
      })
      expect(out).toBe("done")
      expect(calls).toEqual([
        ["sentry", "enter", { userId: "user_a" }],
        ["fn"],
        ["sentry", "leave"],
      ])
    })

    it("[OBS-AC-2] flush reaches the adapter with the timeout", async () => {
      expect(await port.flush(3000)).toBe(true)
      expect(calls).toEqual([["sentry", "flush", 3000]])
    })

    it("[OBS-AC-2] flush answers false when an adapter did not finish", async () => {
      port.registerAdapter({ ...fakeAdapter("slow", calls), flush: async () => false })
      expect(await port.flush(1)).toBe(false)
    })

    it("[OBS-AC-2] every registered adapter gets each report, and request wrappers nest in registration order", () => {
      port.registerAdapter(fakeAdapter("second", calls))
      const err = new Error("x")
      port.reportError(err)
      port.runWithRequestContext({ userId: "u" }, () => calls.push(["fn"]))
      expect(calls).toEqual([
        ["sentry", "error", err, {}],
        ["second", "error", err, {}],
        ["sentry", "enter", { userId: "u" }],
        ["second", "enter", { userId: "u" }],
        ["fn"],
        ["second", "leave"],
        ["sentry", "leave"],
      ])
    })

    it("[OBS-AC-9] the start line names the registered adapters", () => {
      expect(port.adaptersLine()).toBe("Observability adapters: sentry")
      port.registerAdapter(fakeAdapter("second", calls))
      expect(port.adaptersLine()).toBe("Observability adapters: sentry, second")
    })
  })
})

describe("vendor SDKs in the backend", () => {
  it("[OBS-AC-6] only the cloud adapter names the Sentry packages", () => {
    const src = join(import.meta.dir, "..", "..", "src")
    const vendor = ["@", "sentry/"].join("")
    const offenders: string[] = []
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (
          /\.(ts|mts|js|mjs)$/.test(entry.name) &&
          readFileSync(full, "utf8").includes(vendor)
        )
          offenders.push(relative(src, full))
      }
    }
    walk(src)
    expect(offenders.filter((f) => f !== join("lib", "observability-cloud.ts"))).toEqual([])
  })
})

describe("the backend start", () => {
  it("[OBS-AC-9] logs the adapters line right after the cloud adapters register", () => {
    const src = readFileSync(join(import.meta.dir, "..", "..", "src", "index.ts"), "utf8")
    expect(src).toMatch(
      /registerCloudObservability\(\{[^}]*\}\)\s*\n\s*log\.info\(adaptersLine\(\)\)/,
    )
  })
})
