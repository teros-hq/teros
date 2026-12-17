/**
 * AASTN-REQ-6 — an Agent App's installation starts with the permissions its
 * manifest asks for: harmless tools (read-only, safe writes, `sensitive: false`)
 * allowed, dangerous ones asking. Every agent given access gets them in its
 * Station Policy without losing the Rules the person set, and the permissions
 * panel (`apps.permissions`) shows the same.
 *
 * Spec: docs/specs/agent-apps/20261127_teros-station.md
 */

import { describe, expect, it } from 'bun:test';
import { AgentAppsBridge } from '../../src/services/agent-apps-bridge';
import type { StationAppRef } from '../../src/services/station-access';
import { agentAppSeedPermission } from '../../src/types/permissions';

const APP: StationAppRef = { appId: 'app_cos', mcaId: 'app.company-os', name: 'company-os', ownerId: 'work_1' };

const TOOLS = [
  { name: 'get-strategic-view', annotations: { readOnlyHint: true, sensitive: false } },
  { name: 'create-run', annotations: { readOnlyHint: false, destructiveHint: false, sensitive: false } },
  { name: 'update-system', annotations: { readOnlyHint: false, sensitive: true } },
  { name: 'send-email', annotations: { readOnlyHint: false } },
];

/** A bridge with an in-memory Station adapter and apps collection. */
function bridgeWith(
  initialPolicy: { rules: any[]; defaultEffect: string } | null,
  storedTools?: Record<string, string>,
  defaultPermission = 'ask',
) {
  const policies = new Map<string, any>();
  if (initialPolicy) policies.set('agent_a', { principalId: 'teros/agent_a', ...initialPolicy });
  const app: any = { ...APP, permissions: storedTools ? { tools: storedTools, defaultPermission } : undefined };
  const bridge = Object.create(AgentAppsBridge.prototype) as AgentAppsBridge;
  Object.assign(bridge as any, {
    staticToolsCache: new Map([[APP.mcaId, TOOLS.map((t) => ({ ...t, description: '', inputSchema: { type: 'object' } }))]]),
    toolIndex: new Map(),
    adapter: {
      getAgentPolicy: async (_a: string, _w: string, agentId: string) => policies.get(agentId) ?? null,
      putAgentPolicy: async (_a: string, _w: string, agentId: string, body: any) => {
        policies.set(agentId, { principalId: `teros/${agentId}`, defaultEffect: 'ask', ...policies.get(agentId), ...body });
      },
      listTools: async () => [],
    },
    mcaService: {
      getApp: async () => app,
      updateAppPermissions: async (_id: string, permissions: any) => {
        app.permissions = permissions;
        return app;
      },
    },
  });
  return { bridge, policies, app };
}

const effects = (policy: any) => Object.fromEntries(policy.rules.map((r: any) => [r.tool, r.effect]));

