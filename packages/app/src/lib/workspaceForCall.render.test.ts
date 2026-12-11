import { describe, expect, it } from "vitest"
import { workspaceForCall } from "./workspaceForCall"

describe("workspaceForCall", () => {
  it("[CHATWS-AC-2] a missing workspace is not sent as an empty string", () => {
    expect(workspaceForCall(undefined, undefined)).toBeNull()
    expect(workspaceForCall(null, null)).toBeNull()
    expect(workspaceForCall("  ", "")).toBeNull()
    expect(workspaceForCall(undefined, "  ws_1  ")).toBe("ws_1")
    expect(workspaceForCall("ws_explicit", "ws_active")).toBe("ws_explicit")
  })
})
