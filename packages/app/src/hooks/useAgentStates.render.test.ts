import { renderHook } from "@testing-library/react"
import { afterEach, describe, expect, it } from "vitest"
import { useChatStore } from "../store/chatStore"
import { agentStateKey, agentStateRank, useAgentStates } from "./useAgentStates"

describe("useAgentStates — one live state per agent, from its channels", () => {
  afterEach(() => useChatStore.setState({ channels: {} } as never))

  it("a waiting channel is 'needs', a typing one 'working', and needs wins over working", () => {
    useChatStore.setState({
      channels: {
        a1: { channelId: "a1", agentId: "iria", isTyping: true },
        a2: { channelId: "a2", agentId: "iria", externalActionRequested: true },
        b1: { channelId: "b1", agentId: "kai", isTyping: true },
        c1: { channelId: "c1", agentId: "nira" },
        d1: { channelId: "d1", isTyping: true },
      },
    } as never)
    const { result } = renderHook(() => useAgentStates())
    expect(result.current.get("iria")).toBe("needs")
    expect(result.current.get("kai")).toBe("working")
    expect(result.current.get("nira")).toBeUndefined()
    expect(result.current.size).toBe(2)
  })

  it("ranks most urgent first and names no word for idle", () => {
    expect(agentStateRank("needs")).toBeLessThan(agentStateRank("working"))
    expect(agentStateRank("working")).toBeLessThan(agentStateRank("idle"))
    expect(agentStateKey("idle")).toBeNull()
    expect(agentStateKey("needs")).toBe("agentState.needsYou")
  })
})
