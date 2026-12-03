/**
 * Community updates: the versions rules, the update service (schedule, notice, automatic window,
 * running an update), the updater container's arguments, and the `updates.*` actions.
 * No network, no Docker, no Mongo: fakes for the store, the runner, the clock and fetch.
 * @spec UPD
 */
import { describe, expect, it } from "bun:test"
import { register } from "../../src/handlers/domains/updates"
import { readTerosVersion } from "../../src/services/telemetry/boot"
import { updateAddresses } from "../../src/services/updates/boot"
import {
  type Exec,
  UpdateRunner,
  type UpdateStatusFile,
} from "../../src/services/updates/update-runner"
import {
  CHECK_SPREAD_MS,
  DEFAULT_MANIFEST_URL,
  FIRST_CHECK_DELAY_MS,
  FIRST_CHECK_SPREAD_MS,
  SECURITY_RESHOW_MS,
  UpdateError,
  UpdateService,
  type UpdateServiceDeps,
  WINDOW_RETRY_MS,
} from "../../src/services/updates/update-service"
import type {
  Dismissal,
  InstallUpdatesDocument,
  StartedUpdate,
  UpdateStorePort,
} from "../../src/services/updates/update-store"
import {
  checkIntervalHours,
  compareVersions,
  isAvailable,
  type Offer,
  parseManifest,
  resolveAutoUpdate,
  updateCheckEnabled,
} from "../../src/services/updates/versions"

const MINUTE = 60_000
const HOUR = 60 * MINUTE

const file = (over: Partial<Offer> = {}): Offer => ({
  latest: "1.7.0",
  publishedAt: "2026-12-09T10:00:00Z",
  notesUrl: "https://github.com/teros-hq/teros/releases/tag/v1.7.0",
  security: false,
  checkEveryHours: 72,
  ...over,
})

/** The get.teros.ai manifest that offers `offer` in its stable channel, with a beta channel. */
const manifest = (offer: Offer = file()) => ({
  schemaVersion: 1,
  checkEveryHours: offer.checkEveryHours,
  channels: {
    stable: {
      version: offer.latest,
      publishedAt: offer.publishedAt,
      notesUrl: offer.notesUrl,
      security: offer.security,
    },
    beta: {
      version: "1.8.0-rc.1",
      publishedAt: "2026-12-12T10:00:00Z",
      notesUrl: "https://github.com/teros-hq/teros/releases/tag/v1.8.0-rc.1",
      security: false,
    },
  },
})

// ── versions rules ──────────────────────────────────────────────────────────

describe("versions rules", () => {
  it("[UPD-AC-3] the interval is the file value when an integer in 1–720, otherwise 72", () => {
    expect(checkIntervalHours(file({ checkEveryHours: 24 }))).toBe(24)
    expect(checkIntervalHours({ checkEveryHours: undefined as any })).toBe(72)
    expect(checkIntervalHours({ checkEveryHours: "x" as any })).toBe(72)
    expect(checkIntervalHours(file({ checkEveryHours: 0 }))).toBe(72)
    expect(checkIntervalHours(file({ checkEveryHours: 1000 }))).toBe(72)
    expect(checkIntervalHours(file({ checkEveryHours: 1.5 }))).toBe(72)
    expect(checkIntervalHours(null)).toBe(72)
  })

  it("[UPD-AC-9] a newer x.y.z is available; equal or older is not; a pre-release is older than its release", () => {
    expect(isAvailable("1.6.0", "1.7.0")).toBe(true)
    expect(isAvailable("1.6.0", "1.10.0")).toBe(true)
    expect(isAvailable("1.6.0", "1.6.0")).toBe(false)
    expect(isAvailable("1.6.0", "1.5.9")).toBe(false)
    expect(isAvailable("1.7.0-rc.2", "1.7.0")).toBe(true)
    expect(isAvailable(null, "1.7.0")).toBe(false)
    expect(isAvailable("garbage", "1.7.0")).toBe(false)
    expect(compareVersions("1.10.0", "1.9.9")).toBe(1)
    expect(compareVersions("1.7.0-rc.1", "1.7.0")).toBe(-1)
  })

  it("[UPD-AC-38] the manifest offers its stable channel only, with its date, notes link and security flag", () => {
    expect(parseManifest(manifest())).toEqual(file())
    expect(parseManifest(manifest(file({ security: true })))?.security).toBe(true)
    // The beta channel's pre-release is never what an install is offered.
    expect(parseManifest(manifest())?.latest).toBe("1.7.0")
  })

  it("[UPD-AC-38] a pre-release in stable, schema 2, or no stable channel offers nothing", () => {
    expect(parseManifest(manifest(file({ latest: "1.8.0-rc.1" })))).toBeNull()
    expect(parseManifest({ ...manifest(), schemaVersion: 2 })).toBeNull()
    const { stable: _stable, ...onlyBeta } = manifest().channels
    expect(parseManifest({ ...manifest(), channels: onlyBeta })).toBeNull()
    expect(parseManifest({ ...manifest(), channels: [] })).toBeNull()
    expect(parseManifest([])).toBeNull()
    expect(parseManifest(null)).toBeNull()
  })

  it("[UPD-AC-38] an extra channel or field changes nothing", () => {
    const m = manifest()
    const extended = {
      ...m,
      desktop: { version: "2.0.0" },
      channels: {
        ...m.channels,
        nightly: { version: "9.9.9" },
        stable: { ...m.channels.stable, sha: "abc" },
      },
    }
    expect(parseManifest(extended)).toEqual(file())
  })

  it("a notes link that is not https is dropped", () => {
    expect(parseManifest(manifest(file({ notesUrl: "javascript:alert(1)" })))?.notesUrl).toBe("")
  })

  it("[UPD-AC-6] TEROS_UPDATE_CHECK off values turn the check off; anything else keeps it on", () => {
    for (const v of ["false", "0", "no", "off", " OFF "])
      expect(updateCheckEnabled({ TEROS_UPDATE_CHECK: v })).toBe(false)
    for (const v of [undefined, "", "true", "whatever"])
      expect(updateCheckEnabled({ TEROS_UPDATE_CHECK: v })).toBe(true)
  })

  it("[UPD-AC-14] automatic updates: on by default, TEROS_AUTOUPDATE wins and locks the switch", () => {
    expect(resolveAutoUpdate({}, undefined)).toEqual({
      enabled: true,
      source: "default",
      locked: false,
    })
    expect(resolveAutoUpdate({}, false)).toEqual({ enabled: false, source: "setup", locked: false })
    expect(resolveAutoUpdate({ TEROS_AUTOUPDATE: "false" }, true)).toEqual({
      enabled: false,
      source: "TEROS_AUTOUPDATE",
      locked: true,
    })
    expect(resolveAutoUpdate({ TEROS_AUTOUPDATE: "true" }, false)).toEqual({
      enabled: true,
      source: "TEROS_AUTOUPDATE",
      locked: true,
    })
  })
})

