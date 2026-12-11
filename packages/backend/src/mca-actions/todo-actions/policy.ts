/**
 * Todo-list policy actions. The handlers are unchanged.
 */

import type { Db } from 'mongodb';
import type { McaActionCtx } from '../index';
import type { TodoActionRegistry } from './registry';
import { actorFromLogActor, emitAgentPlayChanged, emitAgentSlotsChanged, emitGlobalPlayChanged } from '../../services/todo-event-emitters';
import { getMcaActionDeps } from '../index';
import { resolveActor } from '../todo-log';
import {
  AgentIdSchema,
  CallerSchema,
  OpenRunnerTerminalSchema,
  SetAgentPlaySchema,
  SetAgentScopeSchema,
  SetAgentSlotsSchema,
  SetGlobalPlaySchema,
  assigneeOf,
  autoplay,
  ensureTodoIndexes,
  fail,
  isContainer,
  kindOf,
  nodeNotFound,
  nodeSummary,
  nodes,
  notATask,
  requireAutoplay,
  requireCaller,
  requireRunnerWriter,
  requireTenant,
  resolveAssignee,
  subscriptions,
  validateInput,
} from '../todo';

/**
 * The workspace's runners and global state: { globalPlaying, runners:
 * [{ agentId, name, avatarUrl, slots, playEnabled, activeSlots }] },
 * activeSlots = the agent's running tasks. globalPlaying is the
 * workspace's autoplay play/pause (TODOAP-REQ-30). Every member may list
 * them (read included).
 * Scope: todo_autoplay_runners / todo_autoplay_state / todo_nodes { workspaceId }.
 * @spec TODOAP-REQ-2
 * @spec TODOAP-REQ-30
 * @spec TODOAP-REQ-30
 */
export async function getAutoplay(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  validateInput(CallerSchema, body);
  const svc = requireAutoplay();
  return {
    globalPlaying: await svc.getGlobalPlay(wsId),
    runningCount: await svc.runningCount(wsId),
    runners: await svc.listRunners(wsId),
  };
}


/**
 * Set an agent's slots (creates the runner). 0 slots also turns play off.
 * owner/admin/write only; the agent must belong to the workspace
 * (INVALID_ASSIGNEE). Broadcasts todo_autoplay_changed to every member.
 * @spec TODOAP-REQ-1
 * @spec TODOAP-REQ-2
 * @spec TODOAP-REQ-1
 */
export async function setAgentSlots(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  const input = validateInput(SetAgentSlotsSchema, body);
  const svc = requireAutoplay();
  await requireRunnerWriter(db, wsId, input.callerUserId);
  await resolveAssignee(db, wsId, { kind: 'agent', id: input.agentId });
  const runner = await svc.setAgentSlots(wsId, input.agentId, input.slots);
  // todo.agent_slots_changed (todo/events spec — board parity).
  {
    const sub = subscriptions();
    if (sub) {
      try {
        emitAgentSlotsChanged(sub, wsId, input.agentId, input.slots, actorFromLogActor(await resolveActor(db, wsId, ctx, body)));
      } catch (err) {
        console.error('[todo] event emission failed (agent_slots_changed):', err);
      }
    }
  }
  return { runner };
}


/**
 * Turn an agent's play on/off (creates the runner). Enabling with 0 slots
 * fails with INVALID_STATE. owner/admin/write only; the agent must belong
 * to the workspace. Broadcasts todo_autoplay_changed to every member.
 * @spec TODOAP-REQ-1
 * @spec TODOAP-REQ-2
 * @spec TODOAP-REQ-1
 */
