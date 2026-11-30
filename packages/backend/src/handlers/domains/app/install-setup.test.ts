import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { APP_NOT_CONFIGURED } from '@teros/shared';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createAppCommands } from '../../websocket/app-commands';
import { handleAppInstall } from '../../../routes/mca-resources-handlers';
import { SecretsManager } from '../../../secrets/secrets-manager';
import { McaService } from '../../../services/mca-service';
import { initSetupService } from '../../../services/setup/setup-service';
import type { SetupService } from '../../../services/setup/setup-service';
import { createInstallAppHandler } from './install';

let base: string;
let sm: SecretsManager;
let service: SetupService;

function entry(mcaId: string, name: string, extra: Record<string, unknown> = {}) {
  return {
    mcaId,
    name,
    description: '',
    availability: { enabled: true, multi: false, system: false, hidden: false, role: 'user' },
    tools: [],
    category: 'productivity',
    ...extra,
  };
}

const CANVA = entry('mca.canva', 'Canva', {
  auth: { type: 'oauth2', provider: 'canva' },
  systemSecrets: ['CLIENT_ID', 'CLIENT_SECRET'],
});
const TWILIO = entry('mca.twilio', 'Twilio', {
  auth: { type: 'apikey' },
  systemSecrets: ['ACCOUNT_SID', 'AUTH_TOKEN'],
  userSecrets: ['ACCOUNT_SID', 'AUTH_TOKEN'],
});
const NOTES = entry('mca.notes', 'Notes');
const CATALOG = [CANVA, TWILIO, NOTES];

function setEdition(edition: 'self-hosted' | 'cloud') {
  service = initSetupService({
    db: {} as any,
    secretsManager: sm,
    edition: () => edition,
    getCatalogEntry: async (mcaId: string) => (CATALOG.find((e) => e.mcaId === mcaId) ?? null) as any,
  });
}

const db: any = { collection: () => ({ findOne: async () => ({ role: 'user' }) }) };
const mcaService: any = {
  getMcaFromCatalog: async (id: string) => CATALOG.find((e) => e.mcaId === id) ?? null,
  getUserRole: async () => ({ role: 'user' }),
  db,
};

async function wsInstall(mcaId: string): Promise<string> {
  try {
    await createInstallAppHandler(mcaService)({ userId: 'u1' } as any, { mcaId });
    return 'installed';
  } catch (err: any) {
    return err.code;
  }
}

async function workspaceInstall(mcaId: string): Promise<string> {
  const mca = CATALOG.find((e) => e.mcaId === mcaId)!;
  try {
    await McaService.prototype.assertInstallable.call({ getUserRole: async () => null }, mca, 'u1');
    return 'ok';
  } catch (err: any) {
    return err.message;
  }
}

async function restInstall(mcaId: string): Promise<{ status: number; body: any }> {
  const out = { status: 0, body: null as any };
  const res: any = {
    writeHead: (status: number) => {
      out.status = status;
    },
    setHeader: () => {},
    end: (data: string) => {
      out.body = JSON.parse(data);
    },
  };
  await handleAppInstall(res, { userId: 'u1', channelId: 'c1' } as any, db, { mcaId }, mcaService);
  return out;
}

async function legacyInstall(mcaId: string): Promise<string | null> {
  let code: string | null = null;
  const commands = createAppCommands({
    mcaService: { ...mcaService, validateAppName: () => ({ valid: true }) },
    sendMessage: () => {},
    sendError: (_ws: unknown, c: string) => {
      code = c;
    },
  } as any);
  await commands.handleInstallApp({} as any, 'u1', { mcaId });
  return code;
}

beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), 'teros-install-setup-'));
  sm = new SecretsManager(base);
  await sm.load();
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

describe('install paths refuse an app that is not set up (self-hosted)', () => {
  test('app.install answers APP_NOT_CONFIGURED, and lets set-up, own-key and no-key apps through', async () => {
    setEdition('self-hosted');
    expect(await wsInstall('mca.canva')).toBe(APP_NOT_CONFIGURED);
    expect(await wsInstall('mca.twilio')).toBe('NO_WORKSPACE');
    expect(await wsInstall('mca.notes')).toBe('NO_WORKSPACE');
  });

  test('the workspace install gate says what is missing and where', async () => {
    setEdition('self-hosted');
    const message = await workspaceInstall('mca.canva');
    expect(message).toContain('Canva cannot run yet.');
    expect(message).toContain('An admin sets it up in Agent Apps > Canva.');
    expect(await workspaceInstall('mca.twilio')).toBe('ok');
    expect(await workspaceInstall('mca.notes')).toBe('ok');
  });

  test('the install refusal ends at what is missing and where; the tool-time answer keeps the agent sentence', async () => {
    setEdition('self-hosted');
    const message = await workspaceInstall('mca.canva');
    expect(message).toContain('Canva cannot run yet.');
    expect(message).toContain('An admin sets it up in Agent Apps > Canva.');
    expect(message).not.toContain('Nothing was sent');
    expect(message).not.toContain('Do not retry');
    const gate = await service.appGate({ mcaId: 'mca.canva' });
    expect(gate?.error).toBe(APP_NOT_CONFIGURED);
    expect(gate?.message).toContain(
      'Nothing was sent. Do not retry; tell the person what is missing and where it is set up.',
    );
  });

  test('REST install answers 403 with the not-configured code and items', async () => {
    setEdition('self-hosted');
    const out = await restInstall('mca.canva');
    expect(out.status).toBe(403);
    expect(out.body.code).toBe(APP_NOT_CONFIGURED);
    expect(out.body.missing[0].where).toBe('Agent Apps > Canva');
    expect((await restInstall('mca.twilio')).body.code).toBeUndefined();
  });

  test('legacy install_app answers APP_NOT_CONFIGURED', async () => {
    setEdition('self-hosted');
    expect(await legacyInstall('mca.canva')).toBe(APP_NOT_CONFIGURED);
    expect(await legacyInstall('mca.twilio')).not.toBe(APP_NOT_CONFIGURED);
  });

  test('once the operator keys are there, the app installs', async () => {
    const configured = { ...sm, mca: (id: string) => (id === CANVA.mcaId ? { CLIENT_ID: 'id', CLIENT_SECRET: 's' } : null) };
    initSetupService({ db: {} as any, secretsManager: configured as any, edition: () => 'self-hosted' });
    expect(await wsInstall('mca.canva')).toBe('NO_WORKSPACE');
    expect(await workspaceInstall('mca.canva')).toBe('ok');
  });
});

describe('install paths on the cloud', () => {
  test('answer as before: no setup refusal', async () => {
    setEdition('cloud');
    expect(await wsInstall('mca.canva')).toBe('NO_WORKSPACE');
    expect(await workspaceInstall('mca.canva')).toBe('ok');
    expect((await restInstall('mca.canva')).body.code).toBeUndefined();
    expect(await legacyInstall('mca.canva')).not.toBe(APP_NOT_CONFIGURED);
  });
});
