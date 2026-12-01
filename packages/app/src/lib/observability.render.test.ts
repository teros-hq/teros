import { readdirSync, readFileSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ObservabilityAdapter, ReportContext } from "./observability"

type Port = typeof import("./observability")

const CONTEXT: ReportContext = {
  area: "ControlsBar",
  userId: "user_a",
  workspaceId: "work_1",
  channelId: "ch_1",
  tags: { type: "missing_renderer" },
  extra: { toolName: "send-email" },
}

function fakeAdapter(calls: unknown[][]): ObservabilityAdapter {
  return {
    name: "fake",
    reportError: (error, context) => void calls.push(["error", error, context]),
    reportMessage: (message, level, context) =>
      void calls.push(["message", message, level, context]),
    setUser: (user) => void calls.push(["user", user]),
  }
}

describe("observability port (app)", () => {
  let port: Port
  let error: ReturnType<typeof vi.spyOn>
  let warn: ReturnType<typeof vi.spyOn>
  let log: ReturnType<typeof vi.spyOn>

  beforeEach(async () => {
    vi.resetModules()
    port = await import("./observability")
    error = vi.spyOn(console, "error").mockImplementation(() => {})
    warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    log = vi.spyOn(console, "log").mockImplementation(() => {})
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("[OBS-AC-1] with no adapter an error goes to the console with its context, and nowhere else", () => {
    const err = new Error("boom")
    port.reportError(err, CONTEXT)
    port.reportError(err)
    expect(error.mock.calls).toEqual([
      ["[Observability] error:", err, CONTEXT],
      ["[Observability] error:", err, {}],
    ])
    expect(port.registeredAdapters()).toEqual([])
  })

  it("[OBS-AC-1] with no adapter a message goes to the console at its level", () => {
    port.reportMessage("f", "fatal")
    port.reportMessage("e", "error", CONTEXT)
    port.reportMessage("w", "warning")
    port.reportMessage("i")
    port.reportMessage("d", "debug")
    expect(error.mock.calls).toEqual([
      ["[Observability] fatal:", "f", {}],
      ["[Observability] error:", "e", CONTEXT],
    ])
    expect(warn.mock.calls).toEqual([["[Observability] warning:", "w", {}]])
    expect(log.mock.calls).toEqual([
      ["[Observability] info:", "i", {}],
      ["[Observability] debug:", "d", {}],
    ])
  })

  it("[OBS-AC-1] with no adapter setting the user does nothing", () => {
    port.setUser({ id: "u1" })
    port.setUser(null)
    expect(error).not.toHaveBeenCalled()
    expect(log).not.toHaveBeenCalled()
  })

  it("[OBS-AC-2] a registered adapter receives errors, messages and the user as given, and the console stays quiet", () => {
    const calls: unknown[][] = []
    port.registerAdapter(fakeAdapter(calls))
    const err = new Error("boom")
    port.reportError(err, CONTEXT)
    port.reportError(err)
    port.reportMessage("m", "warning", CONTEXT)
    port.reportMessage("plain")
    port.setUser({ id: "u1", email: "a@b.c", username: "A" })
    port.setUser(null)
    expect(calls).toEqual([
      ["error", err, CONTEXT],
      ["error", err, {}],
      ["message", "m", "warning", CONTEXT],
      ["message", "plain", "info", {}],
      ["user", { id: "u1", email: "a@b.c", username: "A" }],
      ["user", null],
    ])
    expect(calls[0][2]).toBe(CONTEXT)
    expect(port.registeredAdapters()).toEqual(["fake"])
    expect(error).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
    expect(log).not.toHaveBeenCalled()
  })
})

describe("vendor SDKs in the app", () => {
  it("[OBS-AC-6] only the cloud adapter and its test name the Sentry packages", () => {
    const root = resolve(__dirname, "..", "..")
    const vendor = ["@", "sentry/"].join("")
    const allowed = new Set([
      join("src", "cloud", "ObservabilityExtras.ts"),
      join("src", "cloud", "pins", "observabilityCloud.render.test.ts"),
      "app.config.cloud.js",
    ])
    const offenders: string[] = []
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (["node_modules", "dist", ".expo", "assets", "public"].includes(entry.name)) continue
        const full = join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (
          /\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry.name) &&
          readFileSync(full, "utf8").includes(vendor)
        ) {
          offenders.push(relative(root, full))
        }
      }
    }
    walk(root)
    expect(offenders.filter((f) => !allowed.has(f))).toEqual([])
  })
})