export async function setAgentPlay(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  const input = validateInput(SetAgentPlaySchema, body);
  const svc = requireAutoplay();
  await requireRunnerWriter(db, wsId, input.callerUserId);
  await resolveAssignee(db, wsId, { kind: 'agent', id: input.agentId });
  const runner = await svc.setAgentPlay(wsId, input.agentId, input.enabled);
  // todo.agent_play_changed (todo/events spec — board parity).
  {
    const sub = subscriptions();
    if (sub) {
      try {
        emitAgentPlayChanged(sub, wsId, input.agentId, input.enabled, actorFromLogActor(await resolveActor(db, wsId, ctx, body)));
      } catch (err) {
        console.error('[todo] event emission failed (agent_play_changed):', err);
      }
    }
  }
  return { runner };
}


/**
 * Set the workspace's global autoplay play/pause (TODOAP-REQ-30): the
 * panel's Play/Pause control. Playing starts ONLY the enabled runners
 * (playEnabled true, slots > 0) — a disabled runner is excluded from the
 * global control. Pausing stops every scheduler path but never interrupts
 * running turns. owner/admin/write only. Broadcasts todo_autoplay_changed
 * (globalPlaying) to every member.
 * Scope: todo_autoplay_state { workspaceId } / todo_autoplay_runners { workspaceId }.
 * @spec TODOAP-REQ-30
 * @spec TODOAP-REQ-30
 */
export async function setGlobalPlay(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  const input = validateInput(SetGlobalPlaySchema, body);
  const svc = requireAutoplay();
  await requireRunnerWriter(db, wsId, input.callerUserId);
  const globalPlaying = await svc.setGlobalPlay(wsId, input.playing);
  // todo.global_play_changed (todo/events spec).
  {
    const sub = subscriptions();
    if (sub) {
      try {
        emitGlobalPlayChanged(sub, wsId, input.playing, actorFromLogActor(await resolveActor(db, wsId, ctx, body)));
      } catch (err) {
        console.error('[todo] event emission failed (global_play_changed):', err);
      }
    }
  }
  return { globalPlaying };
}


/**
 * The workspace's global STOP (TODOAP-REQ-31): pause the autoplay AND
 * abort every in-flight turn of the workspace's todo tasks — the
 * equivalent of going to each task's conversation and pressing stop. The
 * tasks stay `working` with no live turn; nothing restarts until the
 * global play. owner/admin/write only. Broadcasts todo_autoplay_changed
 * (globalPlaying false) through the pause; returns how many turns were
 * aborted.
 * Scope: todo_autoplay_state / todo_nodes { workspaceId }.
 * @spec TODOAP-REQ-31
 * @spec TODOAP-REQ-31
 */
export async function stopAutoplay(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  const input = validateInput(CallerSchema, body);
  const svc = requireAutoplay();
  await requireRunnerWriter(db, wsId, input.callerUserId);
  const aborted = await svc.stopGlobal(wsId);
  // todo.global_play_changed (todo/events spec) — the stop pauses first.
  {
    const sub = subscriptions();
    if (sub) {
      try {
        emitGlobalPlayChanged(sub, wsId, false, actorFromLogActor(await resolveActor(db, wsId, ctx, body)));
      } catch (err) {
        console.error('[todo] event emission failed (global_play_changed):', err);
      }
    }
  }
  return { globalPlaying: false, aborted };
}


/**
 * Set an agent's scope (creates the runner): `scopeNodeId` is a group of
 * the workspace (else INVALID_INPUT) or null for the whole tree;
 * `pickUnassigned` makes the runner also pick up unassigned eligible
 * tasks under it; `pickUnplanned` (optional, kept when left out) makes it
 * also pick up tasks with no planned day (TODOAP-REQ-33).
 * owner/admin/write only; the agent must belong to the
 * workspace. Broadcasts todo_autoplay_changed to every member and runs
 * the cycle when the runner is playing.
 * Scope: todo_autoplay_runners / todo_nodes { workspaceId }.
 * @spec TODOAP-REQ-22
 * @spec TODOAP-REQ-33
 * @spec TODOAP-REQ-33
 */
