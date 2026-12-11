/**
 * Provider ids Teros can store on a provider record.
 *
 * One list for the backend and the app. The edition offer gate lives here too:
 * `ollama` is offered only on self-hosted, `teros` only on cloud. Whether a
 * stored row may still be resolved is `isProviderTypeAllowedInEdition` in
 * `edition.ts`, which reads the self-hosted-only set from this module.
 *
 * @spec PREG-REQ-1
 * @spec PREG-REQ-2
 */

/** Every provider id the product accepts today. A new provider adds its id here and registers an adapter. */
export const PROVIDER_TYPE_IDS = [
  'anthropic',
  'openai',
  'openrouter',
  'google',
  'zhipu',
  'zhipu-coding',
  'ollama',
  'ollama-cloud',
  'minimax',
  'openai-compatible',
  'teros',
  'cloudflare',
  'fireworks',
  'together',
  'helmcode',
  'nan-builders',
] as const;

export type ProviderTypeId = (typeof PROVIDER_TYPE_IDS)[number];

/** Where an id is offered in the add form. `all` means both editions. */
export type ProviderEditionOffer = 'all' | 'self-hosted' | 'cloud';

/**
 * The only edition offer table. `isProviderTypeAllowedInEdition` refuses the
 * `self-hosted` rows on cloud. The add form hides anything that is not offered
 * in the current edition. A stored `teros` row stays resolvable on every
 * edition; this table only governs the offer.
 */
export const PROVIDER_TYPE_EDITION = {
  anthropic: 'all',
  openai: 'all',
  openrouter: 'all',
  google: 'all',
  zhipu: 'all',
  'zhipu-coding': 'all',
  ollama: 'self-hosted',
  'ollama-cloud': 'all',
  minimax: 'all',
  'openai-compatible': 'all',
  teros: 'cloud',
  cloudflare: 'all',
  fireworks: 'all',
  together: 'all',
  helmcode: 'all',
  'nan-builders': 'all',
} as const satisfies Record<ProviderTypeId, ProviderEditionOffer>;

/**
 * Ids that do not require a secret stored on the provider record.
 * Local Ollama has none. OpenAI-compatible may store one. Teros uses its own
 * system secrets, not a user key.
 */
export const PROVIDER_TYPES_WITHOUT_STORED_SECRET = ['ollama', 'openai-compatible', 'teros'] as const;

export type ProviderTypeWithoutStoredSecret = (typeof PROVIDER_TYPES_WITHOUT_STORED_SECRET)[number];

/** @spec PREG-REQ-1 */
export function isProviderTypeId(value: unknown): value is ProviderTypeId {
  return typeof value === 'string' && (PROVIDER_TYPE_IDS as readonly string[]).includes(value);
}

/**
 * Ids the add form may show for `edition`, before the form's own hidden flag.
 * @spec PREG-REQ-2
 */
export function providerTypesOfferedInEdition(edition: 'self-hosted' | 'cloud'): readonly ProviderTypeId[] {
  return PROVIDER_TYPE_IDS.filter((id) => {
    const gate = PROVIDER_TYPE_EDITION[id];
    return gate === 'all' || gate === edition;
  });
}

/** @spec PREG-REQ-3 */
export function providerRequiresStoredSecret(id: ProviderTypeId): boolean {
  return !(PROVIDER_TYPES_WITHOUT_STORED_SECRET as readonly string[]).includes(id);
}
