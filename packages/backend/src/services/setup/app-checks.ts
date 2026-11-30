import {
  type AppNotConfiguredItem,
  appRequirementId,
  type Requirement,
} from '@teros/shared';
import {
  determineMcaAuthType,
  evaluateOperatorSecrets,
  formatOAuthProviderName,
  oauthProviderOf,
  userKeysReplaceOperatorSecrets,
} from '../../auth/mca-oauth';
import type { SecretsManager } from '../../secrets/secrets-manager';
import type { McpCatalogEntry } from '../../types/database';
import { MEMORY_MCA_ID } from '../../mca-actions/memory-settings';
import { secretSource } from './sources';

export interface OperatorGap {
  missing: string[];
  authType: string;
  provider?: string;
  providerName?: string;
}

export function providerDisplayName(provider: string): string {
  const known = formatOAuthProviderName(provider);
  if (known !== provider) return known;
  return provider.charAt(0).toUpperCase() + provider.slice(1);
}

export function operatorAuthType(entry: McpCatalogEntry): string {
  const authType = determineMcaAuthType(entry);
  if (authType === 'none' && entry.auth?.type === 'apikey') return 'apikey';
  return authType;
}

export function appNeedsOperatorCheck(entry: McpCatalogEntry): boolean {
  if (!entry.availability?.enabled) return false;
  if (entry.mcaId === MEMORY_MCA_ID) return false;
  if (!entry.systemSecrets || entry.systemSecrets.length === 0) return false;
  const authType = operatorAuthType(entry);
  return authType !== 'none' && authType !== 'agent';
}

export function operatorGapOf(
  entry: McpCatalogEntry,
  secretsManager: Pick<SecretsManager, 'mca'>,
): OperatorGap | null {
  if (!appNeedsOperatorCheck(entry)) return null;
  const authType = operatorAuthType(entry);
  const result = evaluateOperatorSecrets(entry, secretsManager.mca(entry.mcaId));
  if (result.configured) return null;
  const isOAuth = authType === 'oauth2' || authType === 'github-app';
  const provider = isOAuth ? oauthProviderOf(entry) : undefined;
  return {
    missing: result.missing,
    authType,
    ...(provider ? { provider, providerName: providerDisplayName(provider) } : {}),
  };
}

export function operatorGapBlocks(
  entry: McpCatalogEntry,
  gap: OperatorGap,
  userAuth: Record<string, any> | undefined,
): boolean {
  return !userKeysReplaceOperatorSecrets(entry, gap.authType, userAuth);
}

export function ownKeyIsEnough(entry: McpCatalogEntry, gap: OperatorGap): boolean {
  return gap.authType === 'apikey' && (entry.userSecrets?.length ?? 0) > 0 && entry.userSecretsOptional !== false;
}

export function blockingOperatorGap(
  entry: McpCatalogEntry,
  secretsManager: Pick<SecretsManager, 'mca'>,
): OperatorGap | null {
  const gap = operatorGapOf(entry, secretsManager);
  return gap && !ownKeyIsEnough(entry, gap) ? gap : null;
}

export function operatorItemTitle(entry: McpCatalogEntry, gap: OperatorGap): string {
  if (gap.providerName) return `OAuth client from ${gap.providerName}`;
  return `${entry.name} shared key`;
}

export function isSharedOAuthApp(entry: McpCatalogEntry): boolean {
  return appNeedsOperatorCheck(entry) && operatorAuthType(entry) === 'oauth2';
}

export function oauthRequirementId(provider: string): string {
  return `oauth.${provider}`;
}

export function operatorItems(entry: McpCatalogEntry, gap: OperatorGap): AppNotConfiguredItem[] {
  const shared = isSharedOAuthApp(entry) && gap.provider;
  return [
    {
      id: shared ? oauthRequirementId(gap.provider!) : appRequirementId(entry.mcaId),
      title: operatorItemTitle(entry, gap),
      who: 'operator',
      where: `Agent Apps > ${entry.name}`,
    },
  ];
}

export function oauthApps(catalog: McpCatalogEntry[]): Map<string, { provider: string; keys: string[] }> {
  const map = new Map<string, { provider: string; keys: string[] }>();
  for (const entry of catalog) {
    if (isSharedOAuthApp(entry)) map.set(entry.mcaId, { provider: oauthProviderOf(entry), keys: entry.systemSecrets ?? [] });
  }
  return map;
}

export function oauthProviderRequirements(
  catalog: McpCatalogEntry[],
  secretsManager: Pick<SecretsManager, 'mca' | 'sourceOf'>,
  providerClientSaved: (provider: string) => boolean,
): Requirement[] {
  const groups = new Map<string, McpCatalogEntry[]>();
  for (const entry of catalog) {
    if (!isSharedOAuthApp(entry)) continue;
    const provider = oauthProviderOf(entry);
    groups.set(provider, [...(groups.get(provider) ?? []), entry]);
  }
  return [...groups.entries()].map(([provider, entries]) => {
    const providerName = providerDisplayName(provider);
    const missing = entries.filter((e) => operatorGapOf(e, secretsManager) !== null);
    const allFromFiles = entries.every((e) => secretSource(secretsManager, 'mca', e.mcaId) === 'file');
    const saved = providerClientSaved(provider);
    return {
      id: oauthRequirementId(provider),
      kind: 'app' as const,
      title: `${providerName} apps`,
      level: 'optional' as const,
      who: 'operator' as const,
      state: missing.length === 0 ? ('ready' as const) : ('missing' as const),
      source: allFromFiles ? ('file' as const) : saved ? ('product' as const) : ('none' as const),
      ...(missing.length > 0 ? { reason: { code: 'app_oauth_client', params: { provider: providerName } } } : {}),
      usedBy: entries.map((e) => e.name).sort((a, b) => a.localeCompare(b)),
      members: entries.map((e) => e.mcaId),
      files: entries.map((e) => `.secrets/mcas/${e.mcaId}/credentials.json`),
      detail: provider,
    };
  });
}

export function appRequirement(
  entry: McpCatalogEntry,
  secretsManager: Pick<SecretsManager, 'mca' | 'sourceOf'>,
): Requirement | null {
  if (!appNeedsOperatorCheck(entry)) return null;
  const gap = operatorGapOf(entry, secretsManager);
  const ownKey = !!gap && ownKeyIsEnough(entry, gap);
  const authType = operatorAuthType(entry);
  const isOAuth = authType === 'oauth2' || authType === 'github-app';
  const provider = isOAuth ? oauthProviderOf(entry) : undefined;
  const providerName = provider ? providerDisplayName(provider) : undefined;
  const source = secretSource(secretsManager, 'mca', entry.mcaId);
  return {
    id: appRequirementId(entry.mcaId),
    kind: 'app',
    title: entry.name,
    level: 'optional',
    who: 'operator',
    state: gap && !ownKey ? 'missing' : 'ready',
    source,
    ...(ownKey ? { reason: { code: 'app_own_key_optional' } } : {}),
    ...(gap && !ownKey
      ? {
          reason: isOAuth
            ? { code: 'app_oauth_client', params: { provider: providerName ?? entry.name } }
            : { code: 'app_shared_key', params: { keys: gap.missing.join(', ') } },
        }
      : {}),
    files: [`.secrets/mcas/${entry.mcaId}/credentials.json`],
    detail: provider,
  };
}
