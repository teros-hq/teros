import { isCloudEdition } from '@teros/shared';
import type { Db } from 'mongodb';
import { applySocialSignIn } from '../../auth/social-sign-in-config';
import { currentSystemKeyVersion, systemKey } from '../../auth/user-keys';
import { config } from '../../config';
import { setInstallSettingsSource } from '../../secrets/install-settings';
import type { SecretsManager } from '../../secrets/secrets-manager';
import { createLocalServiceAgent } from '../local-services/agent-client';
import { LocalServiceManager } from '../local-services/manager';
import { localWhisperBinding } from '../transcription/local-whisper';
import { setLocalServiceEnsurer } from '../transcription/TranscriptionProviderFactory';
import type { DefaultProviderResolver } from './feature-checks';
import { InstallSettingsStore } from './install-settings-store';
import { getSetupService, initSetupService, type SetupService } from './setup-service';

export function bootLocalServices(secretsManager: SecretsManager, store: InstallSettingsStore): LocalServiceManager | null {
  if (isCloudEdition()) return null;
  if ((process.env.CONTAINER_PROVIDER || '').toLowerCase() === 'kubernetes') return null;
  const manager = new LocalServiceManager(createLocalServiceAgent());
  manager.register(localWhisperBinding({ secretsManager, store }));
  setLocalServiceEnsurer(async (id) => {
    if (manager.has(id)) await manager.ensure(id);
  });
  return manager;
}

export function bootSetupService(db: Db, secretsManager: SecretsManager, providers?: DefaultProviderResolver): SetupService {
  const existing = getSetupService();
  if (existing) return existing;
  let store: InstallSettingsStore | null = null;
  let localServices: LocalServiceManager | null = null;
  if (!isCloudEdition()) {
    store = new InstallSettingsStore(db, systemKey, currentSystemKeyVersion);
    setInstallSettingsSource(store);
    localServices = bootLocalServices(secretsManager, store);
  }
  const service = initSetupService({ db, secretsManager, store, providers, localServices });
  store
    ?.load()
    .then(() => applySocialSignIn(db, secretsManager, config.server.port))
    .then(() => service.refreshOAuthApps())
    .then(() => localServices?.boot())
    .catch((err) => console.error('[install-settings] load failed:', err?.message ?? err));
  return service;
}
