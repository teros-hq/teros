import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test';
import { APP_NOT_CONFIGURED } from '@teros/shared';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { SecretsManager } from '../../secrets/secrets-manager';
import { executeTool } from '../mca-manager.tools';
import { initSetupService } from './setup-service';

let base: string;

const GMAIL = {
  mcaId: 'mca.google.gmail',
  name: 'Gmail',
  description: '',
  execution: { command: 'node', args: [] },
  availability: { enabled: true, multi: false, system: false, hidden: false, role: 'user' },
  auth: { type: 'oauth2', provider: 'google' },
  systemSecrets: ['CLIENT_ID', 'CLIENT_SECRET'],
  tools: [],
  category: 'productivity',
};

function ctxWith(mcaId: string) {
  const getOrSpawn = mock(async () => {
    throw new Error('must not spawn');
  });
  const managed = {
    appId: 'app_1',
    mcaId,
    appName: 'Gmail',
    client: null,
    transport: null,
    tools: [],
    toolNameMapping: new Map([['gmail_send', 'send']]),
    status: 'standby',
    lastUsed: new Date(),
    restartCount: 0,
  };
  const ctx: any = {
    mcas: new Map([['app_1', managed]]),
    mcaService: { getApp: async () => null, isAppBlockedInChannel: async () => false },
    httpClients: new Map(),
    staticToolsCache: new Map(),
    config: {},
    getOrSpawn,
    registerApp: async () => null,
  };
  return { ctx, getOrSpawn };
}

beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), 'teros-gate-'));
  const sm = new SecretsManager(base);
  await sm.load();
  initSetupService({
    db: {} as any,
    secretsManager: sm,
    edition: () => 'self-hosted',
    getCatalogEntry: async (mcaId) => (mcaId === GMAIL.mcaId ? (GMAIL as any) : null),
  });
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

describe('executeTool on an app without its operator setup', () => {
  test('answers APP_NOT_CONFIGURED and starts nothing', async () => {
    const { ctx, getOrSpawn } = ctxWith('mca.google.gmail');
    const result = await executeTool(ctx, 'gmail_send', {}, { appId: 'app_1', userId: 'u1' });
    expect(result.isError).toBe(true);
    const body = JSON.parse(result.output);
    expect(body.error).toBe(APP_NOT_CONFIGURED);
    expect(body.app).toBe('Gmail');
    expect(body.missing[0]).toMatchObject({ who: 'operator', title: 'OAuth client from Google' });
    expect(getOrSpawn).not.toHaveBeenCalled();
  });

  test('a configured or unknown app goes on to start', async () => {
    const { ctx, getOrSpawn } = ctxWith('mca.teros.datetime');
    const result = await executeTool(ctx, 'gmail_send', {}, { appId: 'app_1', userId: 'u1' });
    expect(getOrSpawn).toHaveBeenCalled();
    expect(result.output).toContain('must not spawn');
  });
});
