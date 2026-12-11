import { isSystemCapabilityMca } from './system-capabilities';

/**
 * Apps exposed with full schemas even though they are not system capabilities.
 *
 * "Frequently used" is this static list, not a usage counter and not a
 * feature flag. A counter would move an app between direct and proxy as it
 * crossed a threshold and reshuffle the cached tool prefix. `mca.teros.core`
 * (messages, agent management) is the app the platform already treated as
 * direct because it runs on ordinary turns. Add an mcaId here only when a
 * discovery round-trip would tax those turns. Every other installed app
 * stays behind the proxy meta-tools, so installing it changes only the
 * execute-tool summary at the end of the tool list.
 *
 * @spec FFC-REQ-1
 */
export const FREQUENT_DIRECT_MCA_IDS: readonly string[] = ['mca.teros.core'];

/**
 * True when an installed app's tools belong in the agent's tool list.
 * System capabilities and {@link FREQUENT_DIRECT_MCA_IDS} are direct.
 * Anything else is reached through the proxy meta-tools.
 *
 * @spec FFC-REQ-1
 */
export function isDirectExposureMca(mcaId: string): boolean {
  return isSystemCapabilityMca(mcaId) || FREQUENT_DIRECT_MCA_IDS.includes(mcaId);
}
