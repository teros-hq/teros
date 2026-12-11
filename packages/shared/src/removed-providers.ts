/**
 * Providers Teros no longer speaks to. Rows may still exist in `user_providers`.
 * The type string lives here so the rest of the tree does not spell it.
 *
 * @spec PCRED-REQ-4
 * @spec PCRED-NFR-1
 */

/** Claude Pro/Max subscription sign-in. Removed: it routed plan credentials through a third-party client. */
export const REMOVED_ANTHROPIC_OAUTH_TYPE = 'anthropic-oauth' as const;

/** ChatGPT Pro/Plus sign-in via Codex. Removed: same shape as the Claude subscription client. */
export const REMOVED_OPENAI_CODEX_OAUTH_TYPE = 'openai-codex-oauth' as const;

/**
 * Shown on a leftover row and raised when a turn would have used it.
 * Tells the person what to do next.
 * @spec PCRED-REQ-5
 */
export const ANTHROPIC_OAUTH_REMOVED_MESSAGE =
  'Claude Pro/Max subscription sign-in was removed. This connection is disconnected and its credentials are not used. Add an Anthropic provider with an API key.';

/**
 * Shown on a leftover Codex row and raised when a turn would have used it.
 * @spec PCRED-REQ-7
 */
export const OPENAI_CODEX_OAUTH_REMOVED_MESSAGE =
  'ChatGPT Pro/Plus subscription sign-in was removed. This connection is disconnected and its credentials are not used. Add an OpenAI provider with an API key.';

/** @spec PCRED-REQ-4 @spec PCRED-REQ-7 */
export function isRemovedProviderType(providerType: string | null | undefined): boolean {
  return providerType === REMOVED_ANTHROPIC_OAUTH_TYPE || providerType === REMOVED_OPENAI_CODEX_OAUTH_TYPE;
}

/** @spec PCRED-REQ-5 @spec PCRED-REQ-7 */
export function removedProviderMessage(providerType: string | null | undefined): string {
  if (providerType === REMOVED_OPENAI_CODEX_OAUTH_TYPE) return OPENAI_CODEX_OAUTH_REMOVED_MESSAGE;
  return ANTHROPIC_OAUTH_REMOVED_MESSAGE;
}