// ── fakes ───────────────────────────────────────────────────────────────────

class MemoryStore implements UpdateStorePort {
  doc: InstallUpdatesDocument = { _id: "install" }
  async get() {
    return structuredClone(this.doc)
  }
  async recordRead(at: Date, f: Offer) {
    this.doc.lastRead = { at, file: f }
  }
  async recordFailure(at: Date, error: string) {
    this.doc.lastFailure = { at, error }
  }
  async setAuto(enabled: boolean) {
    this.doc.autoUpdate = enabled
  }
  async setScheduledVersion(v: string | null) {
    this.doc.scheduledVersion = v
  }
  async recordStarted(s: StartedUpdate) {
    this.doc.lastStarted = s
  }
  async setFailedAutoVersion(v: string) {
    this.doc.failedAutoVersion = v
  }
  async dismiss(userId: string, d: Dismissal) {
    this.doc.dismissals = { ...this.doc.dismissals, [userId]: d }
  }
  async markResultSeen(userId: string, at: Date) {
    this.doc.resultSeen = { ...this.doc.resultSeen, [userId]: at }
  }
}

class FakeRunner {
  canRun = true
  isRunning = false
  status: UpdateStatusFile | null = null
  work = { blocked: false, message: "" }
  started: { target: string; installUrl?: string }[] = []
  available() {
    return this.canRun
  }
  async running() {
    return this.isRunning
  }
  readStatus() {
    return this.status
  }
  async localWork() {
    return this.work
  }
  async start(target: string, installUrl?: string) {
    this.started.push({ target, installUrl })
  }
}

interface Timer {
  run: () => void
  delay: number
  at: number
  cancelled: boolean
}

function harness(over: Partial<UpdateServiceDeps> = {}, start = "2026-12-10T12:00:00") {
  const clock = { t: new Date(start).getTime() }
  const timers: Timer[] = []
  const requests: { url: string; init: RequestInit }[] = []
  let answer: () => Promise<Response> = async () =>
    new Response(JSON.stringify(manifest()), { status: 200 })
  const store = new MemoryStore()
  const runner = new FakeRunner()
  let turns = false
  const logs: string[] = []
  const debugs: string[] = []
  const service = new UpdateService({
    store,
    runner: runner as any,
    runningVersion: "1.6.0",
    turnsRunning: async () => turns,
    env: {},
    now: () => new Date(clock.t),
    random: () => 0,
    fetchImpl: (async (url: string, init: RequestInit) => {
      requests.push({ url, init })
      return answer()
    }) as any,
    schedule: (run, delay) => {
      const timer: Timer = { run, delay, at: clock.t + delay, cancelled: false }
      timers.push(timer)
      return { cancel: () => (timer.cancelled = true) }
    },
    log: (l) => logs.push(l),
    debug: (l) => debugs.push(l),
    ...over,
  })
  const live = () => timers.filter((t) => !t.cancelled)
  /** Advances the clock to each due timer in order, up to `ms` from now, running it. */
  const advance = async (ms: number) => {
    const end = clock.t + ms
    for (;;) {
      const next = live()
        .filter((t) => t.at <= end)
        .sort((a, b) => a.at - b.at)[0]
      if (!next) break
      clock.t = next.at
      next.cancelled = true
      next.run()
      await new Promise((r) => setTimeout(r, 0))
      await new Promise((r) => setTimeout(r, 0))
    }
    clock.t = end
  }
  return {
    service,
    store,
    runner,
    clock,
    timers,
    live,
    advance,
    requests,
    logs,
    debugs,
    setAnswer: (f: () => Promise<Response>) => (answer = f),
    setTurns: (v: boolean) => (turns = v),
  }
}

