/**
 * Core ids assigned to agents. These used to be the `core.agent` and
 * `core.super-agent` feature flags. They are constants: a workspace agent
 * runs `agent`, a global or personal agent runs `super-agent`.
 *
 * @spec FFC-REQ-6
 */
export const CORE_AGENT_ID = 'agent';
export const CORE_SUPER_AGENT_ID = 'super-agent';

export function coreIdForType(coreType: 'agent' | 'super-agent'): string {
  return coreType === 'agent' ? CORE_AGENT_ID : CORE_SUPER_AGENT_ID;
}
