import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { SecretsManager } from '../../secrets/secrets-manager';
import { personBackgroundModel, type DefaultProviderResolver } from './feature-checks';
import { SetupService } from './setup-service';

const db = {
  collection: () => ({
    countDocuments: async () => 1,
    find: () => ({ toArray: async () => [], sort: () => ({ toArray: async () => [] }) }),
    findOne: async () => null,
  }),
} as any;

function resolver(byUser: Record<string, { providerType: string; displayName?: string; modelId?: string }>): DefaultProviderResolver {
  return {
    async resolveUserDefaultProvider(userId) {
      const p = byUser[userId];
      if (!p) return null;
      return {
        provider: { providerType: p.providerType, displayName: p.displayName },
        ...(p.modelId ? { model: { modelId: p.modelId } } : {}),
      };
    },
  };
}

async function service(providers: DefaultProviderResolver) {
  const base = mkdtempSync(join(tmpdir(), 'teros-setup-bg-'));
  const sm = new SecretsManager(base);
  await sm.load();
  rmSync(base, { recursive: true, force: true });
  return new SetupService({
    db,
    secretsManager: sm,
    edition: () => 'self-hosted',
    probeRuntime: async () => ({ ok: true }),
    signInMethods: () => ({ password: true, google: false, github: false, microsoft: false }),
    providers,
  });
}

describe('background model on self-hosted', () => {
  test('ready on the default provider of the person, named in the row', async () => {
    const s = await service(resolver({ u1: { providerType: 'openai-compatible', displayName: 'NaN', modelId: 'deepseek-v4-flash' } }));
    const row = (await s.status('u1', true)).requirements.find((r) => r.id === 'model.background')!;
    expect(row).toMatchObject({ state: 'ready', detail: 'NaN · deepseek-v4-flash' });
    expect(row.reason).toBeUndefined();
    expect((await s.capabilitiesWithBackground('u1')).backgroundModel).toBe(true);
  });

  test('no default provider: the true reason and Open Providers, no word of the Teros hosted provider', async () => {
    const s = await service(resolver({}));
    const row = (await s.status('u2', true)).requirements.find((r) => r.id === 'model.background')!;
    expect(row).toMatchObject({
      state: 'missing',
      reason: { code: 'background_no_provider' },
      fix: { kind: 'open', where: 'providers' },
    });
    expect(row.files).toBeUndefined();
    expect((await s.capabilitiesWithBackground('u2')).backgroundModel).toBe(false);
  });

  test('a provider without a model is not ready', async () => {
    expect((await personBackgroundModel(db, resolver({ u1: { providerType: 'openai' } }), 'u1')).ready).toBe(false);
    expect((await personBackgroundModel(db, null, 'u1')).ready).toBe(false);
  });
});
