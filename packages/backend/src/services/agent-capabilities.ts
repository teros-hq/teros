import { reportedMcaId } from '@teros/shared';
import type { Db } from 'mongodb';
import { COLLECTIONS, collection } from '../db';

export const SYSTEM_CAPABILITY_GROUPS: Record<string, string[]> = {
  terminal: ['mca.teros.bash', 'mca.teros.terminal'],
};

export function capabilityGroup(mcaId: string): string[] {
  for (const members of Object.values(SYSTEM_CAPABILITY_GROUPS)) {
    if (members.includes(mcaId)) return members;
  }
  return [mcaId];
}

/**
 * Make an agent's capability toggle follow a grant or revoke of `appMcaId`'s
 * app. A moved MCA's replacement (`app.teros.x`) is its MCA's capability
 * (AASTN-REQ-18), so granting or revoking it toggles the same capability.
 */
export async function followCapability(db: Db, agentId: string, appMcaId: string, on: boolean): Promise<boolean> {
  const mcaId = reportedMcaId(appMcaId);
  const mca = await collection(db, COLLECTIONS.mcaCatalog).findOne({ mcaId }, { projection: { availability: 1 } });
  if (mca?.availability?.system !== true) return false;
  const agents = collection(db, COLLECTIONS.agents);
  const agent = await agents.findOne({ agentId }, { projection: { enabledSystemApps: 1, disabledSystemApps: 1 } });
  if (!agent) return false;
  const group = capabilityGroup(mcaId);
  const defaultOn = mca.availability?.defaultEnabled !== false;
  const enabled = ((agent.enabledSystemApps as string[] | undefined) ?? []).filter((m) => !group.includes(m));
  const disabled = ((agent.disabledSystemApps as string[] | undefined) ?? []).filter((m) => !group.includes(m));
  if (on && !defaultOn) enabled.push(mcaId);
  if (!on && defaultOn) disabled.push(mcaId);
  const before = JSON.stringify([agent.enabledSystemApps ?? [], agent.disabledSystemApps ?? []]);
  if (before === JSON.stringify([enabled, disabled])) return false;
  await agents.updateOne(
    { agentId },
    { $set: { enabledSystemApps: enabled, disabledSystemApps: disabled, updatedAt: new Date().toISOString() } },
  );
  return true;
}
