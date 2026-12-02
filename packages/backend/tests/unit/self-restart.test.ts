import { describe, expect, it } from "bun:test"
import { RESTART_DELAY_MS, scheduleSelfRestart } from "../../src/lib/self-restart"

describe("scheduleSelfRestart", () => {
  it("answers at once and kills the process only after the delay", () => {
    const calls: string[] = []
    let scheduled: { fn: () => void; ms: number } | null = null
    const result = scheduleSelfRestart({
      kill: () => calls.push("kill"),
      schedule: (fn, ms) => {
        scheduled = { fn, ms }
      },
    })
    expect(result.delayMs).toBe(RESTART_DELAY_MS)
    expect(calls).toEqual([])
    expect(scheduled?.ms).toBe(10_000)
    scheduled?.fn()
    expect(calls).toEqual(["kill"])
  })
})
