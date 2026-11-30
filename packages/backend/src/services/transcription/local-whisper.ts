import { fileURLToPath } from 'url';
import type { SecretsManager } from '../../secrets/secrets-manager';
import { variantOf, WHISPER_SERVICE } from '../local-services/catalog';
import type { LocalServiceBinding } from '../local-services/manager';
import { WhisperTranscriptionProvider } from './WhisperTranscriptionProvider';

export const LOCAL_WHISPER_ID = WHISPER_SERVICE.id;

export const SELF_TEST_CLIP = fileURLToPath(new URL('./assets/selftest-clip.wav', import.meta.url));

const EXPECTED = /fellow\s+americans/i;

export const LOCAL_WHISPER_FIELDS: Record<string, string> = { vad_filter: 'false' };

export interface SettingWriter {
  getOwn(kind: 'system', name: string): Record<string, any> | undefined;
  save(kind: 'system', name: string, values: Record<string, any>, userId: string): Promise<void>;
  clear(kind: 'system', name: string): Promise<void>;
}

export function isLocalWhisperSetting(setting: Record<string, any> | undefined | null): boolean {
  return setting?.provider === 'whisper' && setting?.whisper?.local === LOCAL_WHISPER_ID;
}

export function localWhisperSetting(params: { baseUrl: string; apiKey: string; variant: string }): Record<string, any> {
  const variant = variantOf(WHISPER_SERVICE, params.variant);
  if (!variant) throw new Error(`Unknown Whisper size ${params.variant}`);
  return {
    provider: 'whisper',
    whisper: {
      baseUrl: `${params.baseUrl.replace(/\/$/, '')}${WHISPER_SERVICE.apiPath}`,
      model: variant.model,
      apiKey: params.apiKey,
      local: LOCAL_WHISPER_ID,
      variant: variant.id,
    },
  };
}

export function currentLocalWhisperUrl(stored: string): string {
  const url = new URL(stored);
  if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') url.port = String(WHISPER_SERVICE.containerPort);
  return url.toString().replace(/\/$/, '');
}

export async function runWhisperSelfTest(
  params: { baseUrl: string; apiKey: string; variant: string },
  clip = SELF_TEST_CLIP,
): Promise<string> {
  const setting = localWhisperSetting(params);
  const provider = new WhisperTranscriptionProvider({
    apiKey: setting.whisper.apiKey,
    model: setting.whisper.model,
    baseUrl: setting.whisper.baseUrl,
    extraFields: LOCAL_WHISPER_FIELDS,
  });
  const result = await provider.transcribe(clip, { languageCode: 'en' });
  const text = (result.text ?? '').trim();
  if (!EXPECTED.test(text)) {
    throw new Error(text ? `The test clip came back as "${text.slice(0, 120)}"` : 'The test clip came back empty');
  }
  return text;
}

export function localWhisperBinding(deps: {
  secretsManager: SecretsManager;
  store: SettingWriter;
  selfTest?: typeof runWhisperSelfTest;
}): LocalServiceBinding {
  return {
    id: LOCAL_WHISPER_ID,
    isActive: () => isLocalWhisperSetting(deps.secretsManager.system<Record<string, any>>('transcription')),
    async selfTest(params) {
      await (deps.selfTest ?? runWhisperSelfTest)(params);
    },
    async activate(params) {
      const previous = deps.store.getOwn('system', 'transcription') ?? {};
      const next = localWhisperSetting(params);
      const keep = Object.fromEntries(
        Object.entries(previous).filter(([k]) => k === 'languageCode' || k === 'vocabulary'),
      );
      await deps.store.save('system', 'transcription', { ...keep, ...next }, params.userId);
    },
    async deactivate() {
      if (isLocalWhisperSetting(deps.store.getOwn('system', 'transcription'))) {
        await deps.store.clear('system', 'transcription');
      }
    },
  };
}
