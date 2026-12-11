import type { TodoNode } from "../../mca-actions/todo"

/**
 * An external agent runner. Autoplay and the To Do actions talk only to this
 * interface, looked up by `agents.runner` through {@link AgentRunnerRegistry}.
 *
 * The interface names no host, no CLI config file, and no provider environment
 * variable. Those belong to an implementation.
 *
 * @spec CCR-REQ-10
 */

/** How a runner reports task results. Every runner uses the tasks MCP endpoint. */
export interface AgentRunnerResults {
  kind: "tasks-mcp"
  /** Scope minted on the session token. */
  tokenScope: "tasks:run"
}

/** One task a runner works, reviews, resumes or stops. */
export interface AgentRunnerTask {
  workspaceId: string
  node: TodoNode
  agentId: string
  /** Workspace owner charged for the run (TODOAP-NFR-2). */
  billingUserId: string
}

/** A session the product can reveal. `sessionRef` is opaque to the caller. */
export interface AgentRunnerSession {
  sessionRef: string
  /** True when a previous session was recovered rather than created. */
  resumed: boolean
}

/**
 * @spec CCR-REQ-10
 * @spec CCR-REQ-11
 */
export interface AgentRunner {
  /** Value stored on `agents.runner` and `todo_nodes.runner.kind`. */
  readonly id: string
  /**
   * Provider types whose stored API key may run this runner, in the order the
   * implementation documents. The host resolves exactly one pinned provider.
   */
  readonly credentialProviderTypes: readonly string[]
  /** How the session reports results. */
  readonly results: AgentRunnerResults

  /** Start or reuse the session for a task autoplay just moved to `working`. */
  startTask(workspaceId: string, node: TodoNode, agentId: string, billingUserId: string): Promise<TodoNode>
  /** Open the review session for a task this runner reviews. */
  startReview(workspaceId: string, node: TodoNode, agentId: string, billingUserId: string): Promise<TodoNode>
  /** Stop the task's sessions when the task leaves the runner. */
  stop(workspaceId: string, node: TodoNode, agentId: string, billingUserId: string): Promise<void>
  /** Bring the session back for a person looking at the task. */
  resume(workspaceId: string, node: TodoNode, agentId: string, billingUserId: string): Promise<AgentRunnerSession>
  /** This process is between turns on the task (it still occupies a slot). */
  holds(workspaceId: string, nodeId: string): boolean
  /** A watch in this process follows the task (the running flag is not a zombie). */
  hasWatch(nodeId: string): boolean
}
