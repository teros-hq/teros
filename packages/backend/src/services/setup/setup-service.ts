import {
  type AppNotConfiguredResult,
  emptyLocalServiceStatus,
  type LocalServiceView,
  buildAppNotConfigured,
  type Requirement,
  type SetupCapabilities,
  type SetupStatus,
  summarizeRequirements,
  summarizeSections,
  TEROS_EDITION,
  type TerosEdition,
} from '@teros/shared';
import type { Db } from 'mongodb';
import { COLLECTIONS, collection } from '../../db';
import { getSignInMethods, type SignInMethods } from '../../auth/sign-in-methods';
import { getMemoryReadiness, isMemoryConfigured } from '../../mca-actions/memory-settings';
import type { SecretsManager } from '../../secrets/secrets-manager';
import type { McpCatalogEntry } from '../../types/database';
import { LocalServiceAgentError } from '../local-services/agent-client';
import { type LocalServiceManager, LocalServiceManagerError } from '../local-services/manager';
import { isEmailConfigured } from '../email-service';
import {
  appRequirement,
  blockingOperatorGap,
  isSharedOAuthApp,
  oauthApps,
  oauthProviderRequirements,
  operatorGapBlocks,
  operatorGapOf,
  operatorItems,
} from './app-checks';
import {
  appKeyForm,
  FEATURE_FORMS,
  fieldsFor,
  mergeSecrets,
  missingRequired,
  oauthClientForm,
  type SetupForm,
  type TestOutcome,
} from './forms';
import { type InstallSettingsStore, oauthClientSettingName } from './install-settings-store';
import {
  type BackgroundModelState,
  DEFAULT_RUNTIME_IMAGE,
  normalizeImage,
  type RuntimeNeed,
  type DefaultProviderResolver,
  FEATURE_CHECKS,
  personBackgroundModel,
  type RuntimeProbeResult,
  voiceNotesState,
} from './feature-checks';

export interface SetupServiceDeps {
  db: Db;
  secretsManager: SecretsManager;
  edition?: () => TerosEdition;
  probeRuntime?: (images?: string[]) => Promise<RuntimeProbeResult>;
  installedMcaIds?: () => Promise<string[]>;
  signInMethods?: () => SignInMethods;
  backgroundReady?: (userId: string) => Promise<BackgroundModelState | boolean>;
  providers?: DefaultProviderResolver | null;
  listCatalog?: () => Promise<McpCatalogEntry[]>;
  getCatalogEntry?: (mcaId: string) => Promise<McpCatalogEntry | null>;
  store?: InstallSettingsStore | null;
  fetchImpl?: typeof fetch;
  localServices?: LocalServiceManager | null;
}

export const LOCAL_SERVICE_ROWS: Record<string, string> = { 'voice.notes': 'whisper' };

function operatorGapProvider(entry: McpCatalogEntry): string {
  return oauthApps([entry]).get(entry.mcaId)!.provider;
}

export function withModelDetail(features: Requirement[]): Requirement[] {
  const background = features.find((r) => r.id === 'model.background');
  return features.map((r) =>
    r.id === 'model.default' && r.state === 'ready' && !r.detail && background?.detail ? { ...r, detail: background.detail } : r,
  );
}

export class SetupError extends Error {
  constructor(
    readonly code:
      | 'NOT_EDITABLE'
      | 'SET_IN_FILE'
      | 'INVALID'
      | 'NOT_AVAILABLE_IN_EDITION'
      | 'UNKNOWN_SETTING'
      | 'LOCAL_SERVICE',
    message: string,
  ) {
    super(message);
  }
}

async function agentGet(url: string, path: string, signal: AbortSignal): Promise<Response> {
  return fetch(`${url}${path}`, {
    headers: { authorization: `Bearer ${process.env.CONTAINER_AGENT_TOKEN || ''}` },
    signal,
  });
}