// ── schedule ────────────────────────────────────────────────────────────────

describe("when a community install checks", () => {
  it("[UPD-AC-5] first read 1–10 min after start, a restart reuses the stored read, the next read 72 h later, Check now at once", async () => {
    const h = harness()
    await h.service.start()
    expect(h.requests.length).toBe(0)
    const first = h.live().find((t) => t.delay >= FIRST_CHECK_DELAY_MS)!
    expect(first.delay).toBeGreaterThanOrEqual(FIRST_CHECK_DELAY_MS)
    expect(first.delay).toBeLessThanOrEqual(FIRST_CHECK_DELAY_MS + FIRST_CHECK_SPREAD_MS)
    await h.advance(10 * MINUTE)
    expect(h.requests.length).toBe(1)
    const readAt = h.store.doc.lastRead!.at.getTime()

    // Restart 2 hours later: no request, the stored read still shows the notice.
    h.clock.t += 2 * HOUR
    const h2 = harness({ store: h.store, now: () => new Date(h.clock.t) })
    await h2.service.start()
    await h2.advance(10 * MINUTE)
    expect(h2.requests.length).toBe(0)
    expect((await h2.service.status("admin")).showNotice).toBe(true)

    // The next read of the first service: between 72 h and 72 h 30 min after the first.
    const next = h.live().find((t) => t.at > readAt)!
    expect(next.at - readAt).toBeGreaterThanOrEqual(72 * HOUR)
    expect(next.at - readAt).toBeLessThanOrEqual(72 * HOUR + CHECK_SPREAD_MS)

    await h.service.checkNow()
    expect(h.requests.length).toBe(2)
  })

  it("[UPD-AC-3] a file with checkEveryHours 24 schedules the next read 24 h later", async () => {
    const h = harness()
    h.setAnswer(
      async () =>
        new Response(JSON.stringify(manifest(file({ checkEveryHours: 24 }))), { status: 200 }),
    )
    await h.service.start()
    await h.advance(10 * MINUTE)
    const readAt = h.store.doc.lastRead!.at.getTime()
    const next = h.live().find((t) => t.at > readAt && t.delay >= HOUR)!
    expect(next.at - readAt).toBe(24 * HOUR)
  })

  it("[UPD-AC-6] with TEROS_UPDATE_CHECK=off: no request in 30 days, no notice, Check now refused", async () => {
    const h = harness({ env: { TEROS_UPDATE_CHECK: "off" } })
    await h.store.recordRead(new Date(h.clock.t), file())
    await h.service.start()
    await h.advance(30 * 24 * HOUR)
    expect(h.requests.length).toBe(0)
    const st = await h.service.status("admin")
    expect(st.checkEnabled).toBe(false)
    expect(st.available).toBeNull()
    expect(st.showNotice).toBe(false)
    await expect(h.service.checkNow()).rejects.toMatchObject({ code: "CHECK_DISABLED" })
  })

  it("[UPD-AC-7] an unreachable or silent server: start is not delayed, nothing above info is logged, Setup shows the failure", async () => {
    for (const fail of [
      async () => {
        throw new TypeError("fetch failed")
      },
      async () => {
        const e = new Error("timeout")
        e.name = "TimeoutError"
        throw e
      },
    ]) {
      const h = harness()
      h.setAnswer(fail)
      const t0 = performance.now()
      await h.service.start()
      expect(performance.now() - t0).toBeLessThan(200)
      await h.advance(10 * MINUTE)
      const st = await h.service.status("admin")
      expect(st.lastFailure?.error).toBeTruthy()
      expect(st.lastCheckAt).toBeNull()
      expect(h.logs).toEqual([])
      // One request per scheduled read: no retry before the next one.
      expect(h.requests.length).toBe(1)
    }
  })

  it("[UPD-AC-8] the request is a GET with no body, no cookie and User-Agent Teros/<version>", async () => {
    const h = harness()
    await h.service.checkNow()
    const { url, init } = h.requests[0]
    expect(url).toBe(DEFAULT_MANIFEST_URL)
    expect(DEFAULT_MANIFEST_URL).toBe("https://get.teros.ai/manifest.json")
    expect(init.method).toBe("GET")
    expect(init.body).toBeUndefined()
    expect(init.credentials).toBe("omit")
    expect(init.headers).toEqual({ "User-Agent": "Teros/1.6.0" })
  })

  it("[UPD-AC-9] with no readable running version nothing is available", async () => {
    const h = harness({ runningVersion: null })
    await h.service.checkNow()
    const st = await h.service.status("admin")
    expect(st.runningVersion).toBeNull()
    expect(st.available).toBeNull()
  })
})

