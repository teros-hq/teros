import { afterEach, describe, expect, it, mock } from "bun:test"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { recordReloadRequest } from "../../src/services/devmode/state"
import { takeWayBackNotice } from "../../src/services/devmode/way-back-notice"
import { ResumeService } from "../../src/services/resume-service"

const GOOD = "b".repeat(40)
const CHANNEL = "ch_reloaded"

function devmodeEnv(): NodeJS.ProcessEnv {
  return { TEROS_DEVMODE: "1", DEVMODE_STATE_DIR: mkdtempSync(join(tmpdir(), "devmode-notice-")) }
}

function writeRollback(env: NodeJS.ProcessEnv, at: string, extra: Record<string, unknown> = {}) {
  writeFileSync(
    join(env.DEVMODE_STATE_DIR as string, "last-rollback.json"),
    JSON.stringify({
      at,
      failedBranch: `teros-failed/${at}`,
      restoredTo: GOOD,
      logTail: ["SyntaxError: Unexpected token ';'", "[devmode] start failed"],
      ...extra,
    }),
  )
}

describe("takeWayBackNotice", () => {
  it("[DEVM-AC-9] tells the conversation that asked for the reload: branch and log lines, once", () => {
    const env = devmodeEnv()
    recordReloadRequest(CHANNEL, env, new Date("2026-11-30T14:36:00.500Z"))
    writeRollback(env, "20261130T143613Z")

    const notice = takeWayBackNotice(CHANNEL, env)
    expect(notice).toContain("teros-failed/20261130T143613Z")
    expect(notice).toContain(GOOD.slice(0, 12))
    expect(notice).toContain("SyntaxError: Unexpected token ';'")
    expect(takeWayBackNotice(CHANNEL, env)).toBeNull()
  })

  it("says nothing to another conversation", () => {
    const env = devmodeEnv()
    recordReloadRequest(CHANNEL, env, new Date("2026-11-30T14:36:00Z"))
    writeRollback(env, "20261130T143613Z")
    expect(takeWayBackNotice("ch_other", env)).toBeNull()
  })

  it("says nothing about a way back older than the reload request", () => {
    const env = devmodeEnv()
    recordReloadRequest(CHANNEL, env, new Date("2026-11-30T15:00:00Z"))
    writeRollback(env, "20261130T143613Z")
    expect(takeWayBackNotice(CHANNEL, env)).toBeNull()
  })

  it("says nothing when the way back could not save the change (no branch)", () => {
    const env = devmodeEnv()
    recordReloadRequest(CHANNEL, env, new Date("2026-11-30T14:36:00Z"))
    writeFileSync(
      join(env.DEVMODE_STATE_DIR as string, "last-rollback.json"),
      JSON.stringify({ at: "20261130T143613Z", error: "could not save" }),
    )
    expect(takeWayBackNotice(CHANNEL, env)).toBeNull()
  })

  it("records nothing and says nothing with Developer Mode off", () => {
    const dir = mkdtempSync(join(tmpdir(), "devmode-off-"))
    recordReloadRequest(CHANNEL, { DEVMODE_STATE_DIR: dir })
    expect(() => readFileSync(join(dir, "reload-request.json"))).toThrow()
    expect(takeWayBackNotice(CHANNEL, { DEVMODE_STATE_DIR: dir })).toBeNull()
  })
})

describe("ResumeService with Developer Mode", () => {
  const saved = { mode: process.env.TEROS_DEVMODE, dir: process.env.DEVMODE_STATE_DIR }
  afterEach(() => {
    process.env.TEROS_DEVMODE = saved.mode
    process.env.DEVMODE_STATE_DIR = saved.dir
    if (saved.mode === undefined) delete process.env.TEROS_DEVMODE
    if (saved.dir === undefined) delete process.env.DEVMODE_STATE_DIR
  })

  it("[DEVM-AC-9] the resume of the conversation that asked for the reload carries the way-back notice", async () => {
    const env = devmodeEnv()
    process.env.TEROS_DEVMODE = env.TEROS_DEVMODE
    process.env.DEVMODE_STATE_DIR = env.DEVMODE_STATE_DIR
    recordReloadRequest(CHANNEL, env, new Date("2026-11-30T14:36:00Z"))
    writeRollback(env, "20261130T143613Z")

    const channels = {
      find: mock(() => ({
        toArray: async () => [
          { channelId: CHANNEL, running: true, runningAt: new Date().toISOString() },
        ],
      })),
      findOne: mock(async () => ({ running: true })),
      updateOne: mock(async () => ({})),
      updateMany: mock(async () => ({ modifiedCount: 0 })),
    }
    const db = { collection: () => channels } as any
    const handleScheduledEvent = mock(async () => ({ success: true }))
    const svc = new ResumeService(db, { handleScheduledEvent } as any, {} as any, null)

    await svc.checkAndResumeConversations()

    const [event] = handleScheduledEvent.mock.calls[0] as any[]
    expect(event.eventType).toBe("system_resume")
    expect(event.message).toContain("The backend was restarted")
    expect(event.message).toContain("teros-failed/20261130T143613Z")
  })

  it("[DEVM-AC-9] a way back that outlasts the zombie threshold still resumes that conversation with the notice; others stay zombies", async () => {
    const env = devmodeEnv()
    process.env.TEROS_DEVMODE = env.TEROS_DEVMODE
    process.env.DEVMODE_STATE_DIR = env.DEVMODE_STATE_DIR
    recordReloadRequest(CHANNEL, env, new Date("2026-11-30T14:36:00Z"))
    writeRollback(env, "20261130T143613Z")
    const nineMinutesAgo = new Date(Date.now() - 9 * 60_000).toISOString()

    const updates: any[] = []
    const channels = {
      find: mock(() => ({
        toArray: async () => [
          { channelId: CHANNEL, running: true, runningAt: nineMinutesAgo },
          { channelId: "ch_other", running: true, runningAt: nineMinutesAgo },
        ],
      })),
      findOne: mock(async () => ({ running: true })),
      updateOne: mock(async (filter: any, update: any) => {
        updates.push([filter, update])
        return {}
      }),
      updateMany: mock(async () => ({ modifiedCount: 0 })),
    }
    const db = { collection: () => channels } as any
    const handleScheduledEvent = mock(async () => ({ success: true }))
    const svc = new ResumeService(db, { handleScheduledEvent } as any, {} as any, null)

    await svc.checkAndResumeConversations()

    const events = handleScheduledEvent.mock.calls.map((c: any[]) => c[0])
    expect(events.map((e: any) => e.channelId)).toEqual([CHANNEL])
    expect(events[0].message).toContain("teros-failed/20261130T143613Z")
    expect(updates.some(([f]) => f.channelId === "ch_other")).toBe(true)
  })
})
