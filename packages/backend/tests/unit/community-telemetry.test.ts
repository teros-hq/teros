/**
 * Community telemetry: on/off resolution, ranges, and the daily schedule.
 * @spec TELEM
 */
import { describe, expect, it } from "bun:test"
import { bootCommunityTelemetry } from "../../src/services/telemetry/boot"
import { cpuRange, majorMinor, memoryRange, sizeRange } from "../../src/services/telemetry/telemetry-report"
import {
  CommunityTelemetryService,
  FIRST_REPORT_DELAY_MS,
  FIRST_REPORT_SPREAD_MS,
  MIN_GAP_MS,
  REPORT_EVERY_MS,
  REPORT_SPREAD_MS,
  TelemetryLockedError,
} from "../../src/services/telemetry/telemetry-service"
import {
  DEFAULT_TELEMETRY_URL,
  resolveTelemetryState,
  telemetryStartLine,
} from "../../src/services/telemetry/telemetry-state"
import type { InstallTelemetryDocument } from "../../src/services/telemetry/telemetry-store"

const MINUTE = 60_000
const HOUR = 60 * MINUTE

describe("resolveTelemetryState", () => {
  // @spec TELEM-AC-2
  it("is on by default and posts to the Teros endpoint", () => {
    expect(resolveTelemetryState({})).toEqual({ enabled: true, source: "default", url: DEFAULT_TELEMETRY_URL, locked: false })
  })

  it("follows the Setup switch when no variable decides", () => {
    expect(resolveTelemetryState({}, false)).toMatchObject({ enabled: false, source: "setup", locked: false })
    expect(resolveTelemetryState({}, true)).toMatchObject({ enabled: true, source: "setup", locked: false })
  })

  it("each off variable wins over a Setup switch that is on", () => {
    for (const [env, source] of [
      [{ DO_NOT_TRACK: "1" }, "DO_NOT_TRACK"],
      [{ DO_NOT_TRACK: "true" }, "DO_NOT_TRACK"],
      [{ CI: "true" }, "CI"],
      [{ TEROS_TELEMETRY: "false" }, "TEROS_TELEMETRY"],
      [{ TEROS_TELEMETRY: " No " }, "TEROS_TELEMETRY"],
      [{ TEROS_TELEMETRY_URL: "" }, "TEROS_TELEMETRY_URL"],
    ] as const) {
      expect(resolveTelemetryState(env, true)).toMatchObject({ enabled: false, source, locked: true })
    }
  })

  it("TEROS_TELEMETRY=true keeps it on with the Setup switch off", () => {
    expect(resolveTelemetryState({ TEROS_TELEMETRY: "true" }, false)).toMatchObject({
      enabled: true,
      source: "TEROS_TELEMETRY",
      locked: true,
    })
  })

  it("DO_NOT_TRACK and CI win over TEROS_TELEMETRY=true", () => {
    expect(resolveTelemetryState({ TEROS_TELEMETRY: "true", DO_NOT_TRACK: "1" }).enabled).toBe(false)
    expect(resolveTelemetryState({ TEROS_TELEMETRY: "true", CI: "true" }).enabled).toBe(false)
  })

  it("ignores a value of TEROS_TELEMETRY it does not know", () => {
    expect(resolveTelemetryState({ TEROS_TELEMETRY: "maybe" }, false)).toMatchObject({ enabled: false, source: "setup" })
  })

  it("takes another endpoint without its trailing slash", () => {
    expect(resolveTelemetryState({ TEROS_TELEMETRY_URL: "http://localhost:9/" }).url).toBe("http://localhost:9")
  })

  // @spec TELEM-AC-6
  it("the start line says the state, what decided it and how to turn it off", () => {
    const on = telemetryStartLine(resolveTelemetryState({}))
    expect(on).toContain("on (decided by default)")
    expect(on).toContain("Setup > Telemetry")
    expect(on).toContain("TEROS_TELEMETRY=false")
    expect(telemetryStartLine(resolveTelemetryState({ DO_NOT_TRACK: "1" }))).toContain("off (decided by the variable DO_NOT_TRACK)")
  })
})

describe("ranges", () => {
  // @spec TELEM-AC-10
  it("sizes fall in the ranges of the schema", () => {
    expect([0, 1, 2, 5, 6, 7, 20, 21, 100, 101, 1000, 1001].map(sizeRange)).toEqual([
      "0", "1", "2-5", "2-5", "6-20", "6-20", "6-20", "21-100", "21-100", "101-1000", "101-1000", "1001+",
    ])
  })

  it("hardware falls in ranges", () => {
    expect([1, 2, 4, 8, 16, 64].map(cpuRange)).toEqual(["1-2", "1-2", "3-4", "5-8", "9-16", "17+"])
    const gb = 1024 ** 3
    expect([2 * gb, 4 * gb, 15.6 * gb, 16 * gb, 64 * gb].map(memoryRange)).toEqual(["<4", "4-8", "8-16", "16-32", "32+"])
  })

  it("versions keep major and minor only", () => {
    expect(majorMinor("7.0.14")).toBe("7.0")
    expect(majorMinor("v1.12.4-rc1")).toBe("1.12")
    expect(majorMinor("latest")).toBeNull()
    expect(majorMinor(undefined)).toBeNull()
  })
})

