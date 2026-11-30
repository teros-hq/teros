import type { Requirement, RequirementSource, TerosEdition } from '@teros/shared';
import type { Db } from 'mongodb';
import { COLLECTIONS, collection } from '../../db';
import type { SignInMethods } from '../../auth/sign-in-methods';
import { signInSettingName, socialSignInFromFile } from '../../auth/social-sign-in-config';
import {
  DEFAULT_EMBEDDINGS_BASE_URL,
  type MemoryReadiness,
  MEMORY_MCA_ID,
  readMemorySettings,
} from '../../mca-actions/memory-settings';
import type { SecretsManager } from '../../secrets/secrets-manager';
import { emailSender, isEmailConfigured } from '../email-service';
import { TranscriptionProviderFactory } from '../transcription/TranscriptionProviderFactory';
import { secretSource } from './sources';
import { providerOwnerFilter } from '../instance-providers';

export interface RuntimeProbeResult {
  ok: boolean;
  builtIn?: boolean;
  detail?: string;
  images?: Record<string, boolean> | null;
}

export interface RuntimeNeed {
  image: string;
  apps: string[];
  required: boolean;
}

export const DEFAULT_RUNTIME_IMAGE = 'teros/mca-runtime:latest';
const PULLABLE_RUNTIME_IMAGES = new Set([
  'teros/mca-runtime:latest',
  'teros/mca-runtime-bash:latest',
  'teros/mca-runtime-playwright:latest',
]);
export const PULL_RUNTIMES_COMMAND = './docker/pull-runtimes.sh';
export const BUILD_RUNTIMES_COMMAND = './scripts/build-mca-runtimes.sh';

export function normalizeImage(image: string): string {
  const last = image.split('/').pop() ?? image;
  return last.includes(':') ? image : `${image}:latest`;
}

export function runtimeFixCommand(missing: readonly string[]): string {
  return missing.every((image) => PULLABLE_RUNTIME_IMAGES.has(image)) ? PULL_RUNTIMES_COMMAND : BUILD_RUNTIMES_COMMAND;
}

export interface FeatureCheckDeps {
  db: Db;
  secretsManager: SecretsManager;
  edition: TerosEdition;
  userId: string;
  probeRuntime: (images?: string[]) => Promise<RuntimeProbeResult>;
  runtimeNeeds?: () => Promise<RuntimeNeed[]>;
  signInMethods: () => SignInMethods;
  backgroundReady: () => Promise<BackgroundModelState | boolean>;
  memoryReadiness: () => Promise<MemoryReadiness>;
}

export interface BackgroundModelState {
  ready: boolean;
  provider?: string;
  model?: string;
}

export interface DefaultProviderResolver {
  resolveUserDefaultProvider(userId: string): Promise<{
    provider: { providerType: string; displayName?: string };
    model?: { modelId: string; name?: string; modelString?: string };
  } | null>;
}

type FeatureCheck = (deps: FeatureCheckDeps) => Promise<Requirement> | Requirement;

const SYSTEM_FILE = (name: string) => `.secrets/system/${name}.json`;
const APP_FILE = (mcaId: string) => `.secrets/mcas/${mcaId}/credentials.json`;

function joinSources(sources: RequirementSource[]): RequirementSource {
  if (sources.includes('file')) return 'file';
  if (sources.includes('product')) return 'product';
  return 'none';
}

export async function checkDefaultModel(deps: FeatureCheckDeps): Promise<Requirement> {
  const count = await collection(deps.db, COLLECTIONS.userProviders).countDocuments({ ...(await providerOwnerFilter(deps.db, deps.userId)), status: 'active' }, { limit: 1 });
  const ready = count > 0;
  return {
    id: 'model.default',
    kind: 'feature',
    title: 'Model provider',
    level: 'required',
    who: 'person',
    state: ready ? 'ready' : 'missing',
    source: ready ? 'product' : 'none',
    ...(ready ? {} : { reason: { code: 'no_provider' } }),
    fix: { kind: 'open', where: 'providers' },
  };
}

export async function personBackgroundModel(
  db: Db,
  providers: DefaultProviderResolver | null | undefined,
  userId: string,
): Promise<BackgroundModelState> {
  if (!providers) return { ready: false };
  const resolved = await providers.resolveUserDefaultProvider(userId);
  if (!resolved?.model) return { ready: false };
  if (resolved.provider.providerType === 'teros') {
    const { getUserTerosProviderConfig } = await import('../billing-gate');
    const cfg = await getUserTerosProviderConfig(db, userId).catch(() => null);
    if (!cfg?.sizes || !cfg.failover) return { ready: false };
  }
  return {
    ready: true,
    provider: resolved.provider.displayName || resolved.provider.providerType,
    model: resolved.model.modelString || resolved.model.name || resolved.model.modelId,
  };
}

