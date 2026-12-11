/**
 * App capabilities (APPCAP). The six MCA capabilities keep their caller
 * binding and their action names after registration.
 */

import { describe, expect, it } from 'bun:test';
import { getMcaActionDeps, handleMcaAction, setMcaActionDeps } from '../../src/mca-actions';
import { registerBuiltinAppCapabilities } from '../../src/mca-actions/register-builtin';
import { evaluatorCapability } from '../../src/mca-actions/evaluator';
import { feedbackAdminCapability } from '../../src/mca-actions/feedback-admin';
import { memoryCapability } from '../../src/mca-actions/memory';
import { subscriptionsCapability } from '../../src/mca-actions/subscriptions';
import { todoCapability } from '../../src/mca-actions/todo';
import { workflowsCapability } from '../../src/mca-actions/workflows';
import { AppCapabilityRegistry, getAppCapability, registerAppCapability } from '../../src/services/app-capability-registry';

registerBuiltinAppCapabilities();

const BOUND = [
  ['evaluator', evaluatorCapability],
  ['feedback-admin', feedbackAdminCapability],
  ['memory', memoryCapability],
  ['todo', todoCapability],
  ['workflows', workflowsCapability],
  ['subscriptions', subscriptionsCapability],
] as const;

describe('registered MCA capabilities', () => {
  it('[APPCAP-AC-5] each capability keeps its caller id and its action names', () => {
    for (const [id, capability] of BOUND) {
      const registered = getAppCapability(id);
      expect(registered?.callerId).toBe(capability.mcaId);
      expect(Object.keys(registered?.actions ?? {}).sort()).toEqual(Object.keys(capability.actions).sort());
    }
  });

  it('[APPCAP-AC-1] a foreign caller is forbidden; the bound caller reaches the action table', async () => {
    const db = {} as never;
    for (const [id, capability] of BOUND) {
      if (capability.mcaId === '*') continue;
      const [actionName] = Object.keys(capability.actions);
      const foreign = await handleMcaAction(
        { mcaId: 'mca.google.gmail', userId: 'user_1' },
        db,
        `${id}/${actionName}`,
        {},
      );
      expect(foreign.status).toBe(403);
      expect(foreign.body).toEqual({
        error: `Capability '${id}' is not available to mca.google.gmail`,
      });
      const owner = await handleMcaAction(
        { mcaId: capability.mcaId, userId: 'user_1' },
        db,
        `${id}/not-a-real-action`,
        {},
      );
      expect(owner.status).toBe(404);
      expect(owner.body).toEqual({ error: `Unknown action: ${id}/not-a-real-action` });
    }
  });

  it('[APPCAP-AC-2] subscriptions is open to any authenticated caller', async () => {
    const res = await handleMcaAction(
      { mcaId: 'mca.google.gmail', userId: 'user_1' },
      {} as never,
      'subscriptions/not-a-real-action',
      {},
    );
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Unknown action: subscriptions/not-a-real-action' });
  });

  it('[APPCAP-AC-1] an unknown capability is 404', async () => {
    const res = await handleMcaAction(
      { mcaId: 'mca.teros.todo-list' },
      {} as never,
      'no-such/ping',
      {},
    );
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Unknown capability: no-such' });
  });

  it('[APPCAP-AC-3] a second registration of the same id throws; installing builtins twice does not', () => {
    const registry = new AppCapabilityRegistry();
    const capability = { id: 'sample', callerId: 'app.sample', actions: {} };
    registry.register(capability);
    expect(() => registry.register(capability)).toThrow(/already registered/);
    expect(() => registerAppCapability({ id: 'todo', callerId: 'app.other', actions: {} })).toThrow(/already registered/);
    expect(() => registerBuiltinAppCapabilities()).not.toThrow();
    expect(getAppCapability('todo')?.callerId).toBe('mca.teros.todo-list');
  });

  it('[APPCAP-AC-4] setMcaActionDeps merges; a later call keeps earlier keys', () => {
    const prev = getMcaActionDeps();
    const marker = { marker: true };
    try {
      setMcaActionDeps({ workspaceService: marker as never });
      setMcaActionDeps({ volumeService: marker as never });
      const merged = getMcaActionDeps();
      expect(merged.workspaceService).toBe(marker);
      expect(merged.volumeService).toBe(marker);
      expect(merged.todoAutoplay).toBe(prev.todoAutoplay);
    } finally {
      setMcaActionDeps({
        workspaceService: prev.workspaceService,
        volumeService: prev.volumeService,
      });
    }
  });
});