export async function setAgentScope(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  const input = validateInput(SetAgentScopeSchema, body);
  const svc = requireAutoplay();
  await requireRunnerWriter(db, wsId, input.callerUserId);
  await resolveAssignee(db, wsId, { kind: 'agent', id: input.agentId });
  return { runner: await svc.setAgentScope(wsId, input.agentId, input.scopeNodeId, input.pickUnassigned, input.pickUnplanned) };
}


/**
 * Remove a runner. Running turns are not interrupted. owner/admin/write
 * only. Broadcasts todo_autoplay_changed (removed) to every member.
 * @spec TODOAP-REQ-2
 * @spec TODOAP-REQ-2
 */
export async function removeAgent(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  const input = validateInput(AgentIdSchema, body);
  const svc = requireAutoplay();
  await requireRunnerWriter(db, wsId, input.callerUserId);
  await svc.removeRelationship(wsId, input.agentId);
  return { removed: true as const, agentId: input.agentId };
}


/**
 * Open the task's work context (CCR-REQ-8): reveal the runner's terminal
 * in the Terminal window, or — when the session is gone (destroyed, host
 * lost) — recreate it with `claude --resume <sessionId>` so Claude Code
 * recovers its full memory of the task. The runner must be wired and the
 * task must have a runner record; the caller is the billing user.
 * @spec CCR-REQ-8
 * @spec CCR-REQ-8
 */
export async function openRunnerTerminal(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  await ensureTodoIndexes(db);
  const input = validateInput(OpenRunnerTerminalSchema, body);
  const caller = await requireCaller(db, wsId, input.callerUserId);
  const registry = getMcaActionDeps().agentRunners;
  if (!registry) {
    return fail(
      'UNAVAILABLE',
      'No runner is wired in this deployment.',
      'Runner terminals need the terminal host; this backend runs without it.',
      503,
    );
  }
  const node = await nodes(db).findOne({ workspaceId: wsId, nodeId: input.nodeId });
  if (!node) return nodeNotFound(input.nodeId);
  if (isContainer(node)) return notATask(input.nodeId, 'runner', kindOf(node));
  if (!node.runner) {
    return fail(
      'NOT_RUNNER_TASK',
      `Task "${input.nodeId}" has no runner session.`,
      'Only tasks worked by a runner (claude-code) carry a terminal to open.',
      409,
    );
  }
  const runner = registry.get(node.runner.kind);
  if (!runner) {
    return fail(
      'UNAVAILABLE',
      `No runner is wired for "${node.runner.kind}".`,
      'Runner terminals need the terminal host; this backend runs without it.',
      503,
    );
  }
  const a = assigneeOf(node);
  if (!a || a.kind !== 'agent') {
    return fail('NOT_RUNNER_TASK', `Task "${input.nodeId}" has no agent assignee.`, 'Assign it to a runner agent first.', 409);
  }
  try {
    const opened = await runner.resume(wsId, node, a.id, caller.userId);
    const fresh = await nodes(db).findOne({ workspaceId: wsId, nodeId: input.nodeId });
    return { terminalId: opened.sessionRef, resumed: opened.resumed, node: nodeSummary(fresh ?? node) };
  } catch (err) {
    console.error(`[todo] open-runner-terminal ${input.nodeId} failed:`, err);
    return fail('START_FAILED', 'The terminal could not be opened.', 'Check the backend log and retry.', 500);
  }
}


/** @spec UTT-REQ-1 */
export function registerPolicyActions(registry: TodoActionRegistry): void {
  registry.register('get-autoplay', getAutoplay);
  registry.register('set-agent-slots', setAgentSlots);
  registry.register('set-agent-play', setAgentPlay);
  registry.register('set-global-play', setGlobalPlay);
  registry.register('stop-autoplay', stopAutoplay);
  registry.register('set-agent-scope', setAgentScope);
  registry.register('remove-agent', removeAgent);
  registry.register('open-runner-terminal', openRunnerTerminal);
}