function harness(opts: { env?: Record<string, string | undefined>; fetchImpl?: typeof fetch; doc?: Partial<InstallTelemetryDocument> } = {}) {
  let clock = new Date("2026-12-01T00:00:00Z").getTime()
  const doc: InstallTelemetryDocument = {
    _id: "install",
    installId: "3f6c1c0e-0000-4000-8000-000000000000",
    createdAt: new Date(clock),
    ...opts.doc,
  }
  const planned: number[] = []
  let pending: (() => void) | null = null
  const requests: Array<{ url: string; body: any }> = []
  const logs: string[] = []
  const debug: string[] = []
  const store = {
    ensure: async () => ({ ...doc }),
    get: async () => ({ ...doc }),
    recordStart: async (at: Date) => {
      doc.starts = [...(doc.starts ?? []), at]
    },
    setEnabled: async (enabled: boolean) => {
      doc.enabled = enabled
    },
    claim: async (now: Date, minGapMs: number) => {
      if (doc.lastAttemptAt && doc.lastAttemptAt.getTime() > now.getTime() - minGapMs) return false
      doc.lastAttemptAt = now
      return true
    },
    recordResult: async (result: any) => {
      doc.lastResult = result
    },
  }
  const fetchImpl =
    opts.fetchImpl ??
    (async (url: any, init: any) => {
      requests.push({ url: String(url), body: JSON.parse(init.body) })
      return new Response(null, { status: 204 })
    })
  const service = new CommunityTelemetryService({
    store,
    buildReport: async (d) => ({ schemaVersion: 1, installId: d.installId }) as any,
    env: opts.env ?? {},
    fetchImpl: fetchImpl as typeof fetch,
    now: () => new Date(clock),
    random: () => 0.5,
    schedule: (run, delayMs) => {
      planned.push(delayMs)
      pending = run
      return { cancel: () => {} }
    },
    log: (line) => logs.push(line),
    debug: (line) => debug.push(line),
  })
  return {
    service,
    doc,
    planned,
    requests,
    logs,
    debug,
    advance: (ms: number) => {
      clock += ms
    },
    /** Lets the planned delay pass and runs the attempt it planned. */
    fire: async () => {
      clock += planned[planned.length - 1]
      pending = null
      await service.tick()
    },
  }
}

