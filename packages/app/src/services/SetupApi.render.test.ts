import { describe, expect, it } from "vitest"
import { SetupApi } from "./SetupApi"

describe("SetupApi", () => {
  it("waits for a slow service test longer than the backend's 30 s embeddings check", async () => {
    const calls: Array<{ action: string; timeout?: number }> = []
    const transport = {
      request: async (action: string, _payload?: unknown, options?: { timeout?: number }) => {
        calls.push({ action, timeout: options?.timeout })
        return {} as never
      },
    }
    const api = new SetupApi(transport as never)
    await api.test("memory", {})
    await api.save("memory", {})
    await api.status()
    expect(calls.find((c) => c.action === "setup.test")?.timeout).toBeGreaterThan(30_000)
    expect(calls.find((c) => c.action === "setup.save")?.timeout).toBeGreaterThanOrEqual(30_000)
    expect(calls.find((c) => c.action === "setup.status")?.timeout).toBeGreaterThanOrEqual(30_000)
  })
})
