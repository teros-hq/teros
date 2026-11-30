import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { type Db, MongoClient } from 'mongodb';
import { followCapability } from '../../src/services/agent-capabilities';
import { McaService } from '../../src/services/mca-service';

const URI = process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27019';
const DB_NAME = `teros_test_access_follows_${Date.now()}`;

let client: MongoClient;
let db: Db;
let mcaService: McaService;
let available = false;

const cat = (mcaId: string, defaultEnabled?: boolean) => ({
  mcaId,
  name: mcaId,
  status: 'active',
  availability: {
    enabled: true,
    system: true,
    role: 'user',
    multi: false,
    ...(defaultEnabled === undefined ? {} : { defaultEnabled }),
  },
});

beforeAll(async () => {
  try {
    client = await MongoClient.connect(URI, { serverSelectionTimeoutMS: 3000 });
    db = client.db(DB_NAME);
    await db.command({ ping: 1 });
    available = true;
  } catch {
    console.warn('[access follows test] Mongo unreachable — skipping');
    return;
  }
  await db.collection('users').insertOne({ userId: 'u1', role: 'user' });
  await db
    .collection('mca_catalog')
    .insertMany([cat('mca.teros.todo-list'), cat('mca.teros.bash', false), cat('mca.teros.terminal', false)]);
  await db.collection('workspaces').insertOne({ workspaceId: 'work_1', name: 'W', ownerId: 'u1', status: 'active' });
  await db.collection('agents').insertMany([
    { agentId: 'reviewer', ownerId: 'u1', workspaceId: 'work_1', status: 'active' },
    { agentId: 'ada', ownerId: 'u1', workspaceId: 'work_1', status: 'active', enabledSystemApps: ['mca.teros.terminal'] },
  ]);
  mcaService = new McaService(db);
  await mcaService.ensureProvisionedApps('ada', 'work_1');
  await mcaService.ensureProvisionedApps('reviewer', 'work_1');
});

afterAll(async () => {
  if (available) {
    await db.dropDatabase();
    await client.close();
  }
});

const mcaIdsOf = async (agentId: string): Promise<string[]> => {
  const access = await db.collection('agent_app_access').find({ agentId }).toArray();
  const apps = await db
    .collection('apps')
    .find({ appId: { $in: access.map((a) => a.appId) } })
    .toArray();
  return apps.map((a) => a.mcaId as string).sort();
};
const appOf = async (mcaId: string) => (await db.collection('apps').findOne({ mcaId, ownerId: 'work_1' }))!.appId as string;

describe('an app access change is the capability, wherever it comes from', () => {
  it('[TOM-AC-23] granting the terminal app to an agent without Terminal survives the next provisioning, with bash', async () => {
    if (!available) return;
    expect(await mcaIdsOf('reviewer')).not.toContain('mca.teros.terminal');
    await mcaService.grantAccess({ agentId: 'reviewer', appId: await appOf('mca.teros.terminal'), grantedBy: 'u1' });
    await mcaService.ensureProvisionedApps('reviewer', 'work_1');
    const now = await mcaIdsOf('reviewer');
    expect(now).toContain('mca.teros.terminal');
    expect(now).toContain('mca.teros.bash');
  });

  it('[TOM-AC-23] a person revoking a default-on app keeps it revoked after the next provisioning', async () => {
    if (!available) return;
    expect(await mcaIdsOf('ada')).toContain('mca.teros.todo-list');
    await mcaService.revokeAccess('ada', await appOf('mca.teros.todo-list'));
    await mcaService.ensureProvisionedApps('ada', 'work_1');
    expect(await mcaIdsOf('ada')).not.toContain('mca.teros.todo-list');
  });

  it('[TOM-AC-23] a grant written by another path (the REST resource) follows the same rule', async () => {
    if (!available) return;
    await db.collection('agents').insertOne({ agentId: 'third', ownerId: 'u1', workspaceId: 'work_1', status: 'active' });
    await db.collection('agent_app_access').insertOne({ agentId: 'third', appId: await appOf('mca.teros.bash'), grantedAt: 'now' });
    await followCapability(db, 'third', 'mca.teros.bash', true);
    await mcaService.ensureProvisionedApps('third', 'work_1');
    expect(await mcaIdsOf('third')).toContain('mca.teros.bash');
    expect(await mcaIdsOf('third')).toContain('mca.teros.terminal');
  });

  it('[TOM-AC-23] an app that is not a system capability changes no toggle', async () => {
    if (!available) return;
    expect(await followCapability(db, 'third', 'mca.someone.else', true)).toBe(false);
  });
});
