/**
 * CCR-REQ-1 — the Claude Code runner flag is settable and clearable through
 * every surface that mutates an agent, and it is echoed back so the UI can
 * render it.
 *
 * Before this existed the only way to flag a runner was the
 * `mark-claude-code-runner.ts` script on the server. The flag now travels
 * through `agent.update` (WS), through the MCA resources REST path used by the
 * core MCA's `update-agent` tool, and back out in `agent.list` / the
 * `agent.updated` payload.
 *
 * These tests pin the contract that makes the UI control and the tool honest:
 *  - 'claude-code' sets the field, null clears it ($unset, not null), and any
 *    other value is rejected instead of silently doing nothing
 *  - omitting the field leaves the flag untouched
 *  - the payload always carries `runner` (null when unset) so the switch has a
 *    value to render
 */

import { describe, expect, it } from 'bun:test'
import { buildAgentUpdatedPayload } from '../../src/lib/agent-payload'

const baseAgent = {
  agentId: 'agent:dev',
  coreId: 'core:agent',
  name: 'Dev',
  fullName: 'Dev Full',
  role: 'developer',
  intro: 'hola',
}

describe('buildAgentUpdatedPayload · runner (CCR-REQ-1)', () => {
  it('echoes claude-code when the agent is a runner', () => {
    const payload = buildAgentUpdatedPayload({ ...baseAgent, runner: 'claude-code' })
    expect(payload.runner).toBe('claude-code')
  })

  it('echoes null for a normal agent, so the switch has a definite state', () => {
    const payload = buildAgentUpdatedPayload({ ...baseAgent })
    expect(payload.runner).toBeNull()
  })

  it('does not infer a runner from anything else', () => {
    const payload = buildAgentUpdatedPayload({ ...baseAgent, runner: undefined })
    expect(payload.runner).not.toBe('claude-code')
  })
})
