import type { LocalServiceView } from './local-service';

export type RequirementLevel ='required' | 'recommended' | 'optional';

export type RequirementWho = 'operator' | 'person';

export type RequirementState = 'ready' | 'missing' | 'broken' | 'unavailable';

export type RequirementSource = 'product' | 'file' | 'built-in' | 'none';

export type RequirementFixKind = 'form' | 'connect' | 'download' | 'open' | 'run';

export interface RequirementFix {
  kind: RequirementFixKind;
  where: string;
}

export interface RequirementReason {
  code: string;
  params?: Record<string, string>;
}

export interface SetupFieldOption {
  value: string;
  label: string;
  preset?: Record<string, string>;
  command?: string;
}

export interface SetupFieldShowWhen {
  key: string;
  values: string[];
}

export interface SetupTestWarning {
  code: string;
  params?: Record<string, string>;
}

export type SetupTestCode = 'unreachable' | 'timeout' | 'refused' | 'address' | 'model' | 'quota' | 'empty' | 'other';

export interface SetupTestResult {
  ok: boolean;
  message: string;
  ms?: number;
  warning?: SetupTestWarning;
  code?: SetupTestCode;
  detail?: string;
}

export interface SetupField {
  key: string;
  label: string;
  secret: boolean;
  required: boolean;
  isSet: boolean;
  value?: string;
  placeholder?: string;
  options?: SetupFieldOption[];
  showWhen?: SetupFieldShowWhen;
}

export interface Requirement {
  id: string;
  kind: 'feature' | 'app';
  title: string;
  level: RequirementLevel;
  who: RequirementWho;
  state: RequirementState;
  source: RequirementSource;
  reason?: RequirementReason;
  fix?: RequirementFix;
  detail?: string;
  usedBy?: string[];
  files?: string[];
  members?: string[];
  fields?: SetupField[];
  editable?: boolean;
  untestable?: boolean;
  local?: LocalServiceView;
}

export interface SetupCapabilities {
  voiceNotes: boolean;
  memory: boolean;
  email: boolean;
  backgroundModel: boolean;
}

export type SetupSectionId = 'required' | 'recommended' | 'team' | 'system';

export const SETUP_SECTIONS: Record<SetupSectionId, readonly string[]> = {
  required: ['model.default'],
  recommended: ['memory', 'voice.notes'],
  team: ['email'],
  system: ['apps.runtime'],
};

export interface SetupSectionSummary {
  total: number;
  ready: number;
  missing: string[];
  broken: string[];
}

export interface SetupSummary {
  ready: number;
  total: number;
  pendingRecommended: number;
  sections?: Record<SetupSectionId, SetupSectionSummary>;
}

export interface SetupStatus {
  edition: 'self-hosted' | 'cloud';
  isAdmin: boolean;
  requirements: Requirement[];
  summary: SetupSummary;
  capabilities: SetupCapabilities;
}

export const SETUP_FEATURE_IDS = [
  'model.default',
  'model.background',
  'memory',
  'voice.notes',
  'apps.runtime',
  'email',
  'signin.google',
  'signin.github',
  'signin.microsoft',
] as const;

export type SetupFeatureId = (typeof SETUP_FEATURE_IDS)[number];

export const APP_REQUIREMENT_PREFIX = 'app.';

export function appRequirementId(mcaId: string): string {
  return `${APP_REQUIREMENT_PREFIX}${mcaId}`;
}

export function isReady(req: Pick<Requirement, 'state'>): boolean {
  return req.state === 'ready';
}

export function summarizeRequirements(reqs: readonly Requirement[]): SetupSummary {
  const counted = reqs.filter((r) => r.level !== 'optional' && r.state !== 'unavailable');
  return {
    ready: counted.filter(isReady).length,
    total: counted.length,
    pendingRecommended: reqs.filter(
      (r) => r.level === 'recommended' && r.state !== 'ready' && r.state !== 'unavailable',
    ).length,
  };
}

