import { describe, expect, it } from "bun:test"
import { actingAgentOf, ToolExecutorCache } from "../../src/services/tool-executor-cache"

function fakeExecutor(name: string, opts: { failRefresh?: boolean } = {}) {
  return {
    name,
    refreshes: 0,
    async refresh() {
      this.refreshes++
      if (opts.failRefresh) throw new Error("db down")
    },
  }
}

describe("an agent acting in a conversation first created for another agent", () => {
  it("[TOM-AC-23] gets its own tools: the executor is per conversation and per agent", async () => {
    const cache = new ToolExecutorCache<ReturnType<typeof fakeExecutor>>(60_000)
    const ada = fakeExecutor("ada")
    cache.set("ch_task", "agent_ada", ada)
    expect(await cache.fresh("ch_task", "agent_reviewer")).toBeNull()
    const reviewer = fakeExecutor("reviewer")
    cache.set("ch_task", "agent_reviewer", reviewer)
    expect((await cache.fresh("ch_task", "agent_reviewer"))?.name).toBe("reviewer")
    expect((await cache.fresh("ch_task", "agent_ada"))?.name).toBe("ada")
  })

  it("[TOM-AC-23] a tool call restored later runs as the agent that made it, not the conversation's first agent", () => {
    expect(actingAgentOf({ sender: { type: "agent", id: "agent_reviewer" } }, "agent_ada")).toBe("agent_reviewer")
    expect(actingAgentOf({ sender: { type: "user", id: "user_dev" } }, "agent_ada")).toBe("agent_ada")
    expect(actingAgentOf(null, "agent_ada")).toBe("agent_ada")
  })
})

describe("an access change reaches the agent's next turn in any conversation", () => {
  it("[TOM-AC-23] a cached executor re-reads the agent's apps before every turn it is reused for", async () => {
    const cache = new ToolExecutorCache<ReturnType<typeof fakeExecutor>>(60_000)
    const ex = fakeExecutor("reviewer")
    cache.set("ch_task", "agent_reviewer", ex)
    await cache.fresh("ch_task", "agent_reviewer")
    await cache.fresh("ch_task", "agent_reviewer")
    expect(ex.refreshes).toBe(2)
  })

  it("[TOM-AC-23] an expired executor or one that cannot refresh is dropped and rebuilt", async () => {
    let clock = 0
    const cache = new ToolExecutorCache<ReturnType<typeof fakeExecutor>>(1_000, () => clock)
    cache.set("ch_a", "agent_x", fakeExecutor("old"))
    clock = 2_000
    expect(await cache.fresh("ch_a", "agent_x")).toBeNull()
    cache.set("ch_b", "agent_x", fakeExecutor("broken", { failRefresh: true }))
    expect(await cache.fresh("ch_b", "agent_x")).toBeNull()
    expect(cache.forAgent("agent_x")).toEqual([])
  })

  it("[TOM-AC-23] every conversation of an agent is found when its access changes", () => {
    const cache = new ToolExecutorCache<ReturnType<typeof fakeExecutor>>(60_000)
    cache.set("ch_1", "agent_x", fakeExecutor("one"))
    cache.set("ch_2", "agent_x", fakeExecutor("two"))
    cache.set("ch_1", "agent_y", fakeExecutor("other"))
    expect(cache.forAgent("agent_x").map((e) => e.executor.name).sort()).toEqual(["one", "two"])
  })
})