describe("CommunityTelemetryService schedule", () => {
  // @spec TELEM-AC-3
  it("sends the first report 15 to 30 minutes after start and the next a day later", async () => {
    const h = harness()
    await h.service.start()
    expect(h.planned[0]).toBeGreaterThanOrEqual(FIRST_REPORT_DELAY_MS)
    expect(h.planned[0]).toBeLessThanOrEqual(FIRST_REPORT_DELAY_MS + FIRST_REPORT_SPREAD_MS)
    expect(h.requests).toHaveLength(0)

    await h.fire()
    expect(h.requests).toHaveLength(1)
    expect(h.requests[0].url).toBe(`${DEFAULT_TELEMETRY_URL}/v1/report`)
    expect(h.requests[0].body.installId).toBe(h.doc.installId)
    expect(h.planned[1]).toBeGreaterThanOrEqual(REPORT_EVERY_MS)
    expect(h.planned[1]).toBeLessThanOrEqual(REPORT_EVERY_MS + REPORT_SPREAD_MS)

    await h.fire()
    expect(h.requests).toHaveLength(2)
    expect(h.doc.lastResult).toMatchObject({ ok: true, status: 204 })
  })

  it("a restart two hours after a report waits for the 24 hours to pass", async () => {
    const lastAttemptAt = new Date(new Date("2026-12-01T00:00:00Z").getTime() - 2 * HOUR)
    const h = harness({ doc: { lastAttemptAt } })
    await h.service.start()
    await h.fire()
    expect(h.requests).toHaveLength(0)
    // The next attempt is planned for when the previous one is a day old, not a day from now.
    const untilDayOld = REPORT_EVERY_MS - 2 * HOUR - h.planned[0]
    expect(h.planned[1]).toBeGreaterThanOrEqual(untilDayOld)
    expect(h.planned[1]).toBeLessThanOrEqual(untilDayOld + REPORT_SPREAD_MS)
    await h.fire()
    expect(h.requests).toHaveLength(1)
  })

  // @spec TELEM-AC-4
  it("two processes on one database send one report between them", async () => {
    const a = harness()
    const b = harness()
    // Both share the document of `a`.
    const shared = a.doc
    ;(b.service as any).deps.store = (a.service as any).deps.store
    await a.service.start()
    await b.service.start()
    await a.fire()
    await b.service.tick()
    expect(a.requests.length + b.requests.length).toBe(1)
    expect(shared.lastAttemptAt).toBeDefined()
    expect(MIN_GAP_MS).toBeLessThan(REPORT_EVERY_MS)
  })

  // @spec TELEM-AC-2
  it("sends nothing while a variable or the switch turns it off", async () => {
    for (const env of [{ DO_NOT_TRACK: "1" }, { CI: "true" }, { TEROS_TELEMETRY: "false" }, { TEROS_TELEMETRY_URL: "" }]) {
      const h = harness({ env })
      await h.service.start()
      await h.fire()
      expect(h.requests).toHaveLength(0)
      expect(h.doc.lastAttemptAt).toBeUndefined()
    }
    const off = harness({ doc: { enabled: false } })
    await off.service.start()
    await off.fire()
    expect(off.requests).toHaveLength(0)
  })

  // @spec TELEM-AC-5
  it("a failed report is not retried, is not logged, and the next one is a day later", async () => {
    let calls = 0
    const h = harness({
      fetchImpl: (async () => {
        calls++
        throw new Error("getaddrinfo ENOTFOUND")
      }) as any,
    })
    await h.service.start()
    await h.fire()
    expect(calls).toBe(1)
    expect(h.doc.lastResult).toMatchObject({ ok: false })
    expect(h.doc.lastResult?.status).toBeUndefined()
    expect(h.logs).toHaveLength(1) // the start line only
    expect(h.debug.some((l) => l.includes("send"))).toBe(true)
    expect(h.planned[1]).toBeGreaterThanOrEqual(REPORT_EVERY_MS)
  })

  it("a refusal from the receiver is recorded as not accepted", async () => {
    const h = harness({ fetchImpl: (async () => new Response(null, { status: 400 })) as any })
    await h.service.start()
    await h.fire()
    expect(h.doc.lastResult).toMatchObject({ ok: false, status: 400 })
  })

  it("a database that fails at start still leaves the schedule running", async () => {
    const h = harness()
    ;(h.service as any).deps.store = {
      ...(h.service as any).deps.store,
      ensure: async () => {
        throw new Error("mongo down")
      },
    }
    await h.service.start()
    expect(h.planned).toHaveLength(1)
    await h.service.tick()
    expect(h.planned).toHaveLength(2)
    expect(h.requests).toHaveLength(0)
  })
})

describe("CommunityTelemetryService for Setup", () => {
  // @spec TELEM-AC-12
  it("status carries the report that would be sent and the last result", async () => {
    const h = harness()
    await h.service.start()
    expect(await h.service.status()).toMatchObject({
      enabled: true,
      source: "default",
      locked: false,
      lastSentAt: null,
      lastAccepted: null,
      report: { installId: h.doc.installId },
    })
    await h.fire()
    const after = await h.service.status()
    expect(after.lastAccepted).toBe(true)
    expect(after.lastSentAt).not.toBeNull()
  })

  it("turning the switch off stops the next report with no restart", async () => {
    const h = harness()
    await h.service.start()
    expect((await h.service.setEnabled(false)).enabled).toBe(false)
    await h.fire()
    expect(h.requests).toHaveLength(0)
    expect((await h.service.setEnabled(true)).source).toBe("setup")
    await h.fire()
    expect(h.requests).toHaveLength(1)
  })

  it("the switch is refused while a variable decides", async () => {
    const h = harness({ env: { TEROS_TELEMETRY: "false" } })
    const error = await h.service.setEnabled(true).catch((e) => e)
    expect(error).toBeInstanceOf(TelemetryLockedError)
    expect(error.message).toContain("TEROS_TELEMETRY")
    expect(h.doc.enabled).toBeUndefined()
    expect((await h.service.status()).locked).toBe(true)
  })
})

describe("bootCommunityTelemetry", () => {
  // @spec TELEM-AC-1
  it("creates nothing on cloud, whatever the variables say", () => {
    const touched: string[] = []
    const db = { collection: (name: string) => (touched.push(name), {}) } as any
    const previous = process.env.TEROS_TELEMETRY
    process.env.TEROS_TELEMETRY = "true"
    try {
      expect(bootCommunityTelemetry(db, {} as any, () => true)).toBeNull()
    } finally {
      if (previous === undefined) delete process.env.TEROS_TELEMETRY
      else process.env.TEROS_TELEMETRY = previous
    }
    expect(touched).toEqual([])
  })
})
