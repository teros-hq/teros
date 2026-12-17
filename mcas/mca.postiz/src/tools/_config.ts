import type { PostizConfig } from '../lib/postiz-client';

export { resolveConfig, DEFAULT_POSTIZ_BASE_URL, type PostizConfig } from '../lib/postiz-client';

interface CachedChannelNetworks {
  apiKey: string;
  baseUrl: string;
  byId: Map<string, string>;
}

let cache: CachedChannelNetworks | undefined;

/** @spec PZSET-REQ-2 */
export function rememberChannelNetworks(
  config: PostizConfig,
  integrations: Array<{ id: string; identifier: string }>,
): void {
  cache = {
    apiKey: config.apiKey,
    baseUrl: config.baseUrl,
    byId: new Map(integrations.map((i) => [i.id, i.identifier])),
  };
}

/** @spec PZSET-REQ-2 */
export function knownChannelNetworks(config: PostizConfig): Map<string, string> | undefined {
  if (!cache || cache.apiKey !== config.apiKey || cache.baseUrl !== config.baseUrl) return undefined;
  return cache.byId;
}
