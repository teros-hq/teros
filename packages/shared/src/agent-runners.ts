/**
 * Runner ids stored on `agents.runner` and on a task's `runner.kind`.
 * One definition for the backend and the app.
 *
 * @spec CCR-REQ-10
 */

/** The Claude Code runner. First implementation of the agent-runner registry. */
export const CLAUDE_CODE_RUNNER_ID = 'claude-code' as const;

/** Provider types whose stored API key can run the Claude Code runner. */
export const CLAUDE_CODE_CREDENTIAL_TYPES = ['anthropic', 'minimax'] as const;

/** @spec PCRED-REQ-3 */
export function credentialTypesForRunner(id: string): readonly string[] | null {
  if (id === CLAUDE_CODE_RUNNER_ID) return CLAUDE_CODE_CREDENTIAL_TYPES;
  return null;
}

/** Every runner id the product accepts today. A new runner adds its id here and registers an implementation. */
export const AGENT_RUNNER_IDS = [CLAUDE_CODE_RUNNER_ID] as const;

export type AgentRunnerId = (typeof AGENT_RUNNER_IDS)[number];

/** @spec CCR-REQ-10 */
export function isAgentRunnerId(value: unknown): value is AgentRunnerId {
  return typeof value === 'string' && (AGENT_RUNNER_IDS as readonly string[]).includes(value);
}
