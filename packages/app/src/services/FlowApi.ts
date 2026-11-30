/**
 * FlowApi — the live view of a workflow execution: subscribe this session to
 * its `flow_execution:{executionId}` topic (`flow_step_updated`,
 * `flow_execution_updated`). Moved out of the former BoardApi, where these two
 * calls lived although they are not board actions (UTT-REQ-1).
 */

import type { Transport } from './transport/types'

/** @spec UTT-REQ-1 */
export class FlowApi {
  constructor(private readonly transport: Transport) {}

  /** Subscribe the session to real-time events of a flow execution. */
  subscribeExecution(executionId: string): Promise<{ executionId: string }> {
    return this.transport.request('flow.subscribe', { executionId })
  }

  /** Unsubscribe the session from real-time events of a flow execution. */
  unsubscribeExecution(executionId: string): Promise<{ executionId: string }> {
    return this.transport.request('flow.unsubscribe', { executionId })
  }
}