// ── notice ──────────────────────────────────────────────────────────────────

describe("the notice", () => {
  it("[UPD-AC-11] an admin sees the version, the security mark and the notes link", async () => {
    const h = harness()
    h.setAnswer(
      async () => new Response(JSON.stringify(manifest(file({ security: true }))), { status: 200 }),
    )
    await h.service.checkNow()
    const st = await h.service.status("admin")
    expect(st.showNotice).toBe(true)
    expect(st.available).toEqual({
      version: "1.7.0",
      security: true,
      notesUrl: "https://github.com/teros-hq/teros/releases/tag/v1.7.0",
      publishedAt: "2026-12-09T10:00:00Z",
    })
  })

  it("[UPD-AC-12] closed: a normal release stays hidden for that admin only; a security one comes back after 24 h; a newer version shows again", async () => {
    const h = harness()
    await h.service.checkNow()
    await h.service.dismiss("a", "1.7.0")
    h.clock.t += 30 * 24 * HOUR
    expect((await h.service.status("a")).showNotice).toBe(false)
    expect((await h.service.status("b")).showNotice).toBe(true)

    h.setAnswer(
      async () =>
        new Response(JSON.stringify(manifest(file({ latest: "1.7.1", security: true }))), {
          status: 200,
        }),
    )
    await h.service.checkNow()
    expect((await h.service.status("a")).showNotice).toBe(true)
    await h.service.dismiss("a", "1.7.1")
    h.clock.t += SECURITY_RESHOW_MS - MINUTE
    expect((await h.service.status("a")).showNotice).toBe(false)
    h.clock.t += MINUTE
    expect((await h.service.status("a")).showNotice).toBe(true)
  })

  it("[UPD-AC-33] the Updates row carries every item and no install time, also after the notice was closed", async () => {
    const h = harness()
    await h.service.checkNow()
    await h.service.dismiss("a", "1.7.0")
    h.runner.status = {
      step: "done",
      version: "1.6.0",
      from: "1.5.0",
      at: "2026-12-01T03:01:00Z",
      message: "",
      log: "/x/update.log",
    }
    const st = await h.service.status("a")
    expect(st.runningVersion).toBe("1.6.0")
    expect(st.available?.version).toBe("1.7.0")
    expect(st.lastCheckAt).toBeTruthy()
    expect(st.auto).toEqual({ enabled: true, source: "default", locked: false })
    expect(st.installsTonight).toBe("automatic")
    expect(st.canSchedule).toBe(false)
    expect(st.canUpdate).toBe(true)
    expect(st.lastUpdate).toMatchObject({ step: "done", version: "1.6.0", log: "/x/update.log" })
    expect(st.showNotice).toBe(false)
  })
})

// ── automatic updates ───────────────────────────────────────────────────────

