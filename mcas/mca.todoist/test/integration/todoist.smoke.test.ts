import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { signRequest } from '@teros/shared';
import { createMcaTestEnv, expectToolError, type McaTestEnvironment } from '@teros/mca-testing';

const signed = () => {
  const ids = { userId: 'user:test_user', workspaceId: 'workspace:test', appId: 'app:test_app', toolCallId: `call_${Date.now()}` };
  return { toolCallId: ids.toolCallId, signature: signRequest(ids, 'test-callback-token') };
};

let env: McaTestEnvironment;

beforeAll(async () => {
  env = createMcaTestEnv({ mcaId: 'mca.todoist', mcaPort: 13472, mockBackendPort: 9972 });
  await env.start();
}, 180_000);

afterAll(async () => {
  await env.stop();
}, 30_000);

describe('mca.todoist runs in the MCA runtime', () => {
  it('[AASTN-AC-41] starts healthy and lists its tools without a token', async () => {
    expect((await env.mcaClient.health()).status).toBe('ready');
    const names = (await env.mcaClient.listTools()).tools.map((t) => t.name);
    expect(names).toContain('todoist_list_projects');
  });

  it('[AASTN-AC-41] without a token a tool answers not configured instead of the process exiting', async () => {
    env.mockBackend.setSystemSecrets({});
    const result = await env.mcaClient.callTool('todoist_list_projects', {}, signed());
    expectToolError(result);
    expect(JSON.stringify(result.error)).toMatch(/not configured|APP_NOT_CONFIGURED/i);
    expect((await env.mcaClient.health()).status).toBe('ready');
  });
});