describe('AASTN-REQ-6 — the installation permissions come from the manifest', () => {
  it('[AASTN-AC-15] harmless tools are allowed, dangerous or unannotated ones ask', () => {
    expect(agentAppSeedPermission({ readOnlyHint: true })).toBe('allow');
    expect(agentAppSeedPermission({ readOnlyHint: false, sensitive: false })).toBe('allow');
    expect(agentAppSeedPermission({ safeWriteHint: true })).toBe('allow');
    expect(agentAppSeedPermission({ readOnlyHint: true, sensitive: true })).toBe('ask');
    expect(agentAppSeedPermission({ sensitive: false, destructiveHint: true })).toBe('ask');
    expect(agentAppSeedPermission({ readOnlyHint: true, alwaysAsk: true })).toBe('ask');
    expect(agentAppSeedPermission({ readOnlyHint: false })).toBe('ask');
    expect(agentAppSeedPermission(undefined)).toBe('ask');
  });

  it('[AASTN-AC-15] a new agent gets one Rule per tool and the panel shows the same', async () => {
    const { bridge, policies, app } = bridgeWith(null);
    await bridge.ensureAgentPolicy('agent_a', APP);
    const policy = policies.get('agent_a');
    expect(policy.defaultEffect).toBe('ask');
    expect(effects(policy)).toEqual({
      'get-strategic-view': 'allow',
      'create-run': 'allow',
      'update-system': 'ask',
      'send-email': 'ask',
    });
    expect(policy.rules.every((r: any) => r.installation === APP.appId)).toBe(true);
    expect(app.permissions.tools).toEqual(effects(policy));
  });

  it('[AASTN-AC-15] an agent that already has a Policy keeps the Rules the person set', async () => {
    const { bridge, policies } = bridgeWith({
      defaultEffect: 'ask',
      rules: [
        { id: 'teros:app_cos:create-run', installation: APP.appId, tool: 'create-run', effect: 'deny' },
        { id: 'other', installation: 'app_other', tool: 'x', effect: 'allow' },
      ],
    });
    await bridge.ensureAgentPolicy('agent_a', APP);
    const policy = policies.get('agent_a');
    expect(policy.rules.find((r: any) => r.id === 'other')).toBeDefined();
    expect(policy.rules.filter((r: any) => r.tool === 'create-run')).toEqual([
      { id: 'teros:app_cos:create-run', installation: APP.appId, tool: 'create-run', effect: 'deny' },
    ]);
    expect(policy.rules.find((r: any) => r.tool === 'get-strategic-view')?.effect).toBe('allow');
  });

  it('[AASTN-AC-15] a Rule on all the installation tools is kept as it is', async () => {
    const rules = [{ id: 'teros:app_cos:*', installation: APP.appId, tool: '*', effect: 'ask' }];
    const { bridge, policies } = bridgeWith({ defaultEffect: 'ask', rules });
    await bridge.ensureAgentPolicy('agent_a', APP);
    expect(policies.get('agent_a').rules).toEqual(rules);
  });

  it('[AASTN-AC-15] the permissions already on the installation are what a new agent gets', async () => {
    const stored = { 'get-strategic-view': 'forbid', 'create-run': 'allow', 'update-system': 'allow', 'send-email': 'ask' };
    const { bridge, policies, app } = bridgeWith(null, stored);
    await bridge.ensureAgentPolicy('agent_a', APP);
    expect(effects(policies.get('agent_a'))).toEqual({
      'get-strategic-view': 'deny',
      'create-run': 'allow',
      'update-system': 'allow',
      'send-email': 'ask',
    });
    expect(app.permissions.tools).toEqual(stored);
  });

  it('[AASTN-AC-15] a permission set in the panel is written to the Policies and kept on the installation', async () => {
    const { bridge, policies, app } = bridgeWith(null);
    await bridge.ensureAgentPolicy('agent_a', APP);
    await bridge.setToolPermission(APP, 'company-os_send-email', 'allow', ['agent_a']);
    expect(effects(policies.get('agent_a'))['send-email']).toBe('allow');
    expect(app.permissions.tools['send-email']).toBe('allow');

    await bridge.setAllToolPermissions(APP, 'ask', ['agent_a']);
    expect(policies.get('agent_a').rules).toEqual([{ id: 'teros:app_cos:*', installation: APP.appId, tool: '*', effect: 'ask' }]);
    expect(new Set(Object.values(app.permissions.tools))).toEqual(new Set(['ask']));
    expect(app.permissions.defaultPermission).toBe('ask');
  });

  it('[AASTN-AC-44] the tools an update adds get the permission of a new installation', async () => {
    const rules = [{ id: 'teros:app_cos:get-strategic-view', installation: APP.appId, tool: 'get-strategic-view', effect: 'deny' }];
    const { bridge, policies, app } = bridgeWith({ defaultEffect: 'ask', rules }, { 'get-strategic-view': 'allow' });
    await bridge.ensureAgentPolicy('agent_a', APP);
    expect(app.permissions).toEqual({
      tools: { 'get-strategic-view': 'allow', 'create-run': 'allow', 'update-system': 'ask', 'send-email': 'ask' },
      defaultPermission: 'ask',
    });
    expect(effects(policies.get('agent_a'))).toEqual({
      'get-strategic-view': 'deny',
      'create-run': 'allow',
      'update-system': 'ask',
      'send-email': 'ask',
    });
  });

  for (const [all, effect] of [['ask', 'ask'], ['forbid', 'deny'], ['allow', 'allow']]) {
    it(`[AASTN-AC-44] an installation set to ${all} for every tool gives it to the new ones`, async () => {
      const { bridge, policies, app } = bridgeWith(null, { 'get-strategic-view': all }, all);
      await bridge.ensureAgentPolicy('agent_a', APP);
      expect(new Set(Object.values(app.permissions.tools))).toEqual(new Set([all]));
      expect(app.permissions.defaultPermission).toBe(all);
      expect(new Set(Object.values(effects(policies.get('agent_a'))))).toEqual(new Set([effect]));
    });
  }

  it('[AASTN-AC-44] with the tools not listed yet the stored permissions stay', async () => {
    const { bridge, policies, app } = bridgeWith(null, { 'create-run': 'forbid' });
    (bridge as any).staticToolsCache.clear();
    await bridge.ensureAgentPolicy('agent_a', APP);
    expect(app.permissions.tools).toEqual({ 'create-run': 'forbid' });
    expect(effects(policies.get('agent_a'))).toEqual({ 'create-run': 'deny' });
  });
});
