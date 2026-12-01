import type { SetupTestCode } from '@teros/shared';
import { ElevenLabsTranscriptionProvider } from '../transcription/ElevenLabsTranscriptionProvider';
import { SELF_TEST_CLIP } from '../transcription/local-whisper';
import { isUnreachable } from '../transcription/TranscriptionProviderFactory';
import { WhisperTranscriptionProvider } from '../transcription/WhisperTranscriptionProvider';
import type { TestOutcome } from './forms';

export const VOICE_TEST_TIMEOUT_MS = 30_000;

export interface VoiceTestTarget {
  provider: 'whisper' | 'elevenlabs';
  baseUrl?: string;
  model?: string;
  apiKey?: string;
}

export function voiceFailure(err: any, target: VoiceTestTarget): { code: SetupTestCode; detail: string } {
  const message = String(err?.message ?? err);
  const host = hostOf(target);
  if (err?.name === 'VoiceTestTimeout') return { code: 'timeout', detail: `timeout · ${host}` };
  if (isUnreachable(err)) {
    const reason = String(err?.cause?.code ?? err?.code ?? '') || 'unreachable';
    return { code: 'unreachable', detail: `${reason} · ${host}` };
  }
  const status = /\b(?:error:?\s*)(\d{3})\b/.exec(message)?.[1];
  if (status === '401' || status === '403') return { code: 'refused', detail: message.slice(0, 300) };
  if (status === '404' || /model.*(not found|does not exist|invalid)/i.test(message)) {
    return { code: /model/i.test(message) ? 'model' : 'address', detail: message.slice(0, 300) };
  }
  if (status === '400' || status === '422') return { code: /model/i.test(message) ? 'model' : 'other', detail: message.slice(0, 300) };
  if (status === '429') return { code: 'quota', detail: message.slice(0, 300) };
  return { code: 'other', detail: message.slice(0, 300) };
}

function hostOf(target: VoiceTestTarget): string {
  if (target.provider === 'elevenlabs') return 'api.elevenlabs.io';
  try {
    return new URL(target.baseUrl || 'https://api.openai.com/v1').host;
  } catch {
    return target.baseUrl ?? '';
  }
}

function withTimeout<T>(run: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { name: 'VoiceTestTimeout' })), ms);
  });
  return Promise.race([run, limit]).finally(() => clearTimeout(timer));
}

export async function runVoiceTest(
  target: VoiceTestTarget,
  clip: string = SELF_TEST_CLIP,
  timeoutMs: number = VOICE_TEST_TIMEOUT_MS,
): Promise<TestOutcome> {
  const started = Date.now();
  try {
    if (target.provider === 'elevenlabs' && !target.apiKey) {
      return { ok: false, message: 'No key', code: 'refused', detail: 'no key' };
    }
    const provider =
      target.provider === 'elevenlabs'
        ? new ElevenLabsTranscriptionProvider({ apiKey: target.apiKey ?? '' })
        : new WhisperTranscriptionProvider({ apiKey: target.apiKey ?? '', model: target.model, baseUrl: target.baseUrl });
    const result = await withTimeout(provider.transcribe(clip, { languageCode: 'en' }), timeoutMs);
    const text = (result.text ?? '').trim();
    if (!text) return { ok: false, message: 'Empty transcript', code: 'empty', detail: 'empty transcript' };
    return { ok: true, message: text.slice(0, 200), ms: Date.now() - started };
  } catch (err: any) {
    const { code, detail } = voiceFailure(err, target);
    return { ok: false, message: detail, code, detail };
  }
}