function asBackgroundState(value: BackgroundModelState | boolean): BackgroundModelState {
  return typeof value === 'boolean' ? { ready: value } : value;
}

export async function checkBackgroundModel(deps: FeatureCheckDeps): Promise<Requirement> {
  const state = asBackgroundState(await deps.backgroundReady().catch(() => false));
  const detail = [state.provider, state.model].filter(Boolean).join(' · ');
  return {
    id: 'model.background',
    kind: 'feature',
    title: 'Background model',
    level: 'recommended',
    who: 'operator',
    state: state.ready ? 'ready' : 'missing',
    source: state.ready ? 'product' : 'none',
    ...(state.ready ? (detail ? { detail } : {}) : { reason: { code: 'background_no_provider' } }),
    fix: { kind: 'open', where: 'providers' },
  };
}

const MEMORY_REASON: Record<Exclude<MemoryReadiness['state'], 'ready'>, string> = {
  'not-configured': 'memory_not_set',
  'qdrant-unreachable': 'memory_qdrant_unreachable',
  'embeddings-unreachable': 'memory_embeddings_unreachable',
  'embeddings-size-mismatch': 'memory_size_mismatch',
};

export async function checkMemory(deps: FeatureCheckDeps): Promise<Requirement> {
  const source = secretSource(deps.secretsManager, 'mca', MEMORY_MCA_ID);
  const settings = readMemorySettings(deps.secretsManager);
  const readiness = await deps.memoryReadiness().catch(
    (err: any): MemoryReadiness => ({ state: 'qdrant-unreachable', reason: String(err?.message ?? err) }),
  );
  const ready = readiness.state === 'ready';
  const params: Record<string, string> = settings
    ? {
        qdrantUrl: settings.qdrantUrl,
        url: settings.embeddingsBaseUrl ?? DEFAULT_EMBEDDINGS_BASE_URL,
        model: settings.embeddingsModel,
        size: String(settings.vectorSize),
      }
    : {};
  const actual = /returns (\d+)-dimension/.exec(readiness.reason)?.[1];
  if (actual) params.actual = actual;
  return {
    id: 'memory',
    kind: 'feature',
    title: 'Memory',
    level: 'recommended',
    who: 'operator',
    state: ready ? 'ready' : readiness.state === 'not-configured' ? 'missing' : 'broken',
    source,
    ...(ready && settings
      ? { detail: `${settings.embeddingsModel} · ${settings.vectorSize}` }
      : ready
        ? {}
        : { reason: { code: MEMORY_REASON[readiness.state as keyof typeof MEMORY_REASON], params } }),
    fix: { kind: 'form', where: 'setup/memory' },
    files: [APP_FILE(MEMORY_MCA_ID)],
  };
}

export function voiceNotesState(secretsManager: SecretsManager): {
  ready: boolean;
  code?: string;
  provider?: string;
  model?: string;
  local?: boolean;
} {
  let provider: string;
  try {
    provider = TranscriptionProviderFactory.getDefaultProvider(secretsManager);
  } catch {
    return { ready: false, code: 'voice_no_provider' };
  }
  try {
    TranscriptionProviderFactory.create(secretsManager, { provider: provider as 'whisper' | 'elevenlabs' });
  } catch {
    return { ready: false, code: 'voice_no_key', provider };
  }
  const whisper = provider === 'whisper' ? (secretsManager.system('transcription') as any)?.whisper : undefined;
  if (whisper?.local) return { ready: true, provider, model: whisper.variant || whisper.model, local: true };
  const model = provider === 'whisper' ? whisper?.model || 'whisper-1' : undefined;
  return { ready: true, provider, model };
}

export function checkVoiceNotes(deps: FeatureCheckDeps): Requirement {
  const state = voiceNotesState(deps.secretsManager);
  const sources = [
    secretSource(deps.secretsManager, 'system', 'transcription'),
    secretSource(deps.secretsManager, 'system', state.provider === 'elevenlabs' ? 'elevenlabs' : 'openai'),
  ];
  return {
    id: 'voice.notes',
    kind: 'feature',
    title: 'Voice notes',
    level: 'recommended',
    who: 'operator',
    state: state.ready ? 'ready' : 'missing',
    source: joinSources(sources),
    ...(state.ready
      ? {
          detail: [state.provider === 'whisper' ? 'Whisper' : 'ElevenLabs', state.model, state.local ? 'this machine' : '']
            .filter(Boolean)
            .join(' · '),
        }
      : { reason: { code: state.code!, ...(state.provider ? { params: { provider: state.provider } } : {}) } }),
    fix: { kind: 'form', where: 'setup/voice.notes' },
    files: [SYSTEM_FILE('transcription'), SYSTEM_FILE(state.provider === 'elevenlabs' ? 'elevenlabs' : 'openai')],
  };
}

