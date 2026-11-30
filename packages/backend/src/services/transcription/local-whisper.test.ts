import { afterEach, describe, expect, test } from 'bun:test';
import { isCloudEdition } from '@teros/shared';
import { existsSync, statSync } from 'fs';
import { voiceNotesState } from '../setup/feature-checks';
import {
  currentLocalWhisperUrl,
  isLocalWhisperSetting,
  localWhisperBinding,
  localWhisperSetting,
  runWhisperSelfTest,
  SELF_TEST_CLIP,
} from './local-whisper';
import type { ITranscriptionProvider } from './ITranscriptionProvider';
import {
  LocalServiceProvider,
  setLocalServiceEnsurer,
  TranscriptionProviderFactory,
} from './TranscriptionProviderFactory';

function secrets(values: Record<string, any>) {
  return { system: (name: string) => values[name] } as any;
}

const servers: Array<{ stop(): void }> = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop();
  setLocalServiceEnsurer(null);
});

function fakeWhisper(text: string) {
  const seen: Array<{ auth: string | null; model: string | null; path: string; vad: string | null }> = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const form = await req.formData();
      seen.push({ auth: req.headers.get('authorization'), model: String(form.get('model')), path: new URL(req.url).pathname, vad: form.get('vad_filter') as string | null });
      return Response.json({ text, language: 'en', duration: 3.2 });
    },
  });
  servers.push(server);
  return { url: `http://127.0.0.1:${server.port}`, seen };
}

describe('local Whisper setting', () => {
  test('points voice notes at the service with its own key, model and size', () => {
    expect(localWhisperSetting({ baseUrl: 'http://teros-svc-whisper:8000', apiKey: 'k', variant: 'small' })).toEqual({
      provider: 'whisper',
      whisper: {
        baseUrl: 'http://teros-svc-whisper:8000/v1',
        model: 'Systran/faster-whisper-small',
        apiKey: 'k',
        local: 'whisper',
        variant: 'small',
      },
    });
  });

  test('a setting saved by an earlier version on port 8000 reaches the service on its port of the map', () => {
    expect(currentLocalWhisperUrl('http://teros-svc-whisper:8000/v1')).toBe('http://teros-svc-whisper:10013/v1');
    expect(currentLocalWhisperUrl('http://teros-2-svc-whisper:10013/v1')).toBe('http://teros-2-svc-whisper:10013/v1');
    expect(currentLocalWhisperUrl('http://127.0.0.1:10031/v1')).toBe('http://127.0.0.1:10031/v1');
  });

  test.if(!isCloudEdition())('the row is Ready with no OpenAI key and names the size and the machine', () => {
    const sm = secrets({ transcription: localWhisperSetting({ baseUrl: 'http://x:8000', apiKey: 'k', variant: 'small' }) });
    expect(voiceNotesState(sm)).toEqual({ ready: true, provider: 'whisper', model: 'small', local: true });
    expect(TranscriptionProviderFactory.create(sm, { provider: 'whisper' })).toBeInstanceOf(LocalServiceProvider);
  });

  test('the built-in clip ships with the backend and is short', () => {
    expect(existsSync(SELF_TEST_CLIP)).toBe(true);
    expect(statSync(SELF_TEST_CLIP).size).toBeLessThan(150_000);
  });
});

describe('self-test', () => {
  test('passes when the clip comes back as the words it holds', async () => {
    const svc = fakeWhisper('And so, my fellow Americans.');
    await expect(runWhisperSelfTest({ baseUrl: svc.url, apiKey: 'secret-key', variant: 'small' })).resolves.toContain('fellow');
    expect(svc.seen[0]).toEqual({ auth: 'Bearer secret-key', model: 'Systran/faster-whisper-small', path: '/v1/audio/transcriptions', vad: 'false' });
  });

  test('fails with what came back when the words are not there', async () => {
    const svc = fakeWhisper('');
    await expect(runWhisperSelfTest({ baseUrl: svc.url, apiKey: 'k', variant: 'small' })).rejects.toThrow('The test clip came back empty');
  });
});

describe('binding', () => {
  test('activate keeps language and vocabulary, deactivate clears only a local setting', async () => {
    const stored: Record<string, any> = { transcription: { languageCode: 'es', vocabulary: ['Teros'], provider: 'whisper', whisper: { baseUrl: 'https://api.openai.com/v1' } } };
    const store = {
      getOwn: (_k: 'system', n: string) => stored[n],
      save: async (_k: 'system', n: string, v: Record<string, any>) => {
        stored[n] = v;
      },
      clear: async (_k: 'system', n: string) => {
        delete stored[n];
      },
    };
    const b = localWhisperBinding({ secretsManager: secrets(stored), store });
    expect(b.isActive()).toBe(false);
    await b.deactivate();
    expect(stored.transcription).toBeDefined();
    await b.activate({ baseUrl: 'http://teros-svc-whisper:8000', apiKey: 'k', variant: 'medium', userId: 'u' });
    expect(stored.transcription.languageCode).toBe('es');
    expect(stored.transcription.vocabulary).toEqual(['Teros']);
    expect(stored.transcription.whisper.model).toBe('Systran/faster-whisper-medium');
    expect(isLocalWhisperSetting(stored.transcription)).toBe(true);
    expect(b.isActive()).toBe(true);
    await b.deactivate();
    expect(stored.transcription).toBeUndefined();
  });
});

describe('on demand', () => {
  test('a note that finds the service down starts it and is transcribed, not failed', async () => {
    let calls = 0;
    const inner: ITranscriptionProvider = {
      async transcribe() {
        calls++;
        if (calls === 1) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
        return { text: 'hola', metadata: {} } as any;
      },
      getProviderInfo: () => ({ name: 'w', supportsLanguageDetection: true, supportsDiarization: false, supportsTimestamps: true }),
    };
    const ensured: string[] = [];
    setLocalServiceEnsurer(async (id) => {
      ensured.push(id);
    });
    const p = new LocalServiceProvider(inner, 'whisper');
    expect((await p.transcribe('/tmp/x.webm')).text).toBe('hola');
    expect(ensured).toEqual(['whisper']);
  });

  test('other errors are not retried', async () => {
    const inner: ITranscriptionProvider = {
      async transcribe() {
        throw new Error('Whisper API error: 401 - bad key');
      },
      getProviderInfo: () => ({ name: 'w', supportsLanguageDetection: true, supportsDiarization: false, supportsTimestamps: true }),
    };
    let ensured = 0;
    setLocalServiceEnsurer(async () => {
      ensured++;
    });
    await expect(new LocalServiceProvider(inner, 'whisper').transcribe('/tmp/x')).rejects.toThrow('401');
    expect(ensured).toBe(0);
  });
});
