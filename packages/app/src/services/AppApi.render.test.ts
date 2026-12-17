import { describe, expect, it } from "vitest"
import { AppApi } from "./AppApi"

describe("AppApi", () => {
  it("[AINS-AC-4] saving an app's instructions sends no name", async () => {
    const calls: unknown[][] = []
    const transport = {
      request: async (...args: unknown[]) => {
        calls.push(args)
        return {}
      },
      on: () => {},
    }
    await new AppApi(transport as never).updateAppInstructions("app_1", "Only read.")
    expect(calls).toEqual([["app.rename", { appId: "app_1", context: "Only read." }]])
  })
})
