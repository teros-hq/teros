import { isEmailAddress, type SetupField, type SetupFieldOption, type SetupFieldShowWhen } from '@teros/shared';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import type { Db } from 'mongodb';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  applySocialSignIn,
  SOCIAL_SIGN_IN_PROVIDERS,
  signInSettingName,
  type SocialSignInProvider,
} from '../../auth/social-sign-in-config';
import { config } from '../../config';
import type { SettingKind } from '../../secrets/install-settings';
import type { SecretsManager } from '../../secrets/secrets-manager';
import type { McpCatalogEntry } from '../../types/database';
import { ElevenLabsTranscriptionProvider } from '../transcription/ElevenLabsTranscriptionProvider';
import { WhisperTranscriptionProvider } from '../transcription/WhisperTranscriptionProvider';
import { memoryForm } from './memory-form';

export interface FieldDef {
  key: string;
  label: string;
  secret: boolean;
  required: boolean;
  placeholder?: string;
  defaultValue?: string;
  options?: SetupFieldOption[];
  showWhen?: SetupFieldShowWhen;
}

export interface TestWarning {
  code: string;
  params?: Record<string, string>;
}

export interface TestOutcome {
  ok: boolean;
  message: string;
  ms?: number;
  warning?: TestWarning;
}

export interface TestContext {
  current?: Record<string, any>;
  adminEmail?: string;
}

export interface ApplyContext {
  db: Db;
  secretsManager: SecretsManager;
}

export type Fetch = typeof fetch;

export interface SetupForm {
  id: string;
  kind: SettingKind;
  name: string;
  fields: FieldDef[];
  testable: boolean;
  toStored(values: Record<string, string>): Record<string, any>;
  fromStored(stored: Record<string, any> | undefined): Record<string, string>;
  test?(values: Record<string, string>, fetchImpl: Fetch, context?: TestContext): Promise<TestOutcome>;
  apply?(context: ApplyContext): void;
}

function trimmed(values: Record<string, string>, key: string): string {
  return (values[key] ?? '').trim();
}