export async function probeContainerAgent(images: string[] = []): Promise<RuntimeProbeResult> {
  if ((process.env.CONTAINER_PROVIDER || '').toLowerCase() === 'kubernetes') return { ok: true, builtIn: true };
  const url = (process.env.CONTAINER_AGENT_URL || 'http://127.0.0.1:10011').replace(/\/$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const res = await agentGet(url, '/v1/status', controller.signal);
    if (!res.ok) return { ok: false, detail: res.status === 401 ? 'token refused' : `HTTP ${res.status}` };
    if (images.length === 0) return { ok: true };
    const query = images.map((name) => `name=${encodeURIComponent(name)}`).join('&');
    const answer = await agentGet(url, `/v1/images?${query}`, controller.signal);
    if (answer.status === 404) return { ok: true, images: null };
    if (!answer.ok) return { ok: true, images: null };
    const body = (await answer.json()) as { images?: Array<{ name?: string; present?: boolean }> };
    const present: Record<string, boolean> = {};
    for (const item of body.images ?? []) if (item?.name) present[item.name] = item.present === true;
    return { ok: true, images: present };
  } catch (err: any) {
    return { ok: false, detail: err?.name === 'AbortError' ? 'no answer' : 'not reachable' };
  } finally {
    clearTimeout(timer);
  }
}

export function runtimeNeedsOf(catalog: McpCatalogEntry[], installedMcaIds: ReadonlySet<string>): RuntimeNeed[] {
  const byImage = new Map<string, RuntimeNeed>();
  byImage.set(DEFAULT_RUNTIME_IMAGE, { image: DEFAULT_RUNTIME_IMAGE, apps: [], required: true });
  for (const entry of catalog) {
    if (!entry.availability?.enabled) continue;
    const custom = (entry as McpCatalogEntry & { runtime?: { dockerImage?: string } }).runtime?.dockerImage;
    if (!custom) continue;
    const image = normalizeImage(custom);
    const need = byImage.get(image) ?? { image, apps: [], required: false };
    if (!need.apps.includes(entry.name)) need.apps.push(entry.name);
    if (installedMcaIds.has(entry.mcaId)) need.required = true;
    byImage.set(image, need);
  }
  return [...byImage.values()].slice(0, 20);
}

export class SetupService {
  constructor(private readonly deps: SetupServiceDeps) {}

  edition(): TerosEdition {
    return this.deps.edition?.() ?? TEROS_EDITION;
  }

  capabilities(): SetupCapabilities {
    const sm = this.deps.secretsManager;
    return {
      voiceNotes: voiceNotesState(sm).ready,
      memory: isMemoryConfigured(sm),
      email: isEmailConfigured(sm, this.edition()),
      backgroundModel: true,
    };
  }

  async capabilitiesWithBackground(userId: string): Promise<SetupCapabilities> {
    const background = await this.backgroundModel(userId);
    return { ...this.capabilities(), backgroundModel: typeof background === 'boolean' ? background : background.ready };
  }

  private backgroundModel(userId: string): Promise<BackgroundModelState | boolean> {
    const run = this.deps.backgroundReady ?? ((id: string) => personBackgroundModel(this.deps.db, this.deps.providers, id));
    return run(userId).catch(() => false);
  }

  private listCatalog(): Promise<McpCatalogEntry[]> {
    if (this.deps.listCatalog) return this.deps.listCatalog();
    return collection<McpCatalogEntry>(this.deps.db, COLLECTIONS.mcaCatalog).find({}).toArray();
  }

  private getCatalogEntry(mcaId: string): Promise<McpCatalogEntry | null> {
    if (this.deps.getCatalogEntry) return this.deps.getCatalogEntry(mcaId);
    return collection<McpCatalogEntry>(this.deps.db, COLLECTIONS.mcaCatalog).findOne({ mcaId });
  }

