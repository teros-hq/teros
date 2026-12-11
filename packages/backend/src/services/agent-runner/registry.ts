import type { AgentRunner } from "./types"

/**
 * Maps `agents.runner` to the implementation injected at bootstrap.
 * Autoplay does not branch on a runner id.
 *
 * @spec CCR-REQ-10
 */
export class AgentRunnerRegistry {
  private readonly byId = new Map<string, AgentRunner>()

  /** @spec CCR-REQ-10 */
  register(runner: AgentRunner): void {
    if (this.byId.has(runner.id)) {
      throw new Error(`Agent runner "${runner.id}" is already registered`)
    }
    this.byId.set(runner.id, runner)
  }

  get(id: string): AgentRunner | undefined {
    return this.byId.get(id)
  }

  /**
   * The runner for an agent document, or null when the agent has no runner
   * or that id was not registered.
   */
  forAgent(agent: { runner?: string | null } | null | undefined): AgentRunner | null {
    const id = agent?.runner
    if (typeof id !== "string" || id.length === 0) return null
    return this.byId.get(id) ?? null
  }

  /** True when any registered runner currently holds the task. */
  holds(workspaceId: string, nodeId: string): boolean {
    for (const runner of this.byId.values()) {
      if (runner.holds(workspaceId, nodeId)) return true
    }
    return false
  }

  /** True when any registered runner is watching the task. */
  hasWatch(nodeId: string): boolean {
    for (const runner of this.byId.values()) {
      if (runner.hasWatch(nodeId)) return true
    }
    return false
  }
}