describe("automatic updates", () => {
  async function ready(over: Partial<UpdateServiceDeps> = {}, start = "2026-12-10T12:00:00") {
    const h = harness(over, start)
    await h.store.recordRead(new Date(h.clock.t), file())
    await h.service.start()
    return h
  }

  it("[UPD-AC-39] it starts at 03:00 when no turn runs; until then the status says automatic updates will install it", async () => {
    const h = await ready()
    expect((await h.service.status("a")).installsTonight).toBe("automatic")
    await h.advance(15 * HOUR - 1) // 12:00 → just before 03:00 next day
    expect(h.runner.started).toEqual([])
    await h.advance(1)
    expect(h.runner.started).toEqual([{ target: "1.7.0", installUrl: undefined }])
    const d = new Date(h.clock.t)
    expect([d.getHours(), d.getMinutes()]).toEqual([3, 0])
    expect(h.store.doc.lastStarted).toMatchObject({
      version: "1.7.0",
      from: "1.6.0",
      automatic: true,
    })
  })

  it("[UPD-AC-39] with a turn running from 02:50 to 03:40 it starts at 03:40", async () => {
    const h = await ready({}, "2026-12-11T02:50:00")
    h.setTurns(true)
    await h.advance(50 * MINUTE) // 03:40
    expect(h.runner.started).toEqual([])
    h.setTurns(false)
    await h.advance(WINDOW_RETRY_MS)
    expect(h.runner.started.length).toBe(1)
    const d = new Date(h.clock.t)
    expect(d.getHours() * 60 + d.getMinutes()).toBeLessThanOrEqual(3 * 60 + 45)
  })

  it("[UPD-AC-39] turns all through 03:00–05:00: it starts the next night", async () => {
    const h = await ready({}, "2026-12-11T02:30:00")
    h.setTurns(true)
    await h.advance(2 * HOUR + 31 * MINUTE) // 05:01
    expect(h.runner.started).toEqual([])
    h.setTurns(false)
    await h.advance(22 * HOUR) // past 03:00 the next night
    expect(h.runner.started.length).toBe(1)
    expect(new Date(h.clock.t).getDate()).toBe(12)
  })

  it("[UPD-AC-39] after a failed automatic update of 1.7.0 no new automatic attempt of 1.7.0 is made", async () => {
    const h = harness()
    await h.store.recordRead(new Date(h.clock.t), file())
    await h.store.recordStarted({
      version: "1.7.0",
      from: "1.6.0",
      automatic: true,
      at: new Date(h.clock.t - HOUR),
    })
    h.runner.status = {
      step: "failed",
      version: "1.7.0",
      from: "1.6.0",
      at: new Date(h.clock.t - 50 * MINUTE).toISOString(),
      message: "x",
      log: "",
    }
    await h.service.start()
    expect(h.store.doc.failedAutoVersion).toBe("1.7.0")
    await h.advance(3 * 24 * HOUR)
    expect(h.runner.started).toEqual([])
    // A newer version is tried again.
    await h.store.recordRead(new Date(h.clock.t), file({ latest: "1.7.1" }))
    await h.service.planAuto()
    await h.advance(24 * HOUR)
    expect(h.runner.started.map((s) => s.target)).toEqual(["1.7.1"])
  })

  it("[UPD-AC-40] switch off: Schedule for later starts it at 03:00; until then the status says it is scheduled, so the app shows Cancel schedule", async () => {
    const h = await ready({}, "2026-12-10T15:00:00")
    await h.service.setAuto(false)
    let st = await h.service.status("a")
    expect(st.installsTonight).toBeNull()
    expect(st.canSchedule).toBe(true)
    await h.service.scheduleTonight()
    st = await h.service.status("a")
    expect(st.installsTonight).toBe("scheduled")
    expect(st.canSchedule).toBe(false)
    await h.advance(12 * HOUR - 1) // just before 03:00
    expect(h.runner.started).toEqual([])
    await h.advance(1)
    expect(h.runner.started).toEqual([{ target: "1.7.0", installUrl: undefined }])
    expect(new Date(h.clock.t).getHours()).toBe(3)
    expect(h.store.doc.scheduledVersion).toBeNull()
  })

  it("[UPD-AC-40] cancelled before 03:00 nothing starts", async () => {
    const h = await ready({}, "2026-12-10T15:00:00")
    await h.service.setAuto(false)
    await h.service.scheduleTonight()
    await h.advance(6 * HOUR)
    await h.service.cancelSchedule()
    expect((await h.service.status("a")).canSchedule).toBe(true)
    await h.advance(2 * 24 * HOUR)
    expect(h.runner.started).toEqual([])
  })

  it("[UPD-AC-40] with automatic updates on the button is not offered", async () => {
    const h = await ready()
    const st = await h.service.status("a")
    expect(st.canSchedule).toBe(false)
    expect(st.installsTonight).toBe("automatic")
  })

  it("[UPD-AC-40] a schedule of 1.7.0 does not start 1.8.0", async () => {
    const h = await ready({}, "2026-12-10T15:00:00")
    await h.service.setAuto(false)
    await h.service.scheduleTonight()
    await h.store.recordRead(new Date(h.clock.t), file({ latest: "1.8.0" }))
    await h.service.planAuto()
    const st = await h.service.status("a")
    expect(st.installsTonight).toBeNull()
    expect(st.canSchedule).toBe(true)
    await h.advance(2 * 24 * HOUR)
    expect(h.runner.started).toEqual([])
  })

  it("[UPD-AC-40] a scheduled update of 1.7.0 that failed is not tried again", async () => {
    const h = await ready({}, "2026-12-10T15:00:00")
    await h.service.setAuto(false)
    await h.service.scheduleTonight()
    await h.advance(12 * HOUR)
    expect(h.runner.started.length).toBe(1)
    // The update fails; the backend starts again on the old version.
    h.runner.status = {
      step: "failed",
      version: "1.7.0",
      from: "1.6.0",
      at: new Date(h.clock.t + MINUTE).toISOString(),
      message: "x",
      log: "",
    }
    h.clock.t += 2 * MINUTE
    const h2 = harness({ store: h.store, runner: h.runner as any, now: () => new Date(h.clock.t) })
    await h2.service.start()
    expect(h.store.doc.failedAutoVersion).toBe("1.7.0")
    await h2.advance(3 * 24 * HOUR)
    expect(h.runner.started.length).toBe(1)
  })

  it("Schedule for later with nothing newer, or while an update runs, is refused", async () => {
    const h = harness()
    await expect(h.service.scheduleTonight()).rejects.toMatchObject({ code: "NO_UPDATE" })
    await h.service.checkNow()
    h.runner.isRunning = true
    await expect(h.service.scheduleTonight()).rejects.toMatchObject({ code: "UPDATE_RUNNING" })
    h.runner.canRun = false
    await expect(h.service.scheduleTonight()).rejects.toMatchObject({ code: "UNAVAILABLE" })
  })

  it("[UPD-AC-14] off by switch or TEROS_AUTOUPDATE=false: nothing starts; a locked switch cannot be saved", async () => {
    const h = await ready({ env: { TEROS_AUTOUPDATE: "false" } })
    await h.advance(2 * 24 * HOUR)
    expect(h.runner.started).toEqual([])
    await expect(h.service.setAuto(true)).rejects.toMatchObject({ code: "NOT_EDITABLE" })

    const h2 = await ready()
    await h2.service.setAuto(false)
    await h2.advance(2 * 24 * HOUR)
    expect(h2.runner.started).toEqual([])
    expect((await h2.service.status("a")).auto).toEqual({
      enabled: false,
      source: "setup",
      locked: false,
    })
    await expect(h2.service.setAuto("yes")).rejects.toMatchObject({ code: "INVALID_INPUT" })
  })

  it("[UPD-AC-16] Developer Mode with local work: no automatic update starts and the row says why", async () => {
    const h = await ready({}, "2026-12-11T02:59:00")
    h.runner.work = { blocked: true, message: "Update stopped: the source copy has local work" }
    await h.advance(2 * HOUR)
    expect(h.runner.started).toEqual([])
    expect((await h.service.status("a")).blockedByLocalWork).toContain("local work")
  })
})

