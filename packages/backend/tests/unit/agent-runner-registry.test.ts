import { describe, expect, it } from "bun:test"
import { AgentRunnerRegistry } from "../../src/services/agent-runner"
import type { AgentRunner } from "../../src/services/agent-runner"
import { CLAUDE_CODE_RUNNER_ID, isAgentRunnerId } from "@teros/shared"

function fake(id: string, holds = false, watching = false): AgentRunner {
  return {
    id,
    credentialProviderTypes: ["anthropic"],
    results: { kind: "tasks-mcp", tokenScope: "tasks:run" },
    startTask: async (_ws, node) => node,
    startReview: async (_ws, node) => node,
    stop: async () => {},
    resume: async () => ({ sessionRef: "term", resumed: false }),
    holds: () => holds,
    hasWatch: () => watching,
  }
}

describe("agent runner registry", () => {
  it("[CCR-AC-10] resolves a registered id and no other; holds and hasWatch are the disjunction; a second register throws", () => {
    const registry = new AgentRunnerRegistry()
    const runner = fake(CLAUDE_CODE_RUNNER_ID, true, false)
    registry.register(runner)
    expect(registry.forAgent({ runner: CLAUDE_CODE_RUNNER_ID })).toBe(runner)
    expect(registry.forAgent({ runner: "grok-bot" })).toBeNull()
    expect(registry.forAgent(null)).toBeNull()
    expect(registry.forAgent({})).toBeNull()
    expect(registry.holds("ws", "n1")).toBe(true)
    expect(registry.hasWatch("n1")).toBe(false)
    expect(() => registry.register(fake(CLAUDE_CODE_RUNNER_ID))).toThrow(/already registered/)
    expect(isAgentRunnerId(CLAUDE_CODE_RUNNER_ID)).toBe(true)
    expect(isAgentRunnerId("grok-bot")).toBe(false)
  })

  it("[CCR-AC-10] holds is true when any registered runner holds the task", () => {
    const registry = new AgentRunnerRegistry()
    registry.register(fake("one", false))
    registry.register(fake("two", true))
    expect(registry.holds("ws", "n")).toBe(true)
    expect(registry.hasWatch("n")).toBe(false)
  })
})
