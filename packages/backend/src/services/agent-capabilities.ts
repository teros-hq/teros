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

export async function followCapability(db: Db, agentId: string, mcaId: string, on: boolean): Promise<boolean> {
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