function describeImages(needs: RuntimeNeed[]): string {
  return needs.map((n) => (n.apps.length > 0 ? `${n.image} (${n.apps.join(', ')})` : n.image)).join(', ');
}

export async function checkAppRuntime(deps: FeatureCheckDeps): Promise<Requirement> {
  const needs = deps.runtimeNeeds ? await deps.runtimeNeeds().catch(() => [] as RuntimeNeed[]) : [];
  const probe: RuntimeProbeResult = await deps
    .probeRuntime(needs.map((n) => n.image))
    .catch((err: any) => ({ ok: false, detail: String(err?.message ?? err) }));
  const base = {
    id: 'apps.runtime',
    kind: 'feature' as const,
    title: 'App runtime',
    level: 'recommended' as const,
    who: 'operator' as const,
    source: 'built-in' as const,
  };
  if (!probe.ok) {
    return {
      ...base,
      state: 'broken',
      reason: { code: 'runtime_unreachable', ...(probe.detail ? { params: { detail: probe.detail } } : {}) },
    };
  }
  if (probe.images === null && needs.length > 0) {
    return {
      ...base,
      state: 'missing',
      reason: { code: 'runtime_images_unknown', params: { images: needs.map((n) => n.image).join(', ') } },
    };
  }
  const images = probe.images ?? {};
  const absent = probe.images ? needs.filter((n) => images[n.image] !== true) : [];
  const required = absent.filter((n) => n.required);
  if (required.length > 0) {
    const command = runtimeFixCommand(required.map((n) => n.image));
    return {
      ...base,
      state: 'broken',
      reason: { code: 'runtime_images_missing', params: { images: describeImages(required), command } },
      fix: { kind: 'run', where: command },
    };
  }
  if (absent.length > 0) {
    const command = runtimeFixCommand(absent.map((n) => n.image));
    return {
      ...base,
      state: 'ready',
      reason: { code: 'runtime_images_optional', params: { images: describeImages(absent), command } },
      fix: { kind: 'run', where: command },
    };
  }
  return { ...base, state: 'ready' };
}

export function checkEmail(deps: FeatureCheckDeps): Requirement {
  const ready = isEmailConfigured(deps.secretsManager, deps.edition);
  const hasKey = !!deps.secretsManager.system('email')?.resendApiKey;
  const sender = ready ? emailSender(deps.secretsManager, deps.edition) : null;
  return {
    id: 'email',
    kind: 'feature',
    title: 'Email',
    level: 'optional',
    who: 'operator',
    state: ready ? 'ready' : hasKey ? 'broken' : 'missing',
    source: secretSource(deps.secretsManager, 'system', 'email'),
    ...(sender ? { detail: `Resend · ${sender.fromName} <${sender.fromEmail}>` } : {}),
    ...(ready ? {} : { reason: { code: hasKey ? 'email_no_sender' : 'email_not_set' } }),
    fix: { kind: 'form', where: 'setup/email' },
    files: [SYSTEM_FILE('email')],
  };
}

function signInCheck(provider: 'google' | 'github' | 'microsoft', title: string): FeatureCheck {
  return (deps) => {
    const ready = deps.signInMethods()[provider];
    return {
      id: `signin.${provider}`,
      kind: 'feature',
      title,
      level: 'optional',
      who: 'operator',
      state: ready ? 'ready' : 'missing',
      source: socialSignInFromFile(deps.secretsManager, provider)
        ? 'file'
        : secretSource(deps.secretsManager, 'system', signInSettingName(provider)),
      ...(ready ? {} : { reason: { code: 'signin_not_set' } }),
      fix: { kind: 'form', where: `setup/signin.${provider}` },
      files: [SYSTEM_FILE('oauth')],
    };
  };
}

export const FEATURE_CHECKS: readonly FeatureCheck[] = [
  checkDefaultModel,
  checkBackgroundModel,
  checkMemory,
  checkVoiceNotes,
  checkAppRuntime,
  checkEmail,
  signInCheck('google', 'Sign in with Google'),
  signInCheck('github', 'Sign in with GitHub'),
  signInCheck('microsoft', 'Sign in with Microsoft'),
];
