import { emptyLocalServiceStatus, isCloudEdition, type LocalServiceStatus } from '@teros/shared';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { randomBytes } from 'crypto';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { setInstallSettingsSource } from '../../secrets/install-settings';
import { SecretsManager } from '../../secrets/secrets-manager';
import type { LocalServiceAgent } from '../local-services/agent-client';
import { LocalServiceManager } from '../local-services/manager';
import { localWhisperBinding } from '../transcription/local-whisper';
import { InstallSettingsStore } from './install-settings-store';
import { SetupService } from './setup-service';

let base: string;

function fakeDb() {
  const rows = new Map<string, any>();
  const coll = {
    find: () => ({ toArray: async () => [...rows.values()], sort: () => ({ toArray: async () => [] }) }),
    findOne: async () => null,
    countDocuments: async () => 1,
    updateOne: async (q: { _id: string }, u: { $set: Record<string, any> }) => {
      rows.set(q._id, { _id: q._id, ...(rows.get(q._id) ?? {}), ...u.$set });
    },
    deleteOne: async (q: { _id: string }) => {
      rows.delete(q._id);
    },
  };
  return { rows, db: { collection: () => coll } as any };
}

function agent() {
  let phase: LocalServiceStatus['phase'] = 'absent';
  const a: LocalServiceAgent = {
    get: async () => ({
      offer: {
        id: 'whisper',
        defaultVariant: 'small',
        variants: [{ id: 'small', downloadBytes: 1_029_000_000, diskBytes: 2_700_000_000, memoryBytes: 700_000_000, recommended: true }],
      },
      status: { ...emptyLocalServiceStatus('whisper', phase), ...(phase === 'ready' ? { baseUrl: 'http://teros-svc-whisper:8000', variant: 'small' } : {}) },
    }),
    install: async () => {
      phase = 'ready';
      return emptyLocalServiceStatus('whisper', 'installing');
    },
    cancel: async () => true,
    ensure: async () => emptyLocalServiceStatus('whisper', phase),
    remove: async () => {
      phase = 'absent';
      return { freedBytes: 2_700_000_000 };
    },
  };
  return a;
}

async function setup(edition: 'cloud' | 'self-hosted' = 'self-hosted', withManager = true) {
  const { db } = fakeDb();
  const key = randomBytes(32);
  const store = new InstallSettingsStore(db, () => key);
  await store.load();
  setInstallSettingsSource(store);
  const sm = new SecretsManager(base);
  await sm.load();
  const manager = new LocalServiceManager(agent(), { pollMs: 1 });
  manager.register(localWhisperBinding({ secretsManager: sm, store, selfTest: async () => 'And so, my fellow Americans.' }));
  const service = new SetupService({
    db,
    secretsManager: sm,
    store,
    edition: () => edition,
    probeRuntime: async () => ({ ok: true }),
    signInMethods: () => ({ password: true, google: false, github: false, microsoft: false }),
    backgroundReady: async () => false,
    listCatalog: async () => [],
    getCatalogEntry: async () => null,
    fetchImpl: (async () => new Response('{}')) as any,
    localServices: withManager ? manager : null,
  });
  return { service, manager, sm };
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'teros-local-row-'));
});

afterEach(() => {
  setInstallSettingsSource(null);
  rmSync(base, { recursive: true, force: true });
});

const voice = async (service: SetupService) =>
  (await service.status('u1', true)).requirements.find((r) => r.id === 'voice.notes')!;

describe('voice notes row: Whisper on this machine', () => {
  test.if(!isCloudEdition())('the row offers it, one click makes voice notes Ready with no key, Remove puts it back to Not set', async () => {
    const { service, manager, sm } = await setup();
    const before = await voice(service);
    expect(before.state).toBe('missing');
    expect(before.local?.offer.defaultVariant).toBe('small');
    expect(before.local?.active).toBe(false);

    await service.localServiceInstall('voice.notes', 'small', 'u1');
    await manager.waitForInstall('whisper');

    const after = await voice(service);
    expect(after).toMatchObject({ state: 'ready', source: 'product', detail: 'Whisper · small · this machine' });
    expect(after.local?.active).toBe(true);
    expect(sm.system<any>('transcription').whisper).toMatchObject({
      baseUrl: 'http://teros-svc-whisper:8000/v1',
      model: 'Systran/faster-whisper-small',
      local: 'whisper',
    });
    expect((await service.status('u1', true)).capabilities.voiceNotes).toBe(true);

    expect(await service.localServiceRemove('voice.notes')).toEqual({ freedBytes: 2_700_000_000 });
    const removed = await voice(service);
    expect(removed.state).toBe('missing');
    expect(removed.local?.status.phase).toBe('absent');
  });

  test('without a container agent that runs services the row has no local choice', async () => {
    const { service } = await setup('self-hosted', false);
    expect((await voice(service)).local).toBeUndefined();
    await expect(service.localServiceInstall('voice.notes', 'small', 'u1')).rejects.toMatchObject({ code: 'UNKNOWN_SETTING' });
  });

  test('cloud: no local choice in the row and every local action refused before anything runs', async () => {
    const { service } = await setup('cloud');
    expect((await voice(service)).local).toBeUndefined();
    for (const run of [
      () => service.localServiceStatus('voice.notes'),
      () => service.localServiceInstall('voice.notes', 'small', 'u1'),
      () => service.localServiceCancel('voice.notes'),
      () => service.localServiceRemove('voice.notes'),
    ]) {
      await expect(run()).rejects.toMatchObject({ code: 'NOT_AVAILABLE_IN_EDITION' });
    }
  });
});
