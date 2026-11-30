/**
 * Action Node Handler
 *
 * Creates a task (agent or human) in the Tasks tree, under the project node,
 * and pauses execution until the task completes.
 *
 * Design doc: /opt/teros/docs/workflows/DESIGN.md
 * @spec UTTX-REQ-2
 */

import type { Flow } from '../models/types';
import { validateGates } from '../validator/gate-validator';
import { interpolateTemplate } from '../engine/gate-resolver';
import type { NodeHandlerContext, NodeProcessResult } from '../engine/types';

export async function handleAction(
  ctx: NodeHandlerContext,
  _flow: Flow,
): Promise<NodeProcessResult> {
  // Validate input data against input gates
  const schemaMap = ctx.schemaMap ?? null;
  const inputValidation = validateGates(ctx.node.inputs, ctx.inputData, schemaMap);
  if (!inputValidation.valid) {
    return {
      status: 'failed',
      error: `Action node input validation failed: ${inputValidation.errors.join('; ')}`,
    };
  }

  // Validate that a projectId is available for task creation
  if (!ctx.projectId) {
    return {
      status: 'failed',
      error: `Action node "${ctx.node.label}" has no projectId. Set a default project on the flow or override it on this node.`,
    };
  }

  // Interpolate instructions with input data variables
  const instructions = interpolateTemplate(
    ctx.node.instructions,
    ctx.inputData,
    ctx.node.inputs,
  );

  // Determine assignee from role
  // role can be an agentId (e.g., "agent:alice") or 'human'
  const assignedAgentId = ctx.node.role === 'human' ? undefined : ctx.node.role;

  // The task owns its artifacts (docs/specs/tasks/artifacts.md): the input
  // artifact carries the upstream gate data, the output artifact carries the
  // type (+ schema snapshot) the deliverable must satisfy. Gates stay on the
  // task only as routing metadata.
  const inputGate = ctx.node.inputs[0];
  const outputGate = ctx.node.outputs[0];
  const snapshot = (schemaId: string | null | undefined) =>
    schemaId && ctx.schemaMap ? ctx.schemaMap.get(schemaId) ?? undefined : undefined;

  // Read where the task lands from node.data (set by the flow editor UI): a
  // task state or a default column slug. Not specified = `planning`.
  const targetColumn = extractTargetColumn(ctx.node.data);

  // Create the task node via the bridge
  const { taskId } = await ctx.bridge.createTask({
    projectId: ctx.projectId,
    title: ctx.node.label,
    description: ctx.node.description,
    instructions,
    tags: ['workflow', `flow:${ctx.flowId}`, `exec:${ctx.executionId}`],
    assignedAgentId,
    targetColumn,

    // Workflow linkage (routing metadata)
    workflowInputGate: inputGate,
    workflowOutputGate: outputGate,
    workflowExecutionId: ctx.executionId,
    workflowNodeId: ctx.node.nodeId,
    // Artifacts
    ...(inputGate
      ? { input: { schemaId: inputGate.schemaId ?? null, schema: snapshot(inputGate.schemaId), data: ctx.inputData } }
      : {}),
    ...(outputGate
      ? { output: { schemaId: outputGate.schemaId ?? null, schema: snapshot(outputGate.schemaId) } }
      : {}),
  });

  // The action node is paused — waiting for the task to complete
  return {
    status: 'paused',
    taskId,
  };
}

// ============================================================================
// HELPER — extract the target column from node data
// ============================================================================

/**
 * Extract where the task lands from the action node's data.
 *
 * The flow editor stores the selection in `node.data.targetColumn`, either as
 * a string or as an object { columnId, name }. The value is a task state or a
 * default column slug (the bridge resolves it). Returns undefined if not set
 * (the task is created in `planning`).
 */
function extractTargetColumn(data: Record<string, unknown> | undefined): string | undefined {
  if (!data) return undefined;
  const target = data.targetColumn;
  if (typeof target === 'string') return target;
  if (target && typeof target === 'object' && 'columnId' in target) {
    return String((target as { columnId: string }).columnId);
  }
  return undefined;
}