// ── running an update ───────────────────────────────────────────────────────

describe("running an update", () => {
  it("[UPD-AC-17] Update now installs the latest of the last read", async () => {
    const h = harness()
    await h.service.checkNow()
    await h.service.updateNow()
    expect(h.runner.started).toEqual([{ target: "1.7.0", installUrl: undefined }])
    expect(h.store.doc.lastStarted).toMatchObject({ version: "1.7.0", automatic: false })
  })

  it("Update now with nothing newer, or on an install the runner cannot update, is refused", async () => {
    const h = harness()
    await expect(h.service.updateNow()).rejects.toMatchObject({ code: "NO_UPDATE" })
    h.runner.canRun = false
    await expect(h.service.updateNow()).rejects.toMatchObject({ code: "UNAVAILABLE" })
  })

  it("[UPD-AC-18] a second Update now while one runs answers that one is running, with its step", async () => {
    const h = harness()
    await h.service.checkNow()
    h.runner.isRunning = true
    h.runner.status = {
      step: "downloading",
      version: "1.7.0",
      from: "1.6.0",
      at: "",
      message: "",
      log: "",
    }
    const err = await h.service.updateNow().catch((e) => e)
    expect(err).toBeInstanceOf(UpdateError)
    expect(err.code).toBe("UPDATE_RUNNING")
    expect(err.message).toContain("downloading")
    expect((await h.service.status("a")).inProgress).toEqual({
      step: "downloading",
      version: "1.7.0",
    })
  })

  it("[UPD-AC-19] after the restart each admin sees the result once, until they acknowledge it", async () => {
    const h = harness()
    await h.store.recordStarted({
      version: "1.7.0",
      from: "1.6.0",
      automatic: false,
      at: new Date(h.clock.t - 5 * MINUTE),
    })
    h.runner.status = {
      step: "done",
      version: "1.7.0",
      from: "1.6.0",
      at: new Date(h.clock.t - MINUTE).toISOString(),
      message: "",
      log: "/l",
    }
    expect((await h.service.status("a")).showResult).toBe(true)
    await h.service.ackResult("a")
    expect((await h.service.status("a")).showResult).toBe(false)
    expect((await h.service.status("b")).showResult).toBe(true)
    h.runner.status = {
      ...h.runner.status,
      step: "failed",
      message: "Could not download the images",
      at: new Date(h.clock.t + MINUTE).toISOString(),
    }
    const st = await h.service.status("a")
    expect(st.showResult).toBe(true)
    expect(st.lastUpdate).toMatchObject({
      step: "failed",
      message: "Could not download the images",
      log: "/l",
    })
  })
})

// ── the updater container ───────────────────────────────────────────────────

