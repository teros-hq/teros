/**
 * While memory is moved (AASTN-REQ-18) the parked MCA app runs the calls,
 * relayed and kernel ones alike, and the agents' grants are on the
 * replacement `app.teros.memory`. The memory actions authorize the agent
 * against those grants as they did against the MCA app's before the move.
 *
 * Against a real MongoDB (MONGODB_URI, throwaway db).
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { type Db, MongoClient } from 'mongodb';
import { handleMcaAction } from '../../src/mca-actions';
import { registerBuiltinAppCapabilities } from '../../src/mca-actions/register-builtin';

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017';
const DB_NAME = `teros_moved_memory_grants_${Date.now()}`;
const WS = 'work_mem_1';
const OTHER_WS = 'work_mem_2';

let client: MongoClient;
let db: Db;

const app = (appId: string, mcaId: string, ownerId: string, name: string) => ({
  appId,
  mcaId,
  ownerId,
  ownerType: 'workspace',
  name,
  status: 'active',
  createdAt: '2026-12-12T00:00:00.000Z',
  updatedAt: '2026-12-12T00:00:00.000Z',
});

const stats = (appId: string, agentId: string) =>
  handleMcaAction({ mcaId: 'mca.teros.memory', appId, userId: 'user_1' }, db, 'memory/stats', { agentId });

beforeAll(async () => {
  client = new MongoClient(MONGODB_URI, { serverSelectionTimeoutMS: 3000 });
  await client.connect();
  db = client.db(DB_NAME);
  registerBuiltinAppCapabilities();
  await db.collection('agents').insertMany([
    { agentId: 'agent_00000000000000a1', name: 'Atlas', workspaceId: WS },
    { agentId: 'agent_00000000000000b2', name: 'Other', workspaceId: WS },
  ]);
  await db.collection('apps').insertMany([
    app('app_parked', 'mca.teros.memory', WS, 'memory-moved'),
    app('app_repl', 'app.teros.memory', WS, 'memory'),
    app('app_parked_2', 'mca.teros.memory', OTHER_WS, 'memory-moved'),
    app('app_repl_other_ws', 'app.teros.memory', 'work_elsewhere', 'memory'),
  ]);
  await db.collection('agent_app_access').insertMany([
    { agentId: 'agent_00000000000000a1', appId: 'app_repl', grantedBy: 'system' },
    { agentId: 'agent_00000000000000b2', appId: 'app_repl_other_ws', grantedBy: 'system' },
  ]);
});

afterAll(async () => {
  await db.dropDatabase();
  await client.close();
});

describe('memory actions while memory is moved', () => {
  it("[AASTN-REQ-18] an agent granted the replacement passes the parked MCA app's check", async () => {
    const res = await stats('app_parked', 'agent_00000000000000a1');
    // Authorized: what stops it now is the datastore (no credentials here), not a 403.
    expect(res.status).not.toBe(403);
  });

  it('an agent without a grant on either side is still refused', async () => {
    expect((await stats('app_parked', 'agent_00000000000000b2')).status).toBe(403);
  });

  it("a replacement in another workspace does not count", async () => {
    expect((await stats('app_parked_2', 'agent_00000000000000b2')).status).toBe(403);
    expect((await stats('app_parked_2', 'agent_00000000000000a1')).status).toBe(403);
  });
});