  async featureRequirements(userId: string): Promise<Requirement[]> {
    const checkDeps = {
      db: this.deps.db,
      secretsManager: this.deps.secretsManager,
      edition: this.edition(),
      userId,
      probeRuntime: this.deps.probeRuntime ?? probeContainerAgent,
      runtimeNeeds: () => this.runtimeNeeds(),
      signInMethods: this.deps.signInMethods ?? getSignInMethods,
      backgroundReady: () => this.backgroundModel(userId),
      memoryReadiness: () =>
        getMemoryReadiness(this.deps.secretsManager, {
          ...(this.deps.fetchImpl ? { fetch: this.deps.fetchImpl } : {}),
          timeoutMs: 10_000,
        }),
    };
    return Promise.all(FEATURE_CHECKS.map((check) => check(checkDeps)));
  }

  private async runtimeNeeds(): Promise<RuntimeNeed[]> {
    const catalog = await this.listCatalog();
    const installed = this.deps.installedMcaIds
      ? await this.deps.installedMcaIds()
      : ((await collection<{ mcaId: string }>(this.deps.db, COLLECTIONS.apps).distinct('mcaId')) as string[]);
    return runtimeNeedsOf(catalog, new Set(installed));
  }

  async refreshOAuthApps(catalog?: McpCatalogEntry[]): Promise<McpCatalogEntry[]> {
    const entries = catalog ?? (await this.listCatalog());
    this.deps.store?.setOAuthApps(oauthApps(entries));
    return entries;
  }

  async appRequirements(): Promise<Requirement[]> {
    const catalog = await this.refreshOAuthApps();
    const perApp = catalog
      .filter((entry) => !isSharedOAuthApp(entry))
      .map((entry) => appRequirement(entry, this.deps.secretsManager))
      .filter((r): r is Requirement => r !== null);
    const perProvider = oauthProviderRequirements(
      catalog,
      this.deps.secretsManager,
      (provider) => !!this.deps.store?.getOwn('system', oauthClientSettingName(provider)),
    );
    return [...perProvider, ...perApp].sort((a, b) => a.title.localeCompare(b.title));
  }

  async status(userId: string, isAdmin: boolean): Promise<SetupStatus> {
    const features = withModelDetail(await this.featureRequirements(userId));
    const all = isAdmin ? [...features, ...(await this.appRequirements())] : features.filter((r) => r.who === 'person');
    const capabilities = {
      ...this.capabilities(),
      backgroundModel: features.find((r) => r.id === 'model.background')?.state === 'ready',
    };
    const forms = isAdmin ? await this.formsById() : new Map<string, SetupForm>();
    const requirements = await Promise.all(
      all.map((r) => this.withLocalService(this.withForm(r, forms.get(r.id), isAdmin))),
    );
    return {
      edition: this.edition(),
      isAdmin,
      requirements,
      summary: { ...summarizeRequirements(all), sections: summarizeSections(features) },
      capabilities,
    };
  }

  private canEdit(): boolean {
    return this.edition() !== 'cloud' && !!this.deps.store;
  }

  private withForm(r: Requirement, form: SetupForm | undefined, isAdmin: boolean): Requirement {
    const editable = isAdmin && this.canEdit() && !!form && r.source !== 'file';
    if (!editable || !form) return { ...r, editable: false };
    const stored = this.deps.store?.getOwn(form.kind, form.name);
    return {
      ...r,
      editable: true,
      fields: fieldsFor(form, stored),
      ...(form.testable ? {} : { untestable: true }),
    } as Requirement;
  }

  private localServiceFor(rowId: string): string | null {
    const id = LOCAL_SERVICE_ROWS[rowId];
    return id && this.canEdit() && this.deps.localServices?.has(id) ? id : null;
  }

  private async withLocalService(r: Requirement): Promise<Requirement> {
    const id = r.editable ? this.localServiceFor(r.id) : null;
    if (!id) return r;
    return { ...r, local: await this.localView(id) };
  }

