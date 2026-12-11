/**
 * Teros Edition — deployment-mode gating (TER-EDITION).
 *
 * Teros ships in two editions:
 *
 *   - `self-hosted` (default) — the open-source / downloadable build. The user
 *     runs the whole stack on their own machine, so a LOCAL Ollama daemon
 *     (http://localhost:11434 on the backend host) is meaningful and the
 *     `ollama` provider type is fully available.
 *
 *   - `cloud` — Teros-hosted deployments (RAW dev environment, production).
 *     The backend runs on a shared, CPU-only server the user does not own:
 *     running models "locally" there is absurd (nobody's GPU, everyone's
 *     latency). The `ollama` provider type is hidden and refused; `ollama-cloud`
 *     (hosted API) is the supported path in every edition.
 *
 * The edition is a deployment constant, not a feature flag: it cannot vary per
 * user/workspace and it must be readable synchronously from module scope (the
 * provider catalog and the add-handler validation are sync paths). An env var
 * is the natural carrier — one value per deployment, set in the environment of
 * the backend (and at build time for the app via EXPO_PUBLIC_TEROS_EDITION).
 */

import { DEFAULT_TEROS_EDITION } from './edition-default';
import { PROVIDER_TYPE_EDITION, PROVIDER_TYPE_IDS } from './provider-types';

export { DEFAULT_TEROS_EDITION };

export type TerosEdition = 'self-hosted' | 'cloud';

/**
 * Provider types that only make sense when the backend runs on the user's own machine.
 * Read from the shared offer table so this is not a second list.
 */
export const SELF_HOSTED_ONLY_PROVIDER_TYPES = PROVIDER_TYPE_IDS.filter(
  (id) => PROVIDER_TYPE_EDITION[id] === 'self-hosted',
);

/** The edition a set value names, or `undefined` when it names none. @spec EDN-REQ-2 */
function editionOfValue(value: string): TerosEdition | undefined {
  if (value === 'self-hosted' || value === 'selfhosted' || value === 'oss') return 'self-hosted';
  if (value === 'cloud') return 'cloud';
  return undefined;
}

/**
 * The edition a value names. Empty means the tree default. Any other value that
 * names no edition throws, including when this runs at import time for `TEROS_EDITION`.
 *
 * @spec EDN-REQ-3
 * @spec EDN-REQ-4
 */
export function resolveTerosEdition(raw?: string): TerosEdition {
  const value = (raw ?? '').trim().toLowerCase();
  if (value === '') return DEFAULT_TEROS_EDITION;
  const edition = editionOfValue(value);
  if (!edition) {
    throw new Error(`TEROS_EDITION="${raw}" names no edition. Accepted values: cloud, self-hosted.`);
  }
  return edition;
}

/**
 * What the backend does with `TEROS_EDITION` when it starts: refuse a value that names no
 * edition, or log the resolved edition once with where it came from.
 * @spec EDN-REQ-4 @spec EDN-NFR-2
 */
export function editionAtStart(
  raw?: string,
): { ok: false; problem: string } | { ok: true; line: string } {
  const value = (raw ?? '').trim().toLowerCase();
  if (value === '') {
    return { ok: true, line: `Edition: ${DEFAULT_TEROS_EDITION} (default of this tree, TEROS_EDITION is not set)` };
  }
  try {
    const edition = resolveTerosEdition(raw);
    return { ok: true, line: `Edition: ${edition} (from TEROS_EDITION)` };
  } catch (err) {
    const problem = err instanceof Error ? err.message : String(err);
    return { ok: false, problem };
  }
}

/**
 * The edition of THIS deployment. Read once at module load.
 *
 * Backend: `process.env.TEROS_EDITION`.
 * App (Expo): `EXPO_PUBLIC_TEROS_EDITION` is inlined at build time; this module
 * reads it as a fallback so the same function works in both runtimes.
 */
export const TEROS_EDITION: TerosEdition = resolveTerosEdition(
  typeof process !== 'undefined'
    ? process.env?.TEROS_EDITION ?? (process.env as any)?.EXPO_PUBLIC_TEROS_EDITION
    : undefined,
);

/** `true` when this deployment is a Teros-hosted cloud edition (RAW, production). */
export function isCloudEdition(): boolean {
  return TEROS_EDITION === 'cloud';
}

/** `true` when the given provider type is restricted to the self-hosted edition. */
export function isSelfHostedOnlyProviderType(providerType: string): boolean {
  return (SELF_HOSTED_ONLY_PROVIDER_TYPES as readonly string[]).includes(providerType);
}

/**
 * `true` when the given provider type may be used in THIS deployment.
 * `ollama` (local daemon) → only in self-hosted; everything else → everywhere
 * (`ollama-cloud` included — it is the supported Ollama path in cloud).
 */
export function isProviderTypeAllowedInEdition(providerType: string): boolean {
  if (!isSelfHostedOnlyProviderType(providerType)) return true;
  return !isCloudEdition();
}

export type EditionAvailability = 'cloud' | 'self-hosted' | 'all';

export const NOT_AVAILABLE_IN_EDITION = 'NOT_AVAILABLE_IN_EDITION';

export function isAvailableInEdition(
  availability: EditionAvailability | undefined,
  edition: TerosEdition | string | null | undefined,
): boolean {
  if (availability === undefined || availability === 'all') return true;
  return edition === availability;
}

/**
 * Whether an MCA whose manifest lists `editions` is offered on `edition`.
 * No list means every edition.
 * @spec CADM-REQ-1
 */
export function isOfferedInEdition(editions: readonly TerosEdition[] | undefined, edition: TerosEdition): boolean {
  return !editions || editions.includes(edition);
}