export function summarizeSections(reqs: readonly Requirement[]): Record<SetupSectionId, SetupSectionSummary> {
  const byId = new Map(reqs.map((r) => [r.id, r]));
  const one = (ids: readonly string[]): SetupSectionSummary => {
    const items = ids.map((id) => byId.get(id)).filter((r): r is Requirement => !!r && r.state !== 'unavailable');
    return {
      total: items.length,
      ready: items.filter(isReady).length,
      missing: items.filter((r) => r.state === 'missing').map((r) => r.id),
      broken: items.filter((r) => r.state === 'broken').map((r) => r.id),
    };
  };
  return {
    required: one(SETUP_SECTIONS.required),
    recommended: one(SETUP_SECTIONS.recommended),
    team: one(SETUP_SECTIONS.team),
    system: one(SETUP_SECTIONS.system),
  };
}

export function setupActionCount(sections: Record<SetupSectionId, SetupSectionSummary>): number {
  const pending = (x: SetupSectionSummary) => x.missing.length + x.broken.length;
  return pending(sections.required) + pending(sections.recommended) + pending(sections.team);
}

export const APP_NOT_CONFIGURED = 'APP_NOT_CONFIGURED';

export interface AppNotConfiguredItem {
  id: string;
  title: string;
  who: RequirementWho;
  where: string;
}

export interface AppNotConfiguredResult {
  error: typeof APP_NOT_CONFIGURED;
  app: string;
  appId?: string;
  mcaId?: string;
  missing: AppNotConfiguredItem[];
  message: string;
}

type AppNotConfiguredAudience = 'agent' | 'person';

export function buildAppNotConfiguredMessage(
  app: string,
  missing: readonly AppNotConfiguredItem[],
  audience: AppNotConfiguredAudience = 'agent',
): string {
  const operator = missing.filter((m) => m.who === 'operator');
  const person = missing.filter((m) => m.who === 'person');
  const parts: string[] = [`${app} cannot run yet.`];
  if (operator.length > 0) {
    const what = operator.map((m) => m.title).join(', ');
    const where = Array.from(new Set(operator.map((m) => m.where))).join(', ');
    parts.push(`This Teros is missing: ${what}. An admin sets it up in ${where}.`);
  }
  if (person.length > 0) {
    const what = person.map((m) => m.title).join(', ');
    parts.push(`The person needs to connect: ${what}.`);
  }
  if (audience === 'agent') {
    parts.push('Nothing was sent. Do not retry; tell the person what is missing and where it is set up.');
  }
  return parts.join(' ');
}

export function buildAppNotConfigured(params: {
  app: string;
  appId?: string;
  mcaId?: string;
  missing: AppNotConfiguredItem[];
  audience?: AppNotConfiguredAudience;
}): AppNotConfiguredResult {
  return {
    error: APP_NOT_CONFIGURED,
    app: params.app,
    ...(params.appId ? { appId: params.appId } : {}),
    ...(params.mcaId ? { mcaId: params.mcaId } : {}),
    missing: params.missing,
    message: buildAppNotConfiguredMessage(params.app, params.missing, params.audience ?? 'agent'),
  };
}

export function parseAppNotConfigured(output: unknown): AppNotConfiguredResult | null {
  let value: unknown = output;
  if (typeof output === 'string') {
    const trimmed = output.trim();
    if (!trimmed.startsWith('{') || !trimmed.includes(APP_NOT_CONFIGURED)) return null;
    try {
      value = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== 'object') return null;
  const v = value as Partial<AppNotConfiguredResult>;
  if (v.error !== APP_NOT_CONFIGURED || typeof v.app !== 'string' || !Array.isArray(v.missing)) return null;
  return {
    error: APP_NOT_CONFIGURED,
    app: v.app,
    ...(typeof v.appId === 'string' ? { appId: v.appId } : {}),
    ...(typeof v.mcaId === 'string' ? { mcaId: v.mcaId } : {}),
    missing: v.missing.filter(
      (m): m is AppNotConfiguredItem =>
        !!m && typeof m.id === 'string' && typeof m.title === 'string' && typeof m.where === 'string',
    ),
    message: typeof v.message === 'string' ? v.message : '',
  };
}
