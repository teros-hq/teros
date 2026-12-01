import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Transport } from "../../transport/types"
import { PersistedDriver, SAVE_WAIT_MS } from "./PersistedDriver"

const WS = "ws_layout_test"
const KEY = "workspace-layout"

interface Sent {
  at: number
  layout: string
}

let sent: Sent[]
let start: number
let driver: PersistedDriver
let removeLeave: () => void

beforeEach(() => {
  vi.useFakeTimers()
  start = Date.now()
  sent = []
  const transport = {
    request: vi.fn(async (method: string, params: { state: Record<string, string> }) => {
      if (method === "desktop-state.save")
        sent.push({ at: Date.now() - start, layout: params.state[KEY] })
      return {}
    }),
  } as unknown as Transport
  driver = new PersistedDriver(
    () => transport,
    () => WS,
  )
  removeLeave = driver.flushOnLeave(window, document)
})

afterEach(() => {
  removeLeave()
  vi.useRealTimers()
})

function setHidden(hidden: boolean) {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (hidden ? "hidden" : "visible"),
  })
}

describe("window layout persistence: one capped wait", () => {
  it("[LAYOUT-AC-1] changes every 300 ms for 3 s are saved within 1 s of the first change, latest layout each time", async () => {
    let latest = ""
    for (let t = 0; t <= 3000; t += 300) {
      latest = `layout@${t}`
      await driver.setItem(KEY, latest)
      await vi.advanceTimersByTimeAsync(300)
    }
    expect(sent.length).toBeGreaterThan(0)
    expect(sent[0].at).toBeLessThanOrEqual(SAVE_WAIT_MS)
    // The first save carries the last change made before it was sent (t = 900).
    expect(sent[0].layout).toBe("layout@900")
    await vi.advanceTimersByTimeAsync(SAVE_WAIT_MS)
    expect(sent[sent.length - 1].layout).toBe(latest)
    // Each save carries the last change made before it was sent.
    for (const s of sent) {
      const lastBefore = Math.floor(s.at / 300) * 300
      expect(s.layout).toBe(`layout@${Math.min(lastBefore, 3000)}`)
    }
  })

  it("[LAYOUT-AC-1] a single change is saved once, at 1 s and not before", async () => {
    await driver.setItem(KEY, "only")
    await vi.advanceTimersByTimeAsync(SAVE_WAIT_MS - 1)
    expect(sent).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(sent).toEqual([{ at: SAVE_WAIT_MS, layout: "only" }])
    await vi.advanceTimersByTimeAsync(5 * SAVE_WAIT_MS)
    expect(sent).toHaveLength(1)
  })
})

describe("window layout persistence: save on leave", () => {
  it("[LAYOUT-AC-2] pagehide with a pending save sends the latest layout at once, and only once", async () => {
    await driver.setItem(KEY, "B-opening")
    await vi.advanceTimersByTimeAsync(200)
    await driver.setItem(KEY, "B")
    window.dispatchEvent(new Event("pagehide"))
    expect(sent).toEqual([{ at: 200, layout: "B" }])
    await vi.advanceTimersByTimeAsync(5 * SAVE_WAIT_MS)
    expect(sent).toHaveLength(1)
  })

  it("[LAYOUT-AC-2] visibilitychange to hidden with a pending save sends it at once", async () => {
    await driver.setItem(KEY, "B")
    setHidden(false)
    document.dispatchEvent(new Event("visibilitychange"))
    expect(sent).toEqual([])
    setHidden(true)
    document.dispatchEvent(new Event("visibilitychange"))
    expect(sent).toEqual([{ at: 0, layout: "B" }])
    await vi.advanceTimersByTimeAsync(5 * SAVE_WAIT_MS)
    expect(sent).toHaveLength(1)
    setHidden(false)
  })

  it("[LAYOUT-AC-2] leaving with nothing pending sends nothing", async () => {
    window.dispatchEvent(new Event("pagehide"))
    setHidden(true)
    document.dispatchEvent(new Event("visibilitychange"))
    setHidden(false)
    expect(sent).toEqual([])

    await driver.setItem(KEY, "saved")
    await vi.advanceTimersByTimeAsync(SAVE_WAIT_MS)
    expect(sent).toHaveLength(1)
    window.dispatchEvent(new Event("pagehide"))
    expect(sent).toHaveLength(1)
  })
})