function silentWav(seconds = 1, rate = 16000): Buffer {
  const samples = seconds * rate;
  const buf = Buffer.alloc(44 + samples * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + samples * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(samples * 2, 40);
  return buf;
}

async function timed(run: () => Promise<string | void>): Promise<TestOutcome> {
  const started = Date.now();
  try {
    const note = await run();
    return { ok: true, message: note || 'ok', ms: Date.now() - started };
  } catch (err: any) {
    return { ok: false, message: String(err?.message ?? err).slice(0, 400) };
  }
}

async function expectOk(res: Response, what: string): Promise<void> {
  if (res.ok) return;
  const body = (await res.text().catch(() => '')).slice(0, 200);
  throw new Error(`${what} answered HTTP ${res.status}${body ? `: ${body}` : ''}`);
}

export const VOICE_NOTES_FORM: SetupForm = {
  id: 'voice.notes',
  kind: 'system',
  name: 'transcription',
  testable: true,
  fields: [
    {
      key: 'provider',
      label: 'Service',
      secret: false,
      required: true,
      defaultValue: 'whisper',
      options: [
        { value: 'whisper', label: 'OpenAI-compatible (OpenAI, Groq, NaN, a local Whisper server)' },
        { value: 'elevenlabs', label: 'ElevenLabs Scribe' },
      ],
    },
    {
      key: 'baseUrl',
      label: 'Address',
      secret: false,
      required: false,
      placeholder: 'https://api.openai.com/v1',
      defaultValue: 'https://api.openai.com/v1',
      showWhen: { key: 'provider', values: ['whisper'] },
    },
    {
      key: 'model',
      label: 'Model',
      secret: false,
      required: false,
      placeholder: 'whisper-1',
      defaultValue: 'whisper-1',
      showWhen: { key: 'provider', values: ['whisper'] },
    },
    { key: 'apiKey', label: 'Key', secret: true, required: true },
  ],
  toStored(values) {
    const provider = trimmed(values, 'provider') === 'elevenlabs' ? 'elevenlabs' : 'whisper';
    if (provider === 'elevenlabs') return { provider, elevenlabs: { apiKey: trimmed(values, 'apiKey') } };
    return {
      provider,
      whisper: {
        baseUrl: trimmed(values, 'baseUrl') || 'https://api.openai.com/v1',
        model: trimmed(values, 'model') || 'whisper-1',
        apiKey: trimmed(values, 'apiKey'),
      },
    };
  },
  fromStored(stored): Record<string, string> {
    if (!stored) return {};
    if (stored.provider === 'elevenlabs') return { provider: 'elevenlabs', apiKey: stored.elevenlabs?.apiKey ?? '' };
    return {
      provider: 'whisper',
      baseUrl: stored.whisper?.baseUrl ?? '',
      model: stored.whisper?.model ?? '',
      apiKey: stored.whisper?.apiKey ?? '',
    };
  },
  async test(values) {
    const stored = this.toStored(values);
    return timed(async () => {
      const dir = mkdtempSync(join(tmpdir(), 'teros-voice-test-'));
      const file = join(dir, 'silence.wav');
      try {
        writeFileSync(file, silentWav());
        const provider =
          stored.provider === 'elevenlabs'
            ? new ElevenLabsTranscriptionProvider({ apiKey: stored.elevenlabs.apiKey })
            : new WhisperTranscriptionProvider({
                apiKey: stored.whisper.apiKey,
                model: stored.whisper.model,
                baseUrl: stored.whisper.baseUrl,
              });
        await provider.transcribe(file);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  },
};

export const MEMORY_FORM: SetupForm = memoryForm();

const PERPLEXITY_TEST = async (values: Record<string, string>, fetchImpl: Fetch): Promise<TestOutcome> =>
  timed(async () => {
    await expectOk(
      await fetchImpl('https://api.perplexity.ai/chat/completions', {
        method: 'POST',
        headers: { authorization: `Bearer ${trimmed(values, 'APIKEY')}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'sonar', max_tokens: 1, messages: [{ role: 'user', content: 'ping' }] }),
      }),
      'Perplexity',
    );
  });

const APP_TESTS: Record<string, SetupForm['test']> = {
  'mca.perplexity': PERPLEXITY_TEST,
};

function labelOf(key: string): string {
  return key
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
}

function isSecretKey(key: string): boolean {
  return /secret|password|token|key/i.test(key);
}

export function appKeyForm(entry: McpCatalogEntry): SetupForm | null {
  if (entry.auth?.type !== 'apikey' || !entry.systemSecrets?.length) return null;
  const keys = entry.systemSecrets;
  const test = APP_TESTS[entry.mcaId];
  return {
    id: `app.${entry.mcaId}`,
    kind: 'mca',
    name: entry.mcaId,
    testable: !!test,
    fields: keys.map((key) => ({ key, label: labelOf(key), secret: isSecretKey(key), required: true })),
    toStored(values) {
      return Object.fromEntries(keys.map((k) => [k, trimmed(values, k)]));
    },
    fromStored(stored) {
      return Object.fromEntries(keys.map((k) => [k, String(stored?.[k] ?? '')]));
    },
    ...(test ? { test } : {}),
  };
}

export const EMAIL_FORM: SetupForm = {
  id: 'email',
  kind: 'system',
  name: 'email',
  testable: true,
  fields: [
    { key: 'resendApiKey', label: 'Resend API key', secret: true, required: true, placeholder: 're_...' },
    { key: 'fromEmail', label: 'Sender address', secret: false, required: true, placeholder: 'teros@your-domain.com' },
    { key: 'fromName', label: 'Sender name', secret: false, required: false, defaultValue: 'Teros' },
  ],
  toStored(values) {
    return {
      resendApiKey: trimmed(values, 'resendApiKey'),
      fromEmail: trimmed(values, 'fromEmail'),
      fromName: trimmed(values, 'fromName') || 'Teros',
    };
  },
  fromStored(stored) {
    return {
      resendApiKey: String(stored?.resendApiKey ?? ''),
      fromEmail: String(stored?.fromEmail ?? ''),
      fromName: String(stored?.fromName ?? ''),
    };
  },
  async test(values, fetchImpl, context) {
    const stored = this.toStored(values);
    return timed(async () => {
      if (!isEmailAddress(stored.fromEmail)) throw new Error(`'${stored.fromEmail}' is not an email address.`);
      const to = context?.adminEmail;
      if (!to) throw new Error('Your account has no email address to send the test message to.');
      const base = (process.env.RESEND_BASE_URL || 'https://api.resend.com').replace(/\/$/, '');
      const res = await fetchImpl(`${base}/emails`, {
        method: 'POST',
        headers: { authorization: `Bearer ${stored.resendApiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          from: `${stored.fromName} <${stored.fromEmail}>`,
          to: [to],
          subject: 'Teros test email',
          text: 'This Teros can send email. Password reset codes, sign-up codes and invitations will come from this address.',
        }),
      });
      await expectOk(res, 'Resend');
      return to;
    });
  },
};

export function signInForm(provider: SocialSignInProvider): SetupForm {
  const tenant = provider === 'microsoft';
  return {
    id: `signin.${provider}`,
    kind: 'system',
    name: signInSettingName(provider),
    testable: false,
    fields: [
      { key: 'REDIRECT_URI', label: 'Redirect address', secret: false, required: true },
      { key: 'CLIENT_ID', label: 'Client ID', secret: false, required: true },
      { key: 'CLIENT_SECRET', label: 'Client secret', secret: true, required: true },
      ...(tenant ? [{ key: 'TENANT_ID', label: 'Tenant', secret: false, required: false, defaultValue: 'common' }] : []),
    ],
    toStored(values) {
      return {
        clientId: trimmed(values, 'CLIENT_ID'),
        clientSecret: trimmed(values, 'CLIENT_SECRET'),
        redirectUri: trimmed(values, 'REDIRECT_URI'),
        ...(tenant ? { tenantId: trimmed(values, 'TENANT_ID') || 'common' } : {}),
      };
    },
    fromStored(stored) {
      return {
        REDIRECT_URI: String(stored?.redirectUri ?? ''),
        CLIENT_ID: String(stored?.clientId ?? ''),
        CLIENT_SECRET: String(stored?.clientSecret ?? ''),
        ...(tenant ? { TENANT_ID: String(stored?.tenantId ?? '') } : {}),
      };
    },
    apply({ db, secretsManager }) {
      applySocialSignIn(db, secretsManager, config.server.port);
    },
  };
}

export const FEATURE_FORMS: Record<string, SetupForm> = {
  [VOICE_NOTES_FORM.id]: VOICE_NOTES_FORM,
  [MEMORY_FORM.id]: MEMORY_FORM,
  [EMAIL_FORM.id]: EMAIL_FORM,
  ...Object.fromEntries(SOCIAL_SIGN_IN_PROVIDERS.map((p) => [`signin.${p}`, signInForm(p)])),
};

export function fieldsFor(form: SetupForm, stored: Record<string, any> | undefined): SetupField[] {
  const current = form.fromStored(stored);
  return form.fields.map((f) => {
    const value = current[f.key] ?? '';
    return {
      key: f.key,
      label: f.label,
      secret: f.secret,
      required: f.required,
      isSet: value !== '',
      ...(f.secret ? {} : { value: value || f.defaultValue || '' }),
      ...(f.placeholder ? { placeholder: f.placeholder } : {}),
      ...(f.options ? { options: f.options } : {}),
      ...(f.showWhen ? { showWhen: f.showWhen } : {}),
    };
  });
}

export function mergeSecrets(
  form: SetupForm,
  values: Record<string, string>,
  stored: Record<string, any> | undefined,
): Record<string, string> {
  const previous = form.fromStored(stored);
  const merged: Record<string, string> = {};
  for (const f of form.fields) {
    const typed = (values[f.key] ?? '').trim();
    merged[f.key] = f.secret && typed === '' ? (previous[f.key] ?? '') : typed;
  }
  return merged;
}

export function isFieldShown(field: Pick<FieldDef, 'showWhen'>, values: Record<string, string>): boolean {
  if (!field.showWhen) return true;
  return field.showWhen.values.includes((values[field.showWhen.key] ?? '').trim());
}

export function missingRequired(form: SetupForm, values: Record<string, string>): string[] {
  return form.fields
    .filter((f) => f.required && isFieldShown(f, values) && !(values[f.key] ?? '').trim())
    .map((f) => f.label);
}

export function oauthClientForm(provider: string, settingName: string): SetupForm {
  const keys = ['CLIENT_ID', 'CLIENT_SECRET', 'REDIRECT_URI'];
  return {
    id: `oauth.${provider}`,
    kind: 'system',
    name: settingName,
    testable: false,
    fields: [
      { key: 'REDIRECT_URI', label: 'Redirect address', secret: false, required: true },
      { key: 'CLIENT_ID', label: 'Client ID', secret: false, required: true },
      { key: 'CLIENT_SECRET', label: 'Client secret', secret: true, required: true },
    ],
    toStored(values) {
      return Object.fromEntries(keys.map((k) => [k, trimmed(values, k)]));
    },
    fromStored(stored) {
      return Object.fromEntries(keys.map((k) => [k, String(stored?.[k] ?? '')]));
    },
  };
}