describe("the updater container", () => {
  function runner(over: Partial<ConstructorParameters<typeof UpdateRunner>[0]> = {}) {
    const calls: string[][] = []
    const exec: Exec = async (cmd, args) => {
      calls.push([cmd, ...args])
      return { code: 0, stdout: "", stderr: "" }
    }
    const r = new UpdateRunner({
      installDir: "/home/user/.teros",
      installName: "teros",
      runningVersion: "1.6.0",
      exec,
      owner: (p) =>
        p === "/var/run/docker.sock" ? { uid: 0, gid: 988 } : { uid: 1000, gid: 1000 },
      readFile: () => null,
      ...over,
    })
    return { r, calls }
  }

  it("[UPD-AC-17] fixed arguments: outside Compose, removed when it ends, the install at its host path, run as its owner", async () => {
    const { r, calls } = runner()
    await r.start("1.7.0")
    const run = calls.find((c) => c[1] === "run")!
    expect(run).toEqual([
      "docker",
      "run",
      "-d",
      "--rm",
      "--name",
      "teros-updater",
      "--label",
      "ai.teros.role=updater",
      "--network",
      "host",
      "--user",
      "1000:1000",
      "--group-add",
      "988",
      "-v",
      "/var/run/docker.sock:/var/run/docker.sock",
      "-v",
      "/home/user/.teros:/home/user/.teros",
      "-e",
      "HOME=/home/user",
      "-e",
      "TEROS_VERSION=1.7.0",
      "ghcr.io/teros-hq/teros-updater:1.6.0",
    ])
    expect(run.join(" ")).not.toContain("com.docker.compose")
  })

  it("[UPD-AC-41] the update container shares the host's network, so the installer reaches the backend on localhost", async () => {
    const { r, calls } = runner()
    await r.start("1.7.0")
    const run = calls.find((c) => c[1] === "run") ?? []
    const at = run.indexOf("--network")
    expect(at).toBeGreaterThan(-1)
    expect(run[at + 1]).toBe("host")
    expect(run.join(" ")).not.toContain("TEROS_UPDATE_FROM_APP")
  })

  it("[UPD-AC-31] a test installer address reaches the container as TEROS_INSTALL_URL", async () => {
    const { r, calls } = runner()
    await r.start("1.7.0", "http://fake/install.sh")
    expect(calls.find((c) => c[1] === "run")).toContain("TEROS_INSTALL_URL=http://fake/install.sh")
  })

  it("an install folder owned by root (Docker Desktop) runs the updater as root", async () => {
    const { r, calls } = runner({ owner: () => ({ uid: 0, gid: 0 }) })
    await r.start("1.7.0")
    expect(calls.find((c) => c[1] === "run")).not.toContain("--user")
  })

  it("[UPD-AC-17] a target that is not x.y.z never reaches docker", async () => {
    const { r, calls } = runner()
    for (const bad of ["1.7.0; rm -rf /", "1.7.0-rc.1", "--privileged", ""]) {
      await expect(r.start(bad)).rejects.toThrow()
    }
    expect(calls.filter((c) => c[1] === "run")).toEqual([])
  })

  it("without the install folder or a readable version the install cannot be updated from inside", () => {
    expect(runner({ installDir: null }).r.available()).toBe(false)
    expect(runner({ installDir: "relative/.teros" }).r.available()).toBe(false)
    expect(runner({ runningVersion: null }).r.available()).toBe(false)
    expect(runner({ installName: "Bad Name" }).r.available()).toBe(false)
    expect(runner().r.available()).toBe(true)
  })

  it("[UPD-AC-19] reads the status file; anything else is no status", () => {
    const text = JSON.stringify({
      schemaVersion: 1,
      step: "restarting",
      version: "1.7.0",
      from: "1.6.0",
      at: "x",
      message: "",
      log: "/l",
    })
    const { r } = runner({
      readFile: (p) => (p === "/home/user/.teros/data/update/status.json" ? text : null),
    })
    expect(r.readStatus()).toMatchObject({ step: "restarting", version: "1.7.0" })
    expect(runner({ readFile: () => "{nope" }).r.readStatus()).toBeNull()
    expect(runner({ readFile: () => '{"step":"exploded"}' }).r.readStatus()).toBeNull()
  })

  it("[UPD-AC-16] local work: exit 3 of check-local-work blocks, with its message", async () => {
    const exec: Exec = async (_c, args) =>
      args.includes("check-local-work")
        ? { code: 3, stdout: "Update stopped: local work\n", stderr: "" }
        : { code: 0, stdout: "", stderr: "" }
    expect(await runner({ exec }).r.localWork()).toEqual({
      blocked: true,
      message: "Update stopped: local work",
    })
    const clean: Exec = async () => ({ code: 0, stdout: "", stderr: "" })
    expect(await runner({ exec: clean }).r.localWork()).toEqual({ blocked: false, message: "" })
  })

  it("[UPD-AC-18] running() asks Docker for a running container of that exact name", async () => {
    const calls: string[][] = []
    const exec: Exec = async (cmd, args) => {
      calls.push([cmd, ...args])
      return { code: 0, stdout: "abc\n", stderr: "" }
    }
    expect(await runner({ exec }).r.running()).toBe(true)
    expect(calls[0]).toEqual([
      "docker",
      "ps",
      "-q",
      "--filter",
      "name=^teros-updater$",
      "--filter",
      "status=running",
    ])
  })
})

// ── the updates.* actions ───────────────────────────────────────────────────

