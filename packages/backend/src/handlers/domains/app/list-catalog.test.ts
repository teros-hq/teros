import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { SecretsManager } from '../../../secrets/secrets-manager';
import { initSetupService } from '../../../services/setup/setup-service';
import { createListCatalogHandler } from './list-catalog';

let base: string;
let sm: SecretsManager;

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

const GMAIL = entry('mca.google.gmail', 'Gmail', {
  auth: { type: 'oauth2', provider: 'google' },
  systemSecrets: ['CLIENT_ID', 'CLIENT_SECRET'],
});
const NOTES = entry('mca.notes', 'Notes');
const CATALOG = [GMAIL, NOTES];

function handlerFor(role: string) {
  const db: any = { collection: () => ({ findOne: async () => ({ role }) }) };
  const mcaService: any = { listCatalog: async () => CATALOG };
  return createListCatalogHandler(mcaService, db);
}

async function catalogAs(role: string) {
  const out = (await handlerFor(role)({ userId: 'u1' } as any, {})) as { catalog: any[] };
  return out.catalog;
}

function setEdition(edition: 'self-hosted' | 'cloud') {
  initSetupService({ db: {} as any, secretsManager: sm, edition: () => edition });
}

beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), 'teros-list-catalog-'));
  sm = new SecretsManager(base);
  await sm.load();
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

describe('app.list-catalog and apps that are not set up', () => {
  test('self-hosted: a member does not get an app whose operator setup is missing', async () => {
    setEdition('self-hosted');
    const ids = (await catalogAs('user')).map((m) => m.mcaId);
    expect(ids).toEqual(['mca.notes']);
  });

  test('self-hosted: an admin gets it, with the reason', async () => {
    setEdition('self-hosted');
    const catalog = await catalogAs('admin');
    expect(catalog.map((m) => m.mcaId)).toEqual(['mca.google.gmail', 'mca.notes']);
    expect(catalog[0].setup).toEqual({
      state: 'missing',
      reason: { code: 'app_oauth_client', params: { provider: 'Google' } },
    });
    expect(catalog[1].setup).toBeUndefined();
    expect((await catalogAs('super')).map((m) => m.mcaId)).toEqual(['mca.google.gmail', 'mca.notes']);
  });

  test('self-hosted: once the operator keys are there, members get it again', async () => {
    setEdition('self-hosted');
    const configured = { ...sm, mca: (id: string) => (id === GMAIL.mcaId ? { CLIENT_ID: 'id', CLIENT_SECRET: 's' } : null) };
    initSetupService({ db: {} as any, secretsManager: configured as any, edition: () => 'self-hosted' });
    expect((await catalogAs('user')).map((m) => m.mcaId)).toEqual(['mca.google.gmail', 'mca.notes']);
  });

  test('cloud: a member gets the same list as before, with no setup field', async () => {
    setEdition('cloud');
    const catalog = await catalogAs('user');
    expect(catalog.map((m) => m.mcaId)).toEqual(['mca.google.gmail', 'mca.notes']);
    expect(catalog.every((m) => m.setup === undefined)).toBe(true);
  });
});