  private async localView(id: string): Promise<LocalServiceView> {
    try {
      return await this.deps.localServices!.view(id);
    } catch (err) {
      const problem =
        err instanceof LocalServiceAgentError || err instanceof LocalServiceManagerError
          ? err.problem
          : { code: 'agent_unreachable' as const };
      return { offer: { id, variants: [], problem }, status: emptyLocalServiceStatus(id), active: false };
    }
  }

  private localServiceOrThrow(rowId: string): string {
    if (!this.canEdit()) {
      throw new SetupError('NOT_AVAILABLE_IN_EDITION', 'Settings cannot be changed from Teros on this edition.');
    }
    const id = this.localServiceFor(rowId);
    if (!id) throw new SetupError('UNKNOWN_SETTING', `'${rowId}' has nothing to run on this machine.`);
    const form = FEATURE_FORMS[rowId];
    if (form && this.deps.secretsManager.sourceOf(form.kind, form.name) === 'file') {
      throw new SetupError('SET_IN_FILE', 'This is set in a file on the server; edit that file to change it.');
    }
    return id;
  }

  private async local<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (err) {
      if (err instanceof LocalServiceAgentError || err instanceof LocalServiceManagerError) {
        throw new SetupError('LOCAL_SERVICE', err.problem.code);
      }
      throw err;
    }
  }

  async localServiceStatus(rowId: string): Promise<LocalServiceView> {
    return this.localView(this.localServiceOrThrow(rowId));
  }

  async localServiceInstall(rowId: string, variant: string, userId: string): Promise<LocalServiceView> {
    const id = this.localServiceOrThrow(rowId);
    try {
      return await this.deps.localServices!.install(id, variant, userId);
    } catch (err) {
      if (!(err instanceof LocalServiceAgentError || err instanceof LocalServiceManagerError)) throw err;
      const view = await this.localView(id);
      return { ...view, status: { ...view.status, problem: err.problem } };
    }
  }

  async localServiceCancel(rowId: string): Promise<LocalServiceView> {
    const id = this.localServiceOrThrow(rowId);
    return this.local(() => this.deps.localServices!.cancel(id));
  }

  async localServiceRemove(rowId: string): Promise<{ freedBytes: number }> {
    const id = this.localServiceOrThrow(rowId);
    return this.local(() => this.deps.localServices!.remove(id));
  }

  private async formsById(): Promise<Map<string, SetupForm>> {
    const map = new Map<string, SetupForm>(Object.entries(FEATURE_FORMS));
    for (const entry of await this.listCatalog()) {
      const form = appKeyForm(entry);
      if (form) map.set(form.id, form);
      if (isSharedOAuthApp(entry)) {
        const provider = operatorGapProvider(entry);
        map.set(`oauth.${provider}`, oauthClientForm(provider, oauthClientSettingName(provider)));
      }
    }
    return map;
  }

  private async formFor(id: string): Promise<SetupForm> {
    if (!this.canEdit()) {
      throw new SetupError('NOT_AVAILABLE_IN_EDITION', 'Settings cannot be changed from Teros on this edition.');
    }
    const form =
      FEATURE_FORMS[id] ??
      (id.startsWith('app.')
        ? await this.appForm(id.slice(4))
        : id.startsWith('oauth.')
          ? (await this.formsById()).get(id) ?? null
          : null);
    if (!form) throw new SetupError('UNKNOWN_SETTING', `'${id}' cannot be set from Teros.`);
    if (this.deps.secretsManager.sourceOf(form.kind, form.name) === 'file') {
      throw new SetupError('SET_IN_FILE', 'This is set in a file on the server; edit that file to change it.');
    }
    return form;
  }

  private async appForm(mcaId: string): Promise<SetupForm | null> {
    const entry = await this.getCatalogEntry(mcaId);
    return entry ? appKeyForm(entry) : null;
  }

  async test(id: string, values: Record<string, string>, adminEmail?: string): Promise<TestOutcome> {
    const form = await this.formFor(id);
    const merged = mergeSecrets(form, values, this.deps.store?.getOwn(form.kind, form.name));
    const missing = missingRequired(form, merged);
    if (missing.length > 0) return { ok: false, message: `Missing: ${missing.join(', ')}` };
    if (!form.test) return { ok: false, message: 'This setting has no test.' };
    const sm = this.deps.secretsManager;
    const current = form.kind === 'mca' ? sm.mca<Record<string, any>>(form.name) : sm.system<Record<string, any>>(form.name);
    return form.test(merged, this.deps.fetchImpl ?? fetch, { current: current ?? undefined, ...(adminEmail ? { adminEmail } : {}) });
  }

  async save(id: string, values: Record<string, string>, userId: string): Promise<void> {
    const form = await this.formFor(id);
    if (id.startsWith('oauth.')) await this.refreshOAuthApps();
    const merged = mergeSecrets(form, values, this.deps.store?.getOwn(form.kind, form.name));
    const missing = missingRequired(form, merged);
    if (missing.length > 0) throw new SetupError('INVALID', `Missing: ${missing.join(', ')}`);
    await this.deps.store!.save(form.kind, form.name, form.toStored(merged), userId);
    form.apply?.({ db: this.deps.db, secretsManager: this.deps.secretsManager });
  }

  async clear(id: string): Promise<void> {
    const form = await this.formFor(id);
    await this.deps.store!.clear(form.kind, form.name);
    form.apply?.({ db: this.deps.db, secretsManager: this.deps.secretsManager });
  }

  catalogSetup(entry: McpCatalogEntry): { state: 'missing'; reason: { code: string; params?: Record<string, string> } } | null {
    if (this.edition() === 'cloud') return null;
    const gap = blockingOperatorGap(entry, this.deps.secretsManager);
    if (!gap) return null;
    return {
      state: 'missing',
      reason: gap.providerName
        ? { code: 'app_oauth_client', params: { provider: gap.providerName } }
        : { code: 'app_shared_key', params: { keys: gap.missing.join(', ') } },
    };
  }

  installGap(entry: McpCatalogEntry): AppNotConfiguredResult | null {
    if (this.edition() === 'cloud') return null;
    const gap = blockingOperatorGap(entry, this.deps.secretsManager);
    if (!gap) return null;
    return buildAppNotConfigured({
      app: entry.name,
      mcaId: entry.mcaId,
      missing: operatorItems(entry, gap),
      audience: 'person',
    });
  }

  async appGate(params: {
    mcaId: string;
    appId?: string;
    appName?: string;
    userAuth?: () => Promise<Record<string, any> | undefined>;
  }): Promise<AppNotConfiguredResult | null> {
    if (this.edition() === 'cloud') return null;
    const entry = await this.getCatalogEntry(params.mcaId);
    if (!entry) return null;
    if (isSharedOAuthApp(entry)) this.deps.store?.rememberOAuthApp(entry.mcaId, oauthApps([entry]).get(entry.mcaId)!);
    const gap = operatorGapOf(entry, this.deps.secretsManager);
    if (!gap) return null;
    const userAuth = gap.authType === 'apikey' && params.userAuth ? await params.userAuth() : undefined;
    if (!operatorGapBlocks(entry, gap, userAuth)) return null;
    return buildAppNotConfigured({
      app: params.appName || entry.name,
      appId: params.appId,
      mcaId: entry.mcaId,
      missing: operatorItems(entry, gap),
    });
  }
}

let instance: SetupService | null = null;

export function initSetupService(deps: SetupServiceDeps): SetupService {
  instance = new SetupService(deps);
  return instance;
}

export function getSetupService(): SetupService | null {
  return instance;
}

export function installSetupGap(entry: McpCatalogEntry): AppNotConfiguredResult | null {
  return instance?.installGap(entry) ?? null;
}