describe("the updates.* actions", () => {
  function domain(role: string | undefined, cloud = false) {
    const handlers = new Map<string, (ctx: any, data: unknown) => Promise<unknown>>()
    const calls: string[] = []
    const svc = {
      status: async () => (calls.push("status"), { ok: true }),
      checkNow: async () => void calls.push("checkNow"),
      updateNow: async (...args: unknown[]) => void calls.push(`updateNow(${args.length})`),
      scheduleTonight: async (...args: unknown[]) =>
        void calls.push(`scheduleTonight(${args.length})`),
      cancelSchedule: async () => void calls.push("cancelSchedule"),
      setAuto: async () => void calls.push("setAuto"),
      dismiss: async () => void calls.push("dismiss"),
      ackResult: async () => void calls.push("ackResult"),
    }
    register({ register: (a: string, h: any) => handlers.set(a, h) } as any, {
      db: {} as any,
      userService: { getByUserId: async () => (role ? ({ role } as any) : null) },
      updates: () => svc as any,
      isCloud: () => cloud,
    })
    return { handlers, calls }
  }

  it("[UPD-AC-4] on cloud every action answers NOT_AVAILABLE_IN_EDITION before reading anything", async () => {
    const { handlers, calls } = domain("super", true)
    for (const [, h] of handlers)
      await expect(h({ userId: "u" }, {})).rejects.toMatchObject({
        code: "NOT_AVAILABLE_IN_EDITION",
      })
    expect(calls).toEqual([])
  })

  it("[UPD-AC-10] a user who is not a system admin gets FORBIDDEN from every action; admin and super get through", async () => {
    for (const role of ["user", undefined]) {
      const { handlers, calls } = domain(role)
      expect(handlers.size).toBe(8)
      for (const [, h] of handlers)
        await expect(h({ userId: "u" }, {})).rejects.toMatchObject({ code: "FORBIDDEN" })
      expect(calls).toEqual([])
    }
    for (const role of ["admin", "super"]) {
      const { handlers } = domain(role)
      await expect(handlers.get("updates.status")!({ userId: "u" }, {})).resolves.toEqual({
        ok: true,
      })
    }
  })

  it("[UPD-AC-17] Update now passes nothing of the request to the service", async () => {
    const { handlers, calls } = domain("super")
    await handlers.get("updates.update-now")!(
      { userId: "u" },
      { version: "9.9.9", url: "https://evil.example" },
    )
    expect(calls).toContain("updateNow(0)")
  })

  it("[UPD-AC-40] Schedule for later passes nothing of the request to the service", async () => {
    const { handlers, calls } = domain("super")
    await handlers.get("updates.schedule")!({ userId: "u" }, { version: "9.9.9" })
    expect(calls).toContain("scheduleTonight(0)")
    await handlers.get("updates.cancel-schedule")!({ userId: "u" }, {})
    expect(calls).toContain("cancelSchedule")
  })
})

describe("test addresses", () => {
  it("[UPD-AC-31] TEROS_UPDATE_URL and TEROS_INSTALL_URL replace the get.teros.ai addresses; empty or unset keeps them", async () => {
    expect(updateAddresses({})).toEqual({ manifestUrl: undefined, installUrl: undefined })
    expect(updateAddresses({ TEROS_UPDATE_URL: " ", TEROS_INSTALL_URL: "" })).toEqual({
      manifestUrl: undefined,
      installUrl: undefined,
    })
    const a = updateAddresses({
      TEROS_UPDATE_URL: "http://fake/manifest",
      TEROS_INSTALL_URL: "http://fake/install.sh",
    })
    expect(a).toEqual({
      manifestUrl: "http://fake/manifest",
      installUrl: "http://fake/install.sh",
    })
    const h = harness(a)
    await h.service.checkNow()
    expect(h.requests[0].url).toBe("http://fake/manifest")
    await h.service.updateNow()
    expect(h.runner.started).toEqual([{ target: "1.7.0", installUrl: "http://fake/install.sh" }])
  })
})

describe("the running version", () => {
  it("[UPD-AC-9] is read from the root package.json of a pnpm workspace (no workspaces field), as in the images", () => {
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync } =
      require("node:fs") as typeof import("node:fs")
    const { join } = require("node:path") as typeof import("node:path")
    const root = mkdtempSync(join(require("node:os").tmpdir(), "teros-version-"))
    try {
      writeFileSync(
        join(root, "package.json"),
        JSON.stringify({ name: "teros", version: "1.6.0", private: true }),
      )
      const deep = join(root, "packages", "backend", "dist", "services", "telemetry")
      mkdirSync(deep, { recursive: true })
      writeFileSync(
        join(root, "packages", "backend", "package.json"),
        JSON.stringify({ name: "@teros/backend", version: "0.0.1" }),
      )
      expect(readTerosVersion(deep)).toBe("1.6.0")
      writeFileSync(
        join(root, "package.json"),
        JSON.stringify({ name: "something-else", version: "9.9.9" }),
      )
      expect(readTerosVersion(deep)).toBeNull()
      writeFileSync(
        join(root, "package.json"),
        JSON.stringify({ name: "x", version: "1.4.0", workspaces: ["packages/*"] }),
      )
      expect(readTerosVersion(deep)).toBe("1.4.0")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe("the public documentation", () => {
  it("[UPD-AC-28] the README's Updates section names the variables, the interval, the request and the address get.teros.ai sees", () => {
    const { readFileSync } = require("node:fs") as typeof import("node:fs")
    const { join } = require("node:path") as typeof import("node:path")
    const readme = readFileSync(join(__dirname, "..", "..", "..", "..", "README.md"), "utf8")
    const section = readme.split("\n## Updates\n")[1]?.split("\n## ")[0] ?? ""
    for (const needle of [
      "TEROS_UPDATE_CHECK=false",
      "TEROS_AUTOUPDATE=false",
      "every 72 hours",
      "get.teros.ai/manifest.json",
      "User-Agent",
      "IP address",
      "system admins",
    ]) {
      expect(section).toContain(needle)
    }
  })
})
